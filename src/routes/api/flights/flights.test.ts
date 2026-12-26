import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeEvent } from '$lib/test-utils/fixtures';

vi.mock('@sveltejs/kit', () => ({
	json: (body: unknown, init?: ResponseInit) => {
		const status = init?.status ?? 200;
		const headers = new Headers(init?.headers);
		return new Response(JSON.stringify(body), { status, headers });
	}
}));

vi.mock('$app/environment', () => ({ dev: false }));

vi.mock('$lib/server/flights', () => ({
	flightProvider: { searchFlights: vi.fn() }
}));

vi.mock('$lib/server/cache', () => ({
	getCache: vi.fn(() => null),
	getCacheEntry: vi.fn(() => null),
	setCache: vi.fn(),
	deleteCache: vi.fn(),
	TTL: {
		COMPETITIONS: 3600000,
		WCIF: 7200000,
		FLIGHTS: 43200000,
		FLIGHTS_EMPTY: 7200000,
		FLIGHT_FAILURE: 300000
	},
	MAX_STALE: { FLIGHTS_EMPTY: 36000000 }
}));

vi.mock('$lib/server/cache/coalesce', () => ({
	withCoalesce: vi.fn((_key: string, fn: () => Promise<unknown>) => fn())
}));

vi.mock('$lib/server/flights/protobuf-encoder', () => ({
	encodeFlightSearch: vi.fn(() => 'mock-tfs'),
	buildFlightsUrl: vi.fn(() => 'https://www.google.com/travel/flights/mock')
}));

vi.mock('$lib/server/flights/request-queue', () => {
	class QueueFullError extends Error {
		constructor() {
			super('queue full');
			this.name = 'QueueFullError';
		}
	}
	return { QueueFullError };
});

import { GET } from './+server';
import { flightProvider } from '$lib/server/flights';
import { getCache, getCacheEntry, setCache, deleteCache, TTL } from '$lib/server/cache';
import { withCoalesce } from '$lib/server/cache/coalesce';
import { encodeFlightSearch, buildFlightsUrl } from '$lib/server/flights/protobuf-encoder';
import { QueueFullError } from '$lib/server/flights/request-queue';

const event = (searchParams: Record<string, string>) => makeEvent('/api/flights', searchParams);

const validParams = {
	origin: 'DEN',
	destination: 'LAX',
	departDate: '2025-08-01',
	returnDate: '2025-08-05'
};

