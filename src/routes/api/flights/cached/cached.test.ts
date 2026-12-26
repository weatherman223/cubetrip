import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import { makeEvent, makeFlightResult } from '$lib/test-utils/fixtures';

// The real cache in a temporary file, so these tests compare what the two flight
// endpoints really read. Hoisted because the cache opens as soon as it's imported.
const dbPath = await vi.hoisted(async () => {
	const { mkdtempSync } = await import('node:fs');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	return (process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'cached-flights-')), 'cache.db'));
});

vi.mock('$lib/server/flights', () => ({
	flightProvider: { searchFlights: vi.fn() }
}));

import { POST } from './+server';
import { GET } from '../+server';
import { flightProvider } from '$lib/server/flights';
import { deleteCache, setCache } from '$lib/server/cache';
import { CACHED_FLIGHTS_LIMITS, type CachedFlightsAnswer } from '$lib/utils/cached-flights';

const NOW = new Date('2027-01-01T00:00:00Z');
const HOUR = 60 * 60 * 1000;
const ROUTE = 'DEN:LAX:2027-01-08:2027-01-11';
const cachedFlights = {
	flights: [makeFlightResult({ price: 120 })],
	fetchedAt: '2026-12-31T20:00:00.000Z'
};

const search = {
	origins: ['DEN'],
	firstDay: 1,
	lastDay: 3,
	trips: [{ startDate: '2027-01-09', returnDate: '2027-01-11', airports: ['LAX', 'SFO'] }]
};

async function post(body: unknown): Promise<Response> {
	const request = new Request('http://localhost/api/flights/cached', {
		method: 'POST',
		body: typeof body === 'string' ? body : JSON.stringify(body)
	});

	return POST({ request } as any);
}

async function getAnswers(body: unknown = search): Promise<CachedFlightsAnswer[]> {
	const res = await post(body);
	expect(res.status).toBe(200);
	return (await res.json()).answers;
}

const keys: string[] = [];
function cache(key: string, value: unknown, ttlMs = HOUR) {
	keys.push(key);
	setCache(key, value, ttlMs);
}

describe('POST /api/flights/cached', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: NOW });
		vi.mocked(flightProvider.searchFlights).mockReset().mockRejectedValue(new Error('scraped!'));
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('went to the network!')));
	});

	afterEach(() => {
		// This endpoint must never cause a request to Google or WCA.
		expect(fetch).not.toHaveBeenCalled();
		vi.unstubAllGlobals();
		vi.useRealTimers();
		for (const key of keys.splice(0)) deleteCache(key);
	});

	afterAll(() => rmSync(dirname(dbPath), { recursive: true, force: true }));

	describe('answers exactly like /api/flights', () => {
		async function expectSameAnswer(currency?: string, maxStops?: number) {
			const [origin, destination, departDate, returnDate] = ROUTE.split(':');
			const params: Record<string, string> = {
				origin,
				destination,
				departDate,
				returnDate,
				stale: '1'
			};
			if (currency) params.currency = currency;
			if (maxStops !== undefined) params.maxStops = String(maxStops);

			const answers = await getAnswers({ ...search, currency, maxStops });
			expect(answers.map((a) => a.route)).toEqual([ROUTE]);
			const single = await GET(makeEvent('/api/flights', params));
			expect(answers[0].status).toBe(single.status);
			expect(answers[0].body).toEqual(await single.json());
			expect(flightProvider.searchFlights).not.toHaveBeenCalled();
			return answers[0].body as { flights?: unknown[]; fallbackUrl: string; pricingMode: string };
		}

		it('for cached flights', async () => {
			cache(`flights:${ROUTE}`, cachedFlights);
			const body = await expectSameAnswer();
			expect(body.flights).toEqual(cachedFlights.flights);
			expect(body.pricingMode).toBe('round-trip-total');
		});

		it('for a route known to have no flights', async () => {
			cache(`flights:empty:${ROUTE}`, true);
			expect((await expectSameAnswer()).flights).toEqual([]);
		});

		it('for an expired "no flights", until it is too old to use', async () => {
			cache(`flights:empty:${ROUTE}`, true, 2 * HOUR);
			cache(`flights:fail:${ROUTE}`, true, 12 * HOUR);
			vi.advanceTimersByTime(3 * HOUR);
			expect(await expectSameAnswer()).toMatchObject({
				flights: [],
				stale: true,
				fetchedAt: NOW.toISOString()
			});
			const [{ expiresInMs }] = await getAnswers();
			expect(expiresInMs).toBe(9 * HOUR);
			vi.advanceTimersByTime(expiresInMs);
			expect((await getAnswers())[0].status).toBe(200);
			vi.advanceTimersByTime(1);
			expect(await getAnswers()).toEqual([]);
		});

		it('for a route whose last lookup failed', async () => {
			cache(`flights:fail:${ROUTE}`, true);
			expect((await expectSameAnswer()).fallbackUrl).toContain('google.com/travel/flights');
		});

		it('prefers flights over "no flights" over "failed"', async () => {
			cache(`flights:fail:${ROUTE}`, true);
			cache(`flights:empty:${ROUTE}`, true);
			expect((await expectSameAnswer()).flights).toEqual([]);
			cache(`flights:${ROUTE}`, cachedFlights);
			expect((await expectSameAnswer()).flights).toHaveLength(1);
		});

		it('falls through to the next kind when a better one has expired', async () => {
			cache(`flights:${ROUTE}`, cachedFlights, 1000);
			cache(`flights:empty:${ROUTE}`, true, HOUR);
			vi.advanceTimersByTime(1000); // still valid at exactly its expiry
			expect((await expectSameAnswer()).flights).toHaveLength(1);
			vi.advanceTimersByTime(1);
			expect((await expectSameAnswer()).flights).toEqual([]);
		});

		it('with the stop limit in the Google Flights link', async () => {
			cache(`flights:${ROUTE}`, cachedFlights);
			const unlimited = await expectSameAnswer();
			const nonstop = await expectSameAnswer(undefined, 0);
			expect(nonstop.fallbackUrl).not.toBe(unlimited.fallbackUrl);
		});

		it('in another currency, without mixing the two', async () => {
			cache(`flights:${ROUTE}`, cachedFlights);
			expect(await getAnswers({ ...search, currency: 'EUR' })).toEqual([]);
			cache(`flights:${ROUTE}:EUR`, { ...cachedFlights, flights: [{ price: 99 }] });
			expect((await expectSameAnswer('EUR')).flights).toEqual([{ price: 99 }]);
			expect((await expectSameAnswer()).flights).toEqual(cachedFlights.flights);
		});
	});

	it('agrees with /api/flights on every route, whatever is in the cache', async () => {
		// Few enough routes that rows often collide, and the same choices on every run.
		let seed = 1;
		const random = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
		const pick = <T>(list: readonly T[]): T => list[random(list.length)];
		const origins = ['DEN', 'COS'];
		const airports = ['LAX', 'SFO', 'SAN', 'COS'];
		const departDates = ['2027-01-06', '2027-01-07', '2027-01-08'];
		const values = {
			'': [cachedFlights],
			'empty:': [true, '2026-12-31T23:00:00Z'],
			'fail:': [true]
		};
		const seen = { cached: 0, missing: 0 };

		for (let round = 0; round < 40; round++) {
			for (const key of keys.splice(0)) deleteCache(key);
			for (let i = 0; i < 120; i++) {
				const kind = pick(['', 'empty:', 'fail:'] as const);
				const back = pick(['2027-01-11', '2027-01-12', 'oneway']);
				const route = [pick(origins), pick(airports), pick(departDates), back].join(':');
				// Too old to use, expired, expiring at this very moment, or still valid.
				const ttl = pick([-11 * HOUR, -1, 0, HOUR]);
				cache(`flights:${kind}${route}${pick(['', ':EUR'])}`, pick<unknown>(values[kind]), ttl);
			}
			const currency = pick(['USD', 'EUR']);
			const maxStops = pick([undefined, 0, 1]);
			const returnDate = pick(['2027-01-11', '2027-01-12']);
			const trips = [{ startDate: '2027-01-09', returnDate, airports }];
			const answers = await getAnswers({ ...search, origins, currency, maxStops, trips });
			const byRoute = new Map(answers.map((a) => [a.route, a]));

			for (const origin of origins)
				for (const destination of airports.filter((a) => a !== origin))
					for (const departDate of departDates) {
						const route = [origin, destination, departDate, returnDate].join(':');
						const params = { origin, destination, departDate, returnDate, currency, stale: '1' };
						const stops: Record<string, string> =
							maxStops === undefined ? {} : { maxStops: String(maxStops) };
						vi.mocked(flightProvider.searchFlights).mockClear();
						const single = await GET(makeEvent('/api/flights', { ...params, ...stops }));
						const answer = byRoute.get(route);
						byRoute.delete(route);
						seen[answer ? 'cached' : 'missing']++;
						// Left out of the batch exactly when /api/flights has to look it up.
						expect(flightProvider.searchFlights).toHaveBeenCalledTimes(answer ? 0 : 1);
						if (answer) {
							expect(answer.status).toBe(single.status);
							expect(answer.body).toEqual(await single.json());
						} else {
							// That lookup failed (see beforeEach), which it also remembers.
							keys.push(`flights:fail:${route}${currency === 'EUR' ? ':EUR' : ''}`);
						}
					}
			expect(byRoute.size).toBe(0);
		}
		// Both have to be common for this to mean anything.
		expect(seen.cached).toBeGreaterThan(200);
		expect(seen.missing).toBeGreaterThan(200);
	});

	it('leaves out what is not cached, instead of looking it up', async () => {
		expect(await getAnswers()).toEqual([]);
		expect(flightProvider.searchFlights).not.toHaveBeenCalled();
	});

	it('leaves out expired rows and rows from an older schema', async () => {
		cache(`flights:${ROUTE}`, cachedFlights, 1000);
		vi.advanceTimersByTime(1001);
		expect(await getAnswers()).toEqual([]);

		cache(`flights:${ROUTE}`, cachedFlights);
		expect(await getAnswers()).toHaveLength(1);
		const db = new Database(dbPath);
		db.prepare('UPDATE cache SET version = 0 WHERE key = ?').run(`flights:${ROUTE}`);
		db.close();
		expect(await getAnswers()).toEqual([]);
	});

	it('says how much longer each answer is valid', async () => {
		cache(`flights:${ROUTE}`, cachedFlights, HOUR);
		vi.advanceTimersByTime(60_000);
		expect((await getAnswers())[0].expiresInMs).toBe(HOUR - 60_000);
	});

	it('only sends routes this search can use', async () => {
		const wanted = [
			'DEN:LAX:2027-01-06:2027-01-11', // earliest day asked for
			'DEN:SFO:2027-01-08:2027-01-11' // latest
		];
		const others = [
			'DEN:LAX:2027-01-05:2027-01-11', // too early
			'DEN:LAX:2027-01-09:2027-01-11', // too late
			'DEN:LAX:2027-01-08:2027-01-12', // other return date
			'DEN:LAX:2027-01-08:oneway',
			'DEN:JFK:2027-01-08:2027-01-11', // airport not asked for
			'COS:LAX:2027-01-08:2027-01-11' // home not asked for
		];
		for (const route of [...wanted, ...others]) cache(`flights:${route}`, cachedFlights);
		expect((await getAnswers()).map((a) => a.route).sort()).toEqual(wanted);
	});

	it('answers for several homes, never from an airport to itself', async () => {
		cache('flights:LAX:SFO:2027-01-08:2027-01-11', cachedFlights);
		cache('flights:LAX:LAX:2027-01-08:2027-01-11', cachedFlights);
		cache(`flights:empty:${ROUTE}`, true);
		const answers = await getAnswers({ ...search, origins: ['DEN', 'LAX'] });
		expect(answers.map((a) => a.route)).toEqual([ROUTE, 'LAX:SFO:2027-01-08:2027-01-11']);
	});

	it('sends a route shared by two competitions once', async () => {
		cache(`flights:${ROUTE}`, cachedFlights);
		const trips = [search.trips[0], search.trips[0]];
		expect(await getAnswers({ ...search, trips })).toHaveLength(1);
	});

	it('cuts an answer short at 3MB, as valid JSON, without the routes that did not fit', async () => {
		const airports = ['LAX', 'SFO', 'SAN', 'COS', 'BUR'];
		const large = { ...cachedFlights, padding: 'x'.repeat(800_000) };
		for (const airport of airports) cache(`flights:DEN:${airport}:2027-01-08:2027-01-11`, large);
		const res = await post({ ...search, trips: [{ ...search.trips[0], airports }] });
		const text = await res.text();
		expect(text.length).toBeLessThan(3_000_100);
		const { answers } = JSON.parse(text) as { answers: CachedFlightsAnswer[] };
		expect(answers.map((a) => a.route.split(':')[1])).toEqual(airports.slice(0, 3));
		for (const answer of answers) expect(answer.body).toMatchObject(large);
	});

	it('stops reading a request that is larger than any valid one', async () => {
		const oversized = JSON.stringify(search) + ' '.repeat(10_000);
		// With a length, as browsers send it, nothing is read at all.
		const unread = { headers: new Headers({ 'content-length': String(oversized.length) }) };

		expect((await POST({ request: unread } as any)).status).toBe(400);

		// Without one, it stops soon after the limit, however much is still coming.
		let sent = 0;
		const endless = new ReadableStream({
			pull(stream) {
				sent += 4000;
				stream.enqueue(new Uint8Array(4000).fill(32));
			}
		});
		const init = { method: 'POST', body: endless, duplex: 'half' } as RequestInit;
		const request = new Request('http://localhost/api/flights/cached', init);

		expect((await POST({ request } as any)).status).toBe(400);
		expect(sent).toBeLessThan(25_000);
	});

	it('turns requests away while too many are waiting, then accepts them again', async () => {
		cache(`flights:${ROUTE}`, cachedFlights);
		const responses = await Promise.all(Array.from({ length: 30 }, () => post(search)));
		const statuses = responses.map((r) => r.status);
		expect(statuses.filter((s) => s === 200)).toHaveLength(21);
		expect(statuses.filter((s) => s === 429)).toHaveLength(9);
		expect(responses.find((r) => r.status === 429)?.headers.get('retry-after')).toBe('1');
		expect(await getAnswers()).toHaveLength(1);
	});

	it.each([
		['not JSON', 'nope{'],
		['null', null],
		['no origins', { ...search, origins: [] }],
		['a malformed origin', { ...search, origins: ['DENV'] }],
		['a lowercase origin', { ...search, origins: ['den'] }],
		['an origin that is not text', { ...search, origins: [['DEN']] }],
		[
			'too many origins',
			{ ...search, origins: Array(CACHED_FLIGHTS_LIMITS.origins + 1).fill('DEN') }
		],
		['a negative day', { ...search, firstDay: -1 }],
		['a fractional day', { ...search, firstDay: 0.5 }],
		['days in the wrong order', { ...search, firstDay: 3, lastDay: 1 }],
		['more than a week of days', { ...search, lastDay: CACHED_FLIGHTS_LIMITS.days }],
		[
			'more work than an ordinary search needs',
			{ ...search, lastDay: 7, trips: Array(CACHED_FLIGHTS_LIMITS.trips).fill(search.trips[0]) }
		],
		['an unsupported currency', { ...search, currency: 'BTC' }],
		['an invalid maxStops', { ...search, maxStops: 3 }],
		['maxStops as text', { ...search, maxStops: '1' }],
		['no trips', { ...search, trips: [] }],
		[
			'too many trips',
			{ ...search, trips: Array(CACHED_FLIGHTS_LIMITS.trips + 1).fill(search.trips[0]) }
		],
		['a null trip', { ...search, trips: [null] }],
		['an impossible date', { ...search, trips: [{ ...search.trips[0], startDate: '2027-02-30' }] }],
		['a missing date', { ...search, trips: [{ ...search.trips[0], returnDate: undefined }] }],
		['a malformed airport', { ...search, trips: [{ ...search.trips[0], airports: ['LA%'] }] }],
		[
			'too many airports',
			{
				...search,
				trips: [
					{
						...search.trips[0],
						airports: Array(CACHED_FLIGHTS_LIMITS.airports + 1).fill('LAX')
					}
				]
			}
		]
	])('rejects %s', async (_, body) => {
		const res = await post(body);
		expect(res.status).toBe(400);
		expect((await res.json()).code).toBe('INVALID_PARAMETER');
	});
});