describe('GET /api/flights', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date('2025-07-01T00:00:00Z') });
		vi.mocked(flightProvider.searchFlights).mockReset();
		vi.mocked(getCache).mockReset().mockReturnValue(null);
		vi.mocked(getCacheEntry).mockReset().mockReturnValue(null);
		vi.mocked(setCache).mockReset();
		vi.mocked(deleteCache).mockReset();
		vi.mocked(withCoalesce).mockClear();
		vi.mocked(encodeFlightSearch).mockClear();
		vi.mocked(buildFlightsUrl).mockClear();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('returns 400 for 4-letter IATA code', async () => {
		const response = await GET(event({ ...validParams, origin: 'DENX' }));
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.error).toMatch(/origin/i);
		expect(body.code).toBe('INVALID_PARAMETER');
	});

	it('returns 400 for 2-letter IATA code', async () => {
		const response = await GET(event({ ...validParams, destination: 'DE' }));
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.error).toMatch(/destination/i);
		expect(body.code).toBe('INVALID_PARAMETER');
	});

	it('returns 400 when departDate is missing', async () => {
		const { departDate, ...params } = validParams;
		const response = await GET(event(params));
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.error).toMatch(/departDate/i);
		expect(body.code).toBe('INVALID_PARAMETER');
	});

	it('returns cached result when cache has a positive hit', async () => {
		const cachedData = {
			flights: [{ price: 200, airline: 'United' }],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(getCache).mockImplementation((key: string) => {
			if (key === 'flights:DEN:LAX:2025-08-01:2025-08-05') return cachedData as any;
			return null;
		});

		const response = await GET(event(validParams));
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.flights).toEqual([{ price: 200, airline: 'United' }]);
		expect(body.fallbackUrl).toBeTruthy();
		expect(flightProvider.searchFlights).not.toHaveBeenCalled();
	});

	it('returns 503 SCRAPE_UNAVAILABLE when failKey hits (scrape error cache)', async () => {
		vi.mocked(getCache).mockImplementation((key: string) => {
			if (key === 'flights:fail:DEN:LAX:2025-08-01:2025-08-05') return true as any;
			return null;
		});

		const response = await GET(event(validParams));
		expect(response.status).toBe(503);
		const body = await response.json();
		expect(body.code).toBe('SCRAPE_UNAVAILABLE');
		expect(body.error).toMatch(/temporarily unavailable/i);
		expect(body.fallbackUrl).toBeTruthy();
		expect(flightProvider.searchFlights).not.toHaveBeenCalled();
	});

	it('returns 200 with empty flights when emptyKey hits (no-inventory cache)', async () => {
		// This is the key fix for the NO_INVENTORY regression — the client maps
		// 200-empty to NO_INVENTORY (sticky skip), not null (transient retry).
		vi.mocked(getCache).mockImplementation((key: string) => {
			if (key === 'flights:empty:DEN:LAX:2025-08-01:2025-08-05') return true as any;
			return null;
		});

		const response = await GET(event(validParams));
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.flights).toEqual([]);
		expect(body.fallbackUrl).toBeTruthy();
		expect(flightProvider.searchFlights).not.toHaveBeenCalled();
	});

	it('returns 429 with Retry-After header on QueueFullError', async () => {
		vi.mocked(flightProvider.searchFlights).mockRejectedValue(new QueueFullError());

		const response = await GET(event(validParams));
		expect(response.status).toBe(429);
		expect(response.headers.get('Retry-After')).toBe('2');
		const body = await response.json();
		expect(body.error).toMatch(/too many/i);
		expect(body.code).toBe('QUEUE_FULL');
	});

	it('returns 503 with SCRAPE_UNAVAILABLE on fresh scrape failure and caches with FLIGHT_FAILURE TTL', async () => {
		vi.mocked(flightProvider.searchFlights).mockRejectedValue(new Error('scrape failed'));

		const response = await GET(event(validParams));
		expect(response.status).toBe(503);
		const body = await response.json();
		expect(body.code).toBe('SCRAPE_UNAVAILABLE');
		expect(body.error).toMatch(/temporarily unavailable/i);
		expect(body.fallbackUrl).toBeTruthy();
		expect(setCache).toHaveBeenCalledWith(
			'flights:fail:DEN:LAX:2025-08-01:2025-08-05',
			true,
			TTL.FLIGHT_FAILURE
		);
	});

	it('caches successful results with FLIGHTS TTL', async () => {
		const result = {
			flights: [{ price: 150, airline: 'Southwest' }],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(flightProvider.searchFlights).mockResolvedValue(result as any);

		const response = await GET(event(validParams));
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.flights).toHaveLength(1);
		expect(setCache).toHaveBeenCalledWith(
			'flights:DEN:LAX:2025-08-01:2025-08-05',
			result,
			TTL.FLIGHTS
		);
	});

	it('caches empty-inventory under flights:empty:* (sticky, drives client NO_INVENTORY)', async () => {
		const result = {
			flights: [],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(flightProvider.searchFlights).mockResolvedValue(result as any);

		const response = await GET(event(validParams));
		expect(response.status).toBe(200);
		// Zero-inventory writes the empty-key, NOT the fail-key — scrape errors and
		// "upstream said no flights" must stay distinguishable so the client's
		// per-comp noInventory skip set only locks on genuine empties.
		expect(setCache).toHaveBeenCalledWith(
			'flights:empty:DEN:LAX:2025-08-01:2025-08-05',
			true,
			TTL.FLIGHTS_EMPTY
		);
	});

	it('caches a combined search under its whole list, never under a single route', async () => {
		const params = { ...validParams, origin: 'DEN,COS', destination: 'LAX,SNA' };
		const answer = { flights: [], fetchedAt: '2025-07-01T00:00:00Z' };
		vi.mocked(flightProvider.searchFlights).mockResolvedValueOnce(answer);
		expect((await GET(event(params))).status).toBe(200);
		vi.mocked(flightProvider.searchFlights).mockRejectedValueOnce(new Error('held'));
		expect((await GET(event(params))).status).toBe(503);

		const suffix = 'DEN,COS:LAX,SNA:2025-08-01:2025-08-05';
		expect(vi.mocked(setCache).mock.calls.map(([key]) => key)).toEqual([
			`flights:empty:${suffix}`,
			`flights:fail:${suffix}`
		]);
	});

	it.each([
		['a wrong fare', { flights: [{ origin: 'DEN', destination: 'LAX', price: 1 }] }],
		['no flights', { flights: [] }],
		['a refusal', new Error('held')]
	])('never lets %s on a combined page answer for one route', async (_, page) => {
		const cache = new Map<string, unknown>();
		vi.mocked(getCache).mockImplementation((key) => (cache.get(key) ?? null) as never);
		vi.mocked(setCache).mockImplementation((key, value) => void cache.set(key, value));
		vi.mocked(deleteCache).mockImplementation((key) => void cache.delete(key));
		const own = { flights: [{ origin: 'DEN', destination: 'LAX', price: 300 }] };
		vi.mocked(flightProvider.searchFlights).mockImplementation(async (_, destination) => {
			if (!destination.includes(',')) return own as never;
			if (page instanceof Error) throw page;
			return page as never;
		});
		const combined = { ...validParams, destination: 'LAX,SNA' };

		await GET(event(combined));
		expect((await (await GET(event(validParams))).json()).flights).toEqual(own.flights);
		await GET(event(combined));
		expect((await (await GET(event(validParams))).json()).flights).toEqual(own.flights);
		// Each was looked up once and then came from its own entry.
		expect(flightProvider.searchFlights).toHaveBeenCalledTimes(2);
	});

	it('accepts several airports only in a round trip, up to 7 per side', async () => {
		const list = 'LAX,SNA,BUR,LGB,ONT,PSP,SAN,SFO';
		const { returnDate, ...oneWay } = validParams;
		expect(returnDate).toBeDefined();
		for (const params of [
			{ ...oneWay, destination: 'LAX,SNA' },
			{ ...validParams, destination: list },
			{ ...validParams, destination: 'LAX,' }
		]) {
			expect((await GET(event(params))).status).toBe(400);
		}
		expect(flightProvider.searchFlights).not.toHaveBeenCalled();
	});

	it('always includes fallbackUrl in response body', async () => {
		const result = {
			flights: [{ price: 99, airline: 'Frontier' }],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(flightProvider.searchFlights).mockResolvedValue(result as any);

		const response = await GET(event(validParams));
		const body = await response.json();
		expect(body.fallbackUrl).toBe('https://www.google.com/travel/flights/mock');
	});

	it('supports optional returnDate (one-way) with :oneway cache and coalesce keys', async () => {
		const { returnDate: _omit, ...oneWayParams } = validParams;
		const result = {
			flights: [{ price: 110, currency: 'USD', airline: 'United' }],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(flightProvider.searchFlights).mockResolvedValue(result as any);

		const response = await GET(event(oneWayParams));
		expect(response.status).toBe(200);
		expect(encodeFlightSearch).toHaveBeenCalledWith('DEN', 'LAX', '2025-08-01', undefined);
		expect(buildFlightsUrl).toHaveBeenCalledWith('mock-tfs', 'USD');
		expect(withCoalesce).toHaveBeenCalledWith(
			'flights:DEN:LAX:2025-08-01:oneway',
			expect.any(Function)
		);
		expect(flightProvider.searchFlights).toHaveBeenCalledWith(
			'DEN',
			'LAX',
			'2025-08-01',
			undefined,
			'USD'
		);
		expect(setCache).toHaveBeenCalledWith('flights:DEN:LAX:2025-08-01:oneway', result, TTL.FLIGHTS);
	});

	it('returns 400 when returnDate is provided but invalid', async () => {
		const response = await GET(event({ ...validParams, returnDate: '2025-99-99' }));
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.code).toBe('INVALID_PARAMETER');
		expect(body.error).toMatch(/returnDate/i);
	});

	it('normalizes currency case-insensitively and namespaces non-USD cache keys', async () => {
		const result = {
			flights: [{ price: 180, currency: 'EUR', airline: 'Lufthansa' }],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(flightProvider.searchFlights).mockResolvedValue(result as any);

		const response = await GET(event({ ...validParams, currency: 'eur' }));
		expect(response.status).toBe(200);
		expect(buildFlightsUrl).toHaveBeenCalledWith('mock-tfs', 'EUR');
		expect(withCoalesce).toHaveBeenCalledWith(
			'flights:DEN:LAX:2025-08-01:2025-08-05:EUR',
			expect.any(Function)
		);
		expect(flightProvider.searchFlights).toHaveBeenCalledWith(
			'DEN',
			'LAX',
			'2025-08-01',
			'2025-08-05',
			'EUR'
		);
		expect(setCache).toHaveBeenCalledWith(
			'flights:DEN:LAX:2025-08-01:2025-08-05:EUR',
			result,
			TTL.FLIGHTS
		);
	});

	it('namespaces emptyKey and failKey for one-way + non-USD currency', async () => {
		const { returnDate: _omit, ...oneWayParams } = validParams;
		vi.mocked(flightProvider.searchFlights).mockResolvedValue({
			flights: [],
			fetchedAt: '2025-07-01T00:00:00Z'
		});
		const emptyRes = await GET(event({ ...oneWayParams, currency: 'JPY' }));
		expect(emptyRes.status).toBe(200);
		expect(setCache).toHaveBeenCalledWith(
			'flights:empty:DEN:LAX:2025-08-01:oneway:JPY',
			true,
			TTL.FLIGHTS_EMPTY
		);

		vi.mocked(flightProvider.searchFlights).mockRejectedValue(new Error('fail'));
		const failRes = await GET(event({ ...oneWayParams, currency: 'JPY' }));
		expect(failRes.status).toBe(503);
		expect(setCache).toHaveBeenCalledWith(
			'flights:fail:DEN:LAX:2025-08-01:oneway:JPY',
			true,
			TTL.FLIGHT_FAILURE
		);
	});

	it('returns 400 for unsupported currency', async () => {
		const response = await GET(event({ ...validParams, currency: 'XYZ' }));
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.code).toBe('INVALID_PARAMETER');
		expect(body.error).toMatch(/currency/i);
	});

	it('passes valid maxStops only to encodeFlightSearch without fragmenting cacheKey', async () => {
		const result = {
			flights: [{ price: 220, currency: 'USD', airline: 'Delta' }],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(flightProvider.searchFlights).mockResolvedValue(result as any);

		const response = await GET(event({ ...validParams, maxStops: '0' }));
		expect(response.status).toBe(200);
		expect(encodeFlightSearch).toHaveBeenCalledWith('DEN', 'LAX', '2025-08-01', '2025-08-05', {
			maxStops: 0
		});
		expect(withCoalesce).toHaveBeenCalledWith(
			'flights:DEN:LAX:2025-08-01:2025-08-05',
			expect.any(Function)
		);
		expect(flightProvider.searchFlights).toHaveBeenCalledWith(
			'DEN',
			'LAX',
			'2025-08-01',
			'2025-08-05',
			'USD'
		);
		expect(setCache).toHaveBeenCalledWith(
			'flights:DEN:LAX:2025-08-01:2025-08-05',
			result,
			TTL.FLIGHTS
		);
	});

	it('returns 400 for invalid maxStops', async () => {
		for (const bad of ['3', '-1', 'nonstop']) {
			const response = await GET(event({ ...validParams, maxStops: bad }));
			expect(response.status).toBe(400);
			const body = await response.json();
			expect(body.code).toBe('INVALID_PARAMETER');
			expect(body.error).toMatch(/maxStops/i);
		}
	});

	it('returns roundTripFallbackUrl on one-way return lookup with outboundDepartDate without altering cache keys', async () => {
		const cachedData = {
			flights: [{ price: 140, currency: 'GBP', airline: 'easyJet' }],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(getCache).mockImplementation((key: string) => {
			if (key === 'flights:GVA:LTN:2025-08-05:oneway:GBP') return cachedData as any;
			return null;
		});
		vi.mocked(encodeFlightSearch).mockReturnValueOnce('oneway-tfs').mockReturnValueOnce('rt-tfs');
		vi.mocked(buildFlightsUrl)
			.mockReturnValueOnce('https://www.google.com/travel/flights?tfs=oneway-tfs&curr=GBP')
			.mockReturnValueOnce('https://www.google.com/travel/flights?tfs=rt-tfs&curr=GBP');

		const response = await GET(
			event({
				origin: 'GVA',
				destination: 'LTN',
				departDate: '2025-08-05',
				outboundDepartDate: '2025-08-01',
				currency: 'GBP',
				maxStops: '0'
			})
		);
		expect(response.status).toBe(200);
		expect(encodeFlightSearch).toHaveBeenNthCalledWith(1, 'GVA', 'LTN', '2025-08-05', undefined, {
			maxStops: 0
		});
		expect(encodeFlightSearch).toHaveBeenNthCalledWith(
			2,
			'LTN',
			'GVA',
			'2025-08-01',
			'2025-08-05',
			{
				maxStops: 0
			}
		);
		const body = await response.json();
		expect(body.fallbackUrl).toBe('https://www.google.com/travel/flights?tfs=oneway-tfs&curr=GBP');
		expect(body.roundTripFallbackUrl).toBe(
			'https://www.google.com/travel/flights?tfs=rt-tfs&curr=GBP'
		);
		expect(flightProvider.searchFlights).not.toHaveBeenCalled();
	});

	it('returns 400 for invalid outboundDepartDate', async () => {
		const response = await GET(
			event({
				origin: 'GVA',
				destination: 'LTN',
				departDate: '2025-08-05',
				outboundDepartDate: '2025-13-40'
			})
		);
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.code).toBe('INVALID_PARAMETER');
		expect(body.error).toMatch(/outboundDepartDate/i);
	});

	it('clears stale emptyKey and failKey when fresh scrape finds flights', async () => {
		const result = {
			flights: [{ price: 108, currency: 'USD', airline: 'Ryanair' }],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(flightProvider.searchFlights).mockResolvedValue(result as any);

		const response = await GET(event({ ...validParams, nocache: '1' }));
		expect(response.status).toBe(200);
		expect(setCache).toHaveBeenCalledWith(
			'flights:DEN:LAX:2025-08-01:2025-08-05',
			result,
			TTL.FLIGHTS
		);
		expect(deleteCache).toHaveBeenCalledWith('flights:empty:DEN:LAX:2025-08-01:2025-08-05');
		expect(deleteCache).toHaveBeenCalledWith('flights:fail:DEN:LAX:2025-08-01:2025-08-05');
	});

	it('performs paired round-trip return lookup when outboundDepartDate and outboundSegments are supplied', async () => {
		const retSeg = [
			{ from: 'DAY', to: 'ORD', date: '2025-08-05', airline: 'UA', flightNumber: '777' }
		];
		const result = {
			flights: [
				{
					price: 586,
					currency: 'USD',
					airline: 'United',
					origin: 'DAY',
					destination: 'COS',
					departureTime: '2025-08-05T05:40:00',
					arrivalTime: '2025-08-05T10:56:00',
					duration: 316,
					stops: 0,
					segments: retSeg
				}
			],
			fetchedAt: '2025-07-01T00:00:00Z'
		};
		vi.mocked(flightProvider.searchFlights).mockResolvedValue(result as any);
		vi.mocked(encodeFlightSearch)
			.mockReturnValueOnce('ow-tfs')
			.mockReturnValueOnce('rt-tfs')
			.mockReturnValueOnce('booking-tfs');
		vi.mocked(buildFlightsUrl)
			.mockReturnValueOnce('https://www.google.com/travel/flights/ow')
			.mockReturnValueOnce('https://www.google.com/travel/flights/rt')
			.mockReturnValueOnce('https://www.google.com/travel/flights/booking');

		const expectedOutboundSegs = [
			{ from: 'COS', to: 'DEN', date: '2025-08-01', airline: 'UA', flightNumber: '4642' },
			{ from: 'DEN', to: 'DAY', date: '2025-08-01', airline: 'UA', flightNumber: '1234' }
		];

		const response = await GET(
			event({
				origin: 'DAY',
				destination: 'COS',
				departDate: '2025-08-05',
				outboundDepartDate: '2025-08-01',
				outboundSegments: 'COS.DEN.2025-08-01.UA.4642,DEN.DAY.2025-08-01.UA.1234'
			})
		);
		expect(response.status).toBe(200);
		expect(withCoalesce).toHaveBeenCalledWith(
			'flights:rtret:COS:DAY:2025-08-01:2025-08-05:COS.DEN.2025-08-01.UA.4642,DEN.DAY.2025-08-01.UA.1234',
			expect.any(Function)
		);
		expect(flightProvider.searchFlights).toHaveBeenCalledWith(
			'COS',
			'DAY',
			'2025-08-01',
			'2025-08-05',
			'USD',
			{ selectedOutboundSegments: expectedOutboundSegs }
		);
		const body = await response.json();
		expect(body.pricingMode).toBe('round-trip-total');
		expect(body.roundTripFallbackUrl).toBe('https://www.google.com/travel/flights/rt');
		expect(body.flights[0].price).toBe(586);
		expect(body.flights[0].bookingUrl).toBe('https://www.google.com/travel/flights/booking');
		expect(encodeFlightSearch).toHaveBeenNthCalledWith(
			3,
			'COS',
			'DAY',
			'2025-08-01',
			'2025-08-05',
			{
				selectedOutboundSegments: expectedOutboundSegs,
				selectedReturnSegments: retSeg
			}
		);
	});

	it('never shares a paired-return cache entry between different outbound legs', async () => {
		vi.mocked(flightProvider.searchFlights).mockResolvedValue({
			flights: [],
			fetchedAt: '2025-07-01T00:00:00Z'
		});
		// Same airlines and flight numbers throughout; only an airport or date differs.
		const variants = [
			'COS.DEN.2025-08-01.UA.4642,DEN.DAY.2025-08-01.UA.1234',
			'COS.ORD.2025-08-01.UA.4642,ORD.DAY.2025-08-01.UA.1234',
			'COS.DEN.2025-08-01.UA.4642,DEN.DAY.2025-08-02.UA.1234'
		];
		vi.mocked(withCoalesce).mockClear();
		for (const outboundSegments of variants) {
			await GET(
				event({
					origin: 'DAY',
					destination: 'COS',
					departDate: '2025-08-05',
					outboundDepartDate: '2025-08-01',
					outboundSegments
				})
			);
		}
		const keys = vi.mocked(withCoalesce).mock.calls.map(([key]) => key);
		expect(new Set(keys).size).toBe(variants.length);
	});

	it('never scrapes with cached=only', async () => {
		const response = await GET(event({ ...validParams, cached: 'only' }));
		expect(response.status).toBe(504);
		expect((await response.json()).code).toBe('NOT_CACHED');
		expect(flightProvider.searchFlights).not.toHaveBeenCalled();
		expect(setCache).not.toHaveBeenCalled();
	});

	it('returns 400 for invalid outboundSegments cases', async () => {
		const badCases: Array<Record<string, string>> = [
			{
				origin: 'DAY',
				destination: 'COS',
				departDate: '2025-08-05',
				outboundSegments: 'COS.DAY.2025-08-01.UA.4642' // missing outboundDepartDate
			},
			{
				origin: 'DAY',
				destination: 'COS',
				departDate: '2025-08-05',
				returnDate: '2025-08-07',
				outboundDepartDate: '2025-08-01',
				outboundSegments: 'COS.DAY.2025-08-01.UA.4642' // combined with returnDate
			},
			{
				origin: 'DAY',
				destination: 'COS',
				departDate: '2025-08-01',
				outboundDepartDate: '2025-08-05',
				outboundSegments: 'COS.DAY.2025-08-05.UA.4642' // inverted dates
			},
			{
				origin: 'DAY',
				destination: 'COS',
				departDate: '2025-08-05',
				outboundDepartDate: '2025-08-01',
				outboundSegments: 'not-valid-segments'
			},
			{
				origin: 'DAY',
				destination: 'COS',
				departDate: '2025-08-05',
				outboundDepartDate: '2025-08-01',
				outboundSegments: 'DEN.DAY.2025-08-01.UA.4642' // origin != COS
			}
		];

		for (const params of badCases) {
			const res = await GET(event(params));
			expect(res.status).toBe(400);
			const body = await res.json();
			expect(body.code).toBe('INVALID_PARAMETER');
		}
	});

	describe('expired answers', () => {
		const SUFFIX = 'DEN:LAX:2025-08-01:2025-08-05';
		/** Rows that expired an hour ago, for whatever key is asked for. */
		const expireRows = (...keys: string[]) =>
			vi
				.mocked(getCacheEntry)
				.mockImplementation((key: string) =>
					keys.includes(key) ? { value: true as never, expiresAt: Date.now() - 3600_000 } : null
				);

		beforeEach(() => {
			vi.mocked(flightProvider.searchFlights).mockResolvedValue({
				flights: [{ price: 300 } as never],
				fetchedAt: '2025-07-01T00:00:00Z'
			});
		});

		it('stale=1 returns an expired "no flights" with its real age, even after a failed recheck', async () => {
			expireRows(`flights:empty:${SUFFIX}`);
			vi.mocked(getCache).mockImplementation((key: string) =>
				key === `flights:fail:${SUFFIX}` ? (true as never) : null
			);

			const res = await GET(event({ ...validParams, stale: '1' }));
			expect(res.status).toBe(200);
			expect(await res.json()).toMatchObject({
				flights: [],
				stale: true,
				fetchedAt: '2025-06-30T21:00:00.000Z', // 2h to live, expired 1h ago
				fallbackUrl: expect.any(String)
			});
			expect(flightProvider.searchFlights).not.toHaveBeenCalled();
		});

		it('stale=1 never returns an expired fare', async () => {
			expireRows(`flights:${SUFFIX}`);
			const body = await (await GET(event({ ...validParams, stale: '1' }))).json();
			expect(body.stale).toBeUndefined();
			expect(body.flights).toEqual([{ price: 300 }]);
			expect(flightProvider.searchFlights).toHaveBeenCalledOnce();
		});

		it('asks Google when stale=1 is missing', async () => {
			expireRows(`flights:empty:${SUFFIX}`);
			const body = await (await GET(event(validParams))).json();
			expect(body.stale).toBeUndefined();
			expect(flightProvider.searchFlights).toHaveBeenCalledOnce();
		});
	});
});
