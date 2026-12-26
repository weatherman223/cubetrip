import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { CompFlightData } from '$lib/types';
import type { FlightResult } from '$lib/server/flights/types';
import { makeEnrichedCompetition, makeFlightResult } from '$lib/test-utils/fixtures';

vi.mock('./airport-lookup', () => ({
	findNearestAirports: vi.fn(() => [
		{
			airport: {
				iata: 'LAX',
				name: 'LAX',
				latitude: 33.94,
				longitude: -118.41,
				city: 'LA',
				country: 'US'
			},
			distanceKm: 50
		},
		{
			airport: {
				iata: 'SFO',
				name: 'SFO',
				latitude: 37.62,
				longitude: -122.38,
				city: 'SF',
				country: 'US'
			},
			distanceKm: 200
		},
		{
			airport: {
				iata: 'SAN',
				name: 'SAN',
				latitude: 32.73,
				longitude: -117.19,
				city: 'San Diego',
				country: 'US'
			},
			distanceKm: 180
		},
		{
			airport: {
				iata: 'SJC',
				name: 'SJC',
				latitude: 37.36,
				longitude: -121.93,
				city: 'San Jose',
				country: 'US'
			},
			distanceKm: 250
		},
		{
			airport: {
				iata: 'OAK',
				name: 'OAK',
				latitude: 37.72,
				longitude: -122.22,
				city: 'Oakland',
				country: 'US'
			},
			distanceKm: 260
		},
		{
			airport: {
				iata: 'SMF',
				name: 'SMF',
				latitude: 38.7,
				longitude: -121.59,
				city: 'Sacramento',
				country: 'US'
			},
			distanceKm: 400
		},
		{
			airport: {
				iata: 'BUR',
				name: 'BUR',
				latitude: 34.2,
				longitude: -118.36,
				city: 'Burbank',
				country: 'US'
			},
			distanceKm: 60
		},
		{
			airport: {
				iata: 'LGB',
				name: 'LGB',
				latitude: 33.82,
				longitude: -118.15,
				city: 'Long Beach',
				country: 'US'
			},
			distanceKm: 70
		},
		{
			airport: {
				iata: 'ONT',
				name: 'ONT',
				latitude: 34.06,
				longitude: -117.6,
				city: 'Ontario',
				country: 'US'
			},
			distanceKm: 90
		},
		{
			airport: {
				iata: 'SNA',
				name: 'SNA',
				latitude: 33.68,
				longitude: -117.87,
				city: 'Santa Ana',
				country: 'US'
			},
			distanceKm: 100
		},
		{
			airport: {
				iata: 'PSP',
				name: 'PSP',
				latitude: 33.83,
				longitude: -116.51,
				city: 'Palm Springs',
				country: 'US'
			},
			distanceKm: 200
		},
		{
			airport: {
				iata: 'FAT',
				name: 'FAT',
				latitude: 36.78,
				longitude: -119.72,
				city: 'Fresno',
				country: 'US'
			},
			distanceKm: 350
		},
		{
			airport: {
				iata: 'RNO',
				name: 'RNO',
				latitude: 39.5,
				longitude: -119.77,
				city: 'Reno',
				country: 'US'
			},
			distanceKm: 500
		},
		{
			airport: {
				iata: 'LAS',
				name: 'LAS',
				latitude: 36.08,
				longitude: -115.15,
				city: 'Las Vegas',
				country: 'US'
			},
			distanceKm: 370
		},
		{
			airport: {
				iata: 'PHX',
				name: 'PHX',
				latitude: 33.44,
				longitude: -112.01,
				city: 'Phoenix',
				country: 'US'
			},
			distanceKm: 580
		},
		{
			airport: {
				iata: 'TUS',
				name: 'TUS',
				latitude: 32.12,
				longitude: -110.94,
				city: 'Tucson',
				country: 'US'
			},
			distanceKm: 680
		},
		{
			airport: {
				iata: 'ABQ',
				name: 'ABQ',
				latitude: 35.04,
				longitude: -106.61,
				city: 'Albuquerque',
				country: 'US'
			},
			distanceKm: 950
		},
		{
			airport: {
				iata: 'SEA',
				name: 'SEA',
				latitude: 47.45,
				longitude: -122.31,
				city: 'Seattle',
				country: 'US'
			},
			distanceKm: 1500
		},
		{
			airport: {
				iata: 'PDX',
				name: 'PDX',
				latitude: 45.59,
				longitude: -122.6,
				city: 'Portland',
				country: 'US'
			},
			distanceKm: 1300
		},
		{
			airport: {
				iata: 'SLC',
				name: 'SLC',
				latitude: 40.79,
				longitude: -111.98,
				city: 'Salt Lake City',
				country: 'US'
			},
			distanceKm: 800
		}
	])
}));

import {
	shiftDate,
	fetchFlightForAirport,
	searchFlightsForComp,
	fetchFlightsForCompetitions,
	isFlightLate,
	isDayOverEverywhere,
	computeTargetReturnDate,
	selectFilteredFlight,
	fetchReturnFlights,
	filterCatchableReturnFlights,
	retryFailedAirportsForComp,
	resolveOutboundSegments,
	type FlightSearchOptions
} from './flight-search';
import { findNearestAirports } from './airport-lookup';
import { isChoiceOutdated } from './flight-choice';

function makeFetchResponse(flights: ReturnType<typeof makeFlightResult>[], fallbackUrl?: string) {
	return {
		ok: true,
		json: async () => ({
			flights,
			fetchedAt: '2025-08-14T00:00:00Z',
			fallbackUrl
		})
	} as unknown as Response;
}

// Before the dates in every fixture, so that no departure day counts as over.
beforeEach(() => {
	vi.useFakeTimers({ now: new Date('2025-08-01T00:00:00Z'), toFake: ['Date'] });
});

afterEach(() => {
	vi.useRealTimers();
});

describe('shiftDate', () => {
	it('normal subtract: 2025-06-15 - 1 = 2025-06-14', () => {
		expect(shiftDate('2025-06-15', -1)).toBe('2025-06-14');
	});

	it('normal add: 2025-06-15 + 1 = 2025-06-16', () => {
		expect(shiftDate('2025-06-15', 1)).toBe('2025-06-16');
	});

	it('month boundary: 2025-07-01 - 1 = 2025-06-30', () => {
		expect(shiftDate('2025-07-01', -1)).toBe('2025-06-30');
	});

	it('year boundary: 2026-01-01 - 1 = 2025-12-31', () => {
		expect(shiftDate('2026-01-01', -1)).toBe('2025-12-31');
	});

	// shiftDate must be pure calendar math, independent of process timezone.
	// The old local-midnight/toISOString implementation returned the PREVIOUS
	// day for every user in a UTC+ zone — even for a zero-day shift. These
	// pass in any TZ now; CI/local runs under TZ=Asia/Tokyo prove it.
	it('identity: shifting by 0 days returns the same date in any timezone', () => {
		expect(shiftDate('2026-08-15', 0)).toBe('2026-08-15');
	});
});

describe('fetchFlightForAirport', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('success returns a hit with the AirportFlight payload', async () => {
		const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
		global.fetch = vi
			.fn()
			.mockResolvedValue(makeFetchResponse([flight], 'https://flights.google.com'));

		const result = await fetchFlightForAirport('DEN', 'LAX', '2025-08-14', '2025-08-17');

		expect(result.kind).toBe('hit');
		if (result.kind !== 'hit') throw new Error('expected hit');
		expect(result.result.flight.origin).toBe('DEN');
		expect(result.result.flight.destination).toBe('LAX');
		expect(result.result.flight.price).toBe(199);
		expect(result.result.fetchedAt).toBe('2025-08-14T00:00:00Z');
		expect(result.result.fallbackUrl).toBe('https://flights.google.com');
	});

	it('HTTP error (res.ok=false) returns an error result (non-sticky)', async () => {
		global.fetch = vi.fn().mockResolvedValue({ ok: false } as Response);

		const result = await fetchFlightForAirport('DEN', 'LAX', '2025-08-14', '2025-08-17');
		expect(result).toEqual({ kind: 'error', fallbackUrl: null });
	});

	it('HTTP 503 body fallbackUrl is preserved on error results', async () => {
		global.fetch = vi.fn().mockResolvedValue({
			ok: false,
			json: async () => ({
				error: 'Flight data temporarily unavailable',
				code: 'SCRAPE_UNAVAILABLE',
				fallbackUrl: 'https://www.google.com/travel/flights/search?tfs=SENTINEL'
			})
		} as unknown as Response);

		const result = await fetchFlightForAirport('DEN', 'LAX', '2025-08-14', '2025-08-17');
		expect(result).toEqual({
			kind: 'error',
			fallbackUrl: 'https://www.google.com/travel/flights/search?tfs=SENTINEL'
		});
	});

	it('empty response returns empty carrying the fallbackUrl', async () => {
		global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([], 'https://flights.google.com'));

		const result = await fetchFlightForAirport('DEN', 'LAX', '2025-08-14', '2025-08-17');
		expect(result).toEqual({ kind: 'empty', fallbackUrl: 'https://flights.google.com' });
	});

	it('fetch throws returns an error result with null fallbackUrl', async () => {
		global.fetch = vi.fn().mockRejectedValue(new Error('network error'));

		const result = await fetchFlightForAirport('DEN', 'LAX', '2025-08-14', '2025-08-17');
		expect(result).toEqual({ kind: 'error', fallbackUrl: null });
	});

	describe('onRouteEvent', () => {
		const ctx = { compId: 'TestComp2025', compName: 'Test Comp' };

		it('emits start then hit (with price) for a successful fetch', async () => {
			const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
			global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([flight]));

			const events: string[] = [];
			await fetchFlightForAirport(
				'DEN',
				'LAX',
				'2025-08-14',
				'2025-08-17',
				false,
				1,
				(e) => {
					if (e.kind === 'hit') events.push(`${e.kind}:${e.price}`);
					else events.push(e.kind);
				},
				ctx
			);

			expect(events).toEqual(['start', 'hit:199']);
		});

		it('emits start then empty when API returns zero flights', async () => {
			global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([]));

			const events: string[] = [];
			await fetchFlightForAirport(
				'DEN',
				'LAX',
				'2025-08-14',
				'2025-08-17',
				false,
				1,
				(e) => events.push(e.kind),
				ctx
			);

			expect(events).toEqual(['start', 'empty']);
		});

		it('emits start then error on HTTP failure', async () => {
			global.fetch = vi.fn().mockResolvedValue({ ok: false } as Response);

			const events: string[] = [];
			await fetchFlightForAirport(
				'DEN',
				'LAX',
				'2025-08-14',
				'2025-08-17',
				false,
				1,
				(e) => events.push(e.kind),
				ctx
			);

			expect(events).toEqual(['start', 'error']);
		});

		it('emits start then error when fetch throws', async () => {
			global.fetch = vi.fn().mockRejectedValue(new Error('boom'));

			const events: string[] = [];
			await fetchFlightForAirport(
				'DEN',
				'LAX',
				'2025-08-14',
				'2025-08-17',
				false,
				1,
				(e) => events.push(e.kind),
				ctx
			);

			expect(events).toEqual(['start', 'error']);
		});

		it('every emitted event carries route context (compId, compName, route, daysBefore)', async () => {
			const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
			global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([flight]));

			const captured: Array<Record<string, unknown>> = [];
			await fetchFlightForAirport(
				'DEN',
				'LAX',
				'2025-08-14',
				'2025-08-17',
				false,
				3,
				(e) => captured.push(e as unknown as Record<string, unknown>),
				ctx
			);

			expect(captured).toHaveLength(2);
			for (const e of captured) {
				expect(e.compId).toBe('TestComp2025');
				expect(e.compName).toBe('Test Comp');
				expect(e.origin).toBe('DEN');
				expect(e.destination).toBe('LAX');
				expect(e.daysBefore).toBe(3);
			}
		});

		it('does nothing when no callback is provided', async () => {
			const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
			global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([flight]));

			// Just confirm no throw and result is unchanged.
			const result = await fetchFlightForAirport('DEN', 'LAX', '2025-08-14', '2025-08-17');
			expect(result).not.toBeNull();
		});
	});

	describe('cheapest in-time itinerary selection', () => {
		const comp = makeEnrichedCompetition({
			start_date: '2025-08-15',
			end_date: '2025-08-16',
			wcif: null
		});
		const ctx = { compId: 'TestComp2025', compName: 'Test Comp' };

		it('picks the cheapest in-time itinerary when data.flights[0] arrives late', async () => {
			const lateCheapest = makeFlightResult({
				origin: 'DEN',
				destination: 'LAX',
				price: 150,
				arrivalTime: '2025-08-15T10:00:00' // lands on comp start_date → late
			});
			const inTimeSecond = makeFlightResult({
				origin: 'DEN',
				destination: 'LAX',
				price: 240,
				arrivalTime: '2025-08-14T22:00:00' // lands day before → in time
			});
			const inTimeThird = makeFlightResult({
				origin: 'DEN',
				destination: 'LAX',
				price: 310,
				arrivalTime: '2025-08-14T18:00:00'
			});
			global.fetch = vi
				.fn()
				.mockResolvedValue(makeFetchResponse([lateCheapest, inTimeSecond, inTimeThird]));

			const events: Array<{ kind: string; price?: number }> = [];
			const result = await fetchFlightForAirport(
				'DEN',
				'LAX',
				'2025-08-14',
				'2025-08-17',
				false,
				1,
				(e) => events.push({ kind: e.kind, price: e.price }),
				ctx,
				comp
			);

			expect(result.kind).toBe('hit');
			if (result.kind !== 'hit') throw new Error('expected hit');
			expect(result.result.flight.price).toBe(240);
			expect(result.result.flight.arrivalTime).toBe('2025-08-14T22:00:00');
			expect(events).toEqual([
				{ kind: 'start', price: undefined },
				{ kind: 'hit', price: 240 }
			]);
		});

		it('falls back to data.flights[0] when all returned itineraries are late', async () => {
			const lateCheapest = makeFlightResult({
				origin: 'DEN',
				destination: 'LAX',
				price: 150,
				arrivalTime: '2025-08-15T10:00:00'
			});
			const lateSecond = makeFlightResult({
				origin: 'DEN',
				destination: 'LAX',
				price: 240,
				arrivalTime: '2025-08-15T14:00:00'
			});
			global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([lateCheapest, lateSecond]));

			const events: Array<{ kind: string; price?: number }> = [];
			const result = await fetchFlightForAirport(
				'DEN',
				'LAX',
				'2025-08-14',
				'2025-08-17',
				false,
				1,
				(e) => events.push({ kind: e.kind, price: e.price }),
				ctx,
				comp
			);

			expect(result.kind).toBe('hit');
			if (result.kind !== 'hit') throw new Error('expected hit');
			expect(result.result.flight.price).toBe(150);
			expect(events).toEqual([
				{ kind: 'start', price: undefined },
				{ kind: 'hit', price: 150 }
			]);
		});
	});

	describe('429 retry and AbortSignal', () => {
		const ctx = { compId: 'TestComp2025', compName: 'Test Comp' };

		it('retries 429 responses honoring Retry-After header and emits single terminal hit', async () => {
			vi.useFakeTimers();
			try {
				const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 215 });
				const fetchMock = vi
					.fn()
					.mockResolvedValueOnce({
						ok: false,
						status: 429,
						headers: new Headers({ 'Retry-After': '1' }),
						json: async () => ({ error: 'Queue full' })
					} as unknown as Response)
					.mockResolvedValueOnce(makeFetchResponse([flight]));
				global.fetch = fetchMock;

				const events: string[] = [];
				const promise = fetchFlightForAirport(
					'DEN',
					'LAX',
					'2025-08-14',
					'2025-08-17',
					false,
					1,
					(e) => events.push(e.kind === 'hit' ? `hit:${e.price}` : e.kind),
					ctx
				);

				await vi.advanceTimersByTimeAsync(999);
				expect(fetchMock).toHaveBeenCalledTimes(1);

				await vi.advanceTimersByTimeAsync(1);
				const result = await promise;

				expect(fetchMock).toHaveBeenCalledTimes(2);
				expect(result.kind).toBe('hit');
				expect(events).toEqual(['start', 'hit:215']);
			} finally {
				vi.useRealTimers();
			}
		});

		it('caps Retry-After at 5s and defaults to 2s when header is absent', async () => {
			vi.useFakeTimers();
			try {
				const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
				const fetchMock = vi
					.fn()
					.mockResolvedValueOnce({
						ok: false,
						status: 429,
						headers: new Headers({ 'Retry-After': '30' }),
						json: async () => ({})
					} as unknown as Response)
					.mockResolvedValueOnce({
						ok: false,
						status: 429,
						headers: new Headers(),
						json: async () => ({})
					} as unknown as Response)
					.mockResolvedValueOnce(makeFetchResponse([flight]));
				global.fetch = fetchMock;

				const promise = fetchFlightForAirport('DEN', 'LAX', '2025-08-14', '2025-08-17');

				// First retry capped at 5000ms (not 30000ms)
				await vi.advanceTimersByTimeAsync(4999);
				expect(fetchMock).toHaveBeenCalledTimes(1);
				await vi.advanceTimersByTimeAsync(1);
				expect(fetchMock).toHaveBeenCalledTimes(2);

				// Second retry defaults to 2000ms when Retry-After is missing
				await vi.advanceTimersByTimeAsync(1999);
				expect(fetchMock).toHaveBeenCalledTimes(2);
				await vi.advanceTimersByTimeAsync(1);

				const result = await promise;
				expect(fetchMock).toHaveBeenCalledTimes(3);
				expect(result.kind).toBe('hit');
			} finally {
				vi.useRealTimers();
			}
		});

		it('returns error after exhausting 2 retries on persistent 429', async () => {
			vi.useFakeTimers();
			try {
				const fetchMock = vi.fn().mockImplementation(() =>
					Promise.resolve({
						ok: false,
						status: 429,
						headers: new Headers({ 'Retry-After': '1' }),
						json: async () => ({ fallbackUrl: 'https://flights.google.com/retry' })
					} as unknown as Response)
				);
				global.fetch = fetchMock;

				const events: string[] = [];
				const promise = fetchFlightForAirport(
					'DEN',
					'LAX',
					'2025-08-14',
					'2025-08-17',
					false,
					1,
					(e) => events.push(e.kind),
					ctx
				);

				await vi.advanceTimersByTimeAsync(2000);
				const result = await promise;

				expect(fetchMock).toHaveBeenCalledTimes(3);
				expect(result).toEqual({
					kind: 'error',
					fallbackUrl: 'https://flights.google.com/retry'
				});
				expect(events).toEqual(['start', 'error']);
			} finally {
				vi.useRealTimers();
			}
		});

		it('aborts during 429 Retry-After sleep without retrying or emitting error', async () => {
			vi.useFakeTimers();
			try {
				const controller = new AbortController();
				const fetchMock = vi.fn().mockResolvedValue({
					ok: false,
					status: 429,
					headers: new Headers({ 'Retry-After': '5' }),
					json: async () => ({})
				} as unknown as Response);
				global.fetch = fetchMock;

				const events: string[] = [];
				const promise = fetchFlightForAirport(
					'DEN',
					'LAX',
					'2025-08-14',
					'2025-08-17',
					false,
					1,
					(e) => events.push(e.kind),
					ctx,
					undefined,
					controller.signal
				);

				await vi.advanceTimersByTimeAsync(100);
				controller.abort();
				const result = await promise;

				expect(fetchMock).toHaveBeenCalledTimes(1);
				expect(result).toEqual({ kind: 'error', fallbackUrl: null });
				expect(events).toEqual(['start']);
			} finally {
				vi.useRealTimers();
			}
		});

		it('pre-aborted signal returns immediately without calling fetch or emitting events', async () => {
			const controller = new AbortController();
			controller.abort();
			const fetchMock = vi.fn();
			global.fetch = fetchMock;

			const events: string[] = [];
			const result = await fetchFlightForAirport(
				'DEN',
				'LAX',
				'2025-08-14',
				'2025-08-17',
				false,
				1,
				(e) => events.push(e.kind),
				ctx,
				undefined,
				controller.signal
			);

			expect(fetchMock).not.toHaveBeenCalled();
			expect(events).toEqual([]);
			expect(result).toEqual({ kind: 'error', fallbackUrl: null });
		});
	});
});

describe('searchFlightsForComp', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('first batch has results: returns primary flight', async () => {
		const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
		global.fetch = vi
			.fn()
			.mockResolvedValue(makeFetchResponse([flight], 'https://flights.google.com'));

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34.0,
			longitude_degrees: -118.0,
			start_date: '2025-08-15',
			end_date: '2025-08-16'
		});

		const result = await searchFlightsForComp(comp, ['DEN']);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.flight.destination).toBe('LAX');
		expect(result.fallbackUrl).toBe('https://flights.google.com');
	});

	it('all routes empty: primary is null but the fallbackUrl still survives', async () => {
		// "Check on Google Flights" exists precisely for the case where no route
		// returned a flight — the deep link must not be discarded with the
		// empty results.
		global.fetch = vi
			.fn()
			.mockResolvedValue(makeFetchResponse([], 'https://flights.google.com/?tfs=SENTINEL'));

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34.0,
			longitude_degrees: -118.0,
			start_date: '2025-08-15',
			end_date: '2025-08-16'
		});

		const result = await searchFlightsForComp(comp, ['DEN']);

		expect(result.primary).toBeNull();
		expect(result.fallbackUrl).toBe('https://flights.google.com/?tfs=SENTINEL');
	});

	it('all routes erroring (503): fallbackUrl from the error body still survives', async () => {
		global.fetch = vi.fn().mockResolvedValue({
			ok: false,
			json: async () => ({
				error: 'Flight data temporarily unavailable',
				code: 'SCRAPE_UNAVAILABLE',
				fallbackUrl: 'https://flights.google.com/?tfs=FAILURE'
			})
		} as unknown as Response);

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34.0,
			longitude_degrees: -118.0,
			start_date: '2025-08-15',
			end_date: '2025-08-16'
		});

		const result = await searchFlightsForComp(comp, ['DEN']);

		expect(result.primary).toBeNull();
		expect(result.fallbackUrl).toBe('https://flights.google.com/?tfs=FAILURE');
	});

	it('first batch empty, expands to second batch', async () => {
		const flight = makeFlightResult({ origin: 'DEN', destination: 'SMF', price: 250 });
		let callCount = 0;
		global.fetch = vi.fn().mockImplementation(() => {
			callCount++;
			// First 5 calls return no flights, next batch returns results
			if (callCount <= 5) {
				return Promise.resolve(makeFetchResponse([]));
			}
			return Promise.resolve(makeFetchResponse([flight], 'https://flights.google.com'));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34.0,
			longitude_degrees: -118.0,
			start_date: '2025-08-15',
			end_date: '2025-08-16'
		});

		const result = await searchFlightsForComp(comp, ['DEN']);

		expect(result.primary).not.toBeNull();
		// Should have searched beyond the first batch of 5
		expect(callCount).toBeGreaterThan(5);
	});

	it('sets cheaperAlt when farther airport is cheaper', async () => {
		const flights: Record<string, ReturnType<typeof makeFlightResult>> = {
			LAX: makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 300 }),
			SFO: makeFlightResult({ origin: 'DEN', destination: 'SFO', price: 150 }),
			SAN: makeFlightResult({ origin: 'DEN', destination: 'SAN', price: 400 }),
			SJC: makeFlightResult({ origin: 'DEN', destination: 'SJC', price: 350 }),
			OAK: makeFlightResult({ origin: 'DEN', destination: 'OAK', price: 280 })
		};

		global.fetch = vi.fn().mockImplementation((url: string) => {
			const dest = new URL(url, 'http://localhost').searchParams.get('destination');
			const flight = dest && flights[dest];
			if (flight) {
				return Promise.resolve(makeFetchResponse([flight]));
			}
			return Promise.resolve(makeFetchResponse([]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34.0,
			longitude_degrees: -118.0,
			start_date: '2025-08-15',
			end_date: '2025-08-16'
		});

		const result = await searchFlightsForComp(comp, ['DEN']);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.flight.destination).toBe('LAX');
		expect(result.cheaperAlt).not.toBeNull();
		expect(result.cheaperAlt!.flight.destination).toBe('SFO');
		expect(result.cheaperAlt!.flight.price).toBeLessThan(result.primary!.flight.price);
	});

	it('excludes home airport from destinations', async () => {
		// Set up findNearestAirports to include the home airport
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'DEN',
					name: 'DEN',
					latitude: 39.86,
					longitude: -104.67,
					city: 'Denver',
					country: 'US'
				},
				distanceKm: 10
			},
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 33.94,
					longitude: -118.41,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 1400
			}
		]);

		const fetchCalls: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const dest = new URL(url, 'http://localhost').searchParams.get('destination');
			fetchCalls.push(dest!);
			const flight = makeFlightResult({ origin: 'DEN', destination: dest!, price: 199 });
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 39.7,
			longitude_degrees: -104.9,
			start_date: '2025-08-15',
			end_date: '2025-08-16'
		});

		await searchFlightsForComp(comp, ['DEN']);

		// DEN should not appear as a destination in any fetch call
		expect(fetchCalls).not.toContain('DEN');
	});
});

describe('isFlightLate', () => {
	it('WCIF present: compares against schedule start (precise)', () => {
		const flight = { arrivalTime: '2025-08-15T11:30:00' };
		const comp = makeEnrichedCompetition({
			start_date: '2025-08-15',
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: null,
				competitorCount: 0,
				registrationStatus: 'open',
				scheduleStartTime: '2025-08-15T12:00:00Z',
				scheduleEndTime: '2025-08-16T18:00:00Z',
				venueTimezone: null
			}
		});
		expect(isFlightLate(flight, comp)).toBe(false);
	});

	it('WCIF present: arrival after schedule start is late', () => {
		const flight = { arrivalTime: '2025-08-15T13:30:00' };
		const comp = makeEnrichedCompetition({
			start_date: '2025-08-15',
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: null,
				competitorCount: 0,
				registrationStatus: 'open',
				scheduleStartTime: '2025-08-15T12:00:00',
				scheduleEndTime: '2025-08-16T18:00:00',
				venueTimezone: null
			}
		});
		expect(isFlightLate(flight, comp)).toBe(true);
	});

	it('WCIF null: arriving on comp start date is treated as late', () => {
		const flight = { arrivalTime: '2025-08-15T03:30:00' };
		const comp = makeEnrichedCompetition({ start_date: '2025-08-15', wcif: null });
		expect(isFlightLate(flight, comp)).toBe(true);
	});

	it('WCIF null: arriving the day before is not late', () => {
		const flight = { arrivalTime: '2025-08-14T23:55:00' };
		const comp = makeEnrichedCompetition({ start_date: '2025-08-15', wcif: null });
		expect(isFlightLate(flight, comp)).toBe(false);
	});

	it('flight with empty arrivalTime and no duration hint is not flagged', () => {
		const flight = { arrivalTime: '', duration: 0 };
		const comp = makeEnrichedCompetition({ start_date: '2025-08-15', wcif: null });
		expect(isFlightLate(flight, comp)).toBe(false);
	});

	it('falls back to duration estimate when arrivalTime is missing (long-haul)', () => {
		// 14h47m DEN -> WAW leaving one day before: noon + 887m = Apr 26 local.
		const flight = { arrivalTime: '', duration: 887 };
		const comp = makeEnrichedCompetition({ start_date: '2026-04-26', wcif: null });
		expect(isFlightLate(flight, comp, 1)).toBe(true);
	});

	it('duration-estimate says not late for short-haul one day before', () => {
		// 3h flight leaving the day before lands the same (prior) day.
		const flight = { arrivalTime: '', duration: 180 };
		const comp = makeEnrichedCompetition({ start_date: '2026-04-26', wcif: null });
		expect(isFlightLate(flight, comp, 1)).toBe(false);
	});

	// WCIF schedule times are UTC instants; Google arrival times are naive
	// venue-local. The comparison must convert to venue-local wall-clock time —
	// the raw string compare was wrong by the venue's full UTC offset.
	it('US venue (CDT, UTC-5): arriving 1h AFTER the 9am local start is late', () => {
		// Comp in Chicago starts 9:00 AM CDT = 14:00Z
		const comp = makeEnrichedCompetition({
			start_date: '2026-08-15',
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 50,
				registrationStatus: 'open',
				scheduleStartTime: '2026-08-15T14:00:00Z',
				scheduleEndTime: '2026-08-15T23:00:00Z',
				venueTimezone: 'America/Chicago'
			}
		});
		// Lands 10:00 AM Chicago local — an hour after round 1 started.
		expect(isFlightLate({ arrivalTime: '2026-08-15T10:00:00' }, comp)).toBe(true);
	});

	it('EU venue (CEST, UTC+2): arriving 1h BEFORE the 9am local start is NOT late', () => {
		// Comp in Berlin starts 9:00 AM CEST = 07:00Z
		const comp = makeEnrichedCompetition({
			start_date: '2026-08-15',
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 50,
				registrationStatus: 'open',
				scheduleStartTime: '2026-08-15T07:00:00Z',
				scheduleEndTime: '2026-08-15T16:00:00Z',
				venueTimezone: 'Europe/Berlin'
			}
		});
		// Lands 8:00 AM Berlin local — an hour of slack before the start.
		expect(isFlightLate({ arrivalTime: '2026-08-15T08:00:00' }, comp)).toBe(false);
	});

	it('invalid venue timezone falls back to the raw comparison without throwing', () => {
		const comp = makeEnrichedCompetition({
			start_date: '2026-08-15',
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 50,
				registrationStatus: 'open',
				scheduleStartTime: '2026-08-15T14:00:00Z',
				scheduleEndTime: '2026-08-15T23:00:00Z',
				venueTimezone: 'Not/AZone'
			}
		});
		expect(() => isFlightLate({ arrivalTime: '2026-08-15T10:00:00' }, comp)).not.toThrow();
	});
});

describe('searchFlightsForComp — multi-day', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'VCE',
					name: 'Venice Marco Polo',
					latitude: 45.51,
					longitude: 12.35,
					city: 'Venice',
					country: 'IT'
				},
				distanceKm: 30
			}
		]);
	});

	// Build a fetch mock keyed by departDate so each day can return a distinct flight.
	function fetchByDepartDate(byDate: Record<string, Partial<FlightFixture> | null>) {
		return vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			const destination = parsed.searchParams.get('destination')!;
			const spec = byDate[departDate];
			if (!spec) return Promise.resolve(makeFetchResponse([]));
			const flight = makeFlightResult({
				origin: 'DEN',
				destination,
				price: spec.price,
				arrivalTime: spec.arrivalTime
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});
	}

	it('Case A: daysBefore=1 arrives in time → picks daysBefore=1', async () => {
		global.fetch = fetchByDepartDate({
			'2026-05-29': { price: 1200, arrivalTime: '2026-05-29T18:00:00' },
			'2026-05-28': { price: 1800, arrivalTime: '2026-05-28T18:00:00' },
			'2026-05-27': { price: 2000, arrivalTime: '2026-05-27T18:00:00' }
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 3);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.daysBefore).toBe(1);
		expect(result.primary!.flight.price).toBe(1200);
	});

	it('Case B: daysBefore=1 late, daysBefore=2 in time → picks daysBefore=2', async () => {
		global.fetch = fetchByDepartDate({
			// Leaves May 29, arrives May 30 during comp (late)
			'2026-05-29': { price: 1346, arrivalTime: '2026-05-30T10:00:00' },
			// Leaves May 28, arrives May 29 (in time)
			'2026-05-28': { price: 1500, arrivalTime: '2026-05-29T12:00:00' },
			'2026-05-27': { price: 1700, arrivalTime: '2026-05-28T12:00:00' }
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 3);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.daysBefore).toBe(2);
		expect(result.primary!.flight.price).toBe(1500);
	});

	it('Case C: all days late within max → picks cheapest late (partial)', async () => {
		global.fetch = fetchByDepartDate({
			'2026-05-29': { price: 1346, arrivalTime: '2026-05-30T10:00:00' },
			'2026-05-28': { price: 900, arrivalTime: '2026-05-30T08:00:00' },
			'2026-05-27': { price: 1100, arrivalTime: '2026-05-30T07:00:00' }
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 3);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.flight.price).toBe(900);
		// This flight is still late (partial attendance).
		expect(isFlightLate(result.primary!.flight, comp)).toBe(true);
	});

	it('Case D: max=2 searches both days and picks cheapest in-time', async () => {
		// Mode B: user opted into a 2-day window, so we compare both and the cheaper
		// in-time option wins even though the later departure (day-1) also arrives in time.
		const queriedDates = new Set<string>();
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			const destination = parsed.searchParams.get('destination')!;
			queriedDates.add(departDate);
			const price = departDate === '2026-05-29' ? 1500 : 800;
			const arrivalTime = `${departDate}T18:00:00`;
			const flight = makeFlightResult({ origin: 'DEN', destination, price, arrivalTime });
			return Promise.resolve(makeFetchResponse([flight]));
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 2);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.daysBefore).toBe(2);
		expect(result.primary!.flight.price).toBe(800);
		expect(queriedDates.has('2026-05-29')).toBe(true);
		expect(queriedDates.has('2026-05-28')).toBe(true);
	});

	it('Case E: scheduleStartTime null + arrival on comp start date → treated as late', async () => {
		// Only one in-window option lands on the comp start date itself.
		global.fetch = fetchByDepartDate({
			'2026-05-29': { price: 1000, arrivalTime: '2026-05-30T03:00:00' },
			'2026-05-28': { price: 1200, arrivalTime: '2026-05-29T03:00:00' }
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31',
			wcif: null
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 2);

		expect(result.primary).not.toBeNull();
		// Day-before-1 is treated as late (arrivalDate == start_date), so day-before-2 wins.
		expect(result.primary!.daysBefore).toBe(2);
		expect(result.primary!.flight.price).toBe(1200);
	});

	it('Case F: maxDaysBeforeComp=1 matches today — only one date tuple queried', async () => {
		let callCount = 0;
		const departDates = new Set<string>();
		global.fetch = vi.fn().mockImplementation((url: string) => {
			callCount++;
			const parsed = new URL(url, 'http://localhost');
			departDates.add(parsed.searchParams.get('departDate')!);
			const flight = makeFlightResult({
				origin: 'DEN',
				destination: 'VCE',
				price: 1200,
				arrivalTime: '2026-05-29T18:00:00'
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 1);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.daysBefore).toBe(1);
		expect(departDates.size).toBe(1);
		expect(departDates.has('2026-05-29')).toBe(true);
		expect(callCount).toBe(1);
	});

	it('max=1 does NOT widen when day-1 returns null (server error / failure cache)', async () => {
		// Repro of the "slider 2→1 but card stays at LEAVES 2 DAYS BEFORE" bug:
		// day-1 is unavailable (e.g., failure-cached from a previous mode-B=2 run)
		// but day-2 has success-cached data. Mode A must NOT silently fall through
		// to day-2 — it should surface the day-1 unavailability instead.
		const queriedDates = new Set<string>();
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			const destination = parsed.searchParams.get('destination')!;
			queriedDates.add(departDate);
			if (departDate === '2026-05-01') {
				// Day-1 server returns no flights (mimics failure cache hit)
				return Promise.resolve(makeFetchResponse([]));
			}
			const flight = makeFlightResult({
				origin: 'DEN',
				destination,
				price: 326,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 36.85,
			longitude_degrees: -76,
			start_date: '2026-05-02',
			end_date: '2026-05-02'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 1);

		expect(result.primary).toBeNull();
		// Only day-1 was queried; we did not fall through to day-2.
		expect(queriedDates.has('2026-05-01')).toBe(true);
		expect(queriedDates.has('2026-04-30')).toBe(false);
	});

	it('Case G: max=1 auto-widens beyond the window when day-1 arrives late', async () => {
		// Day-1 lands during the comp; mode A should keep widening past the user's cap
		// of 1 up to the hard ceiling to find an in-time option.
		const queriedDates = new Set<string>();
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			const destination = parsed.searchParams.get('destination')!;
			queriedDates.add(departDate);
			const flight = makeFlightResult({
				origin: 'DEN',
				destination,
				price: 1000,
				// Day-1 (May 29) arrives during comp; day-2 (May 28) and day-3 (May 27) arrive before.
				arrivalTime:
					departDate === '2026-05-29'
						? '2026-05-30T10:00:00'
						: `${shiftDateForTest(departDate, 1)}T10:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 1);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.daysBefore).toBeGreaterThan(1);
		// Mode A is sequential and breaks on the first in-time day, which is day-2 here.
		expect(result.primary!.daysBefore).toBe(2);
		expect(queriedDates.has('2026-05-29')).toBe(true);
		expect(queriedDates.has('2026-05-28')).toBe(true);
	});

	it('Mode A (max=1) picks 2nd in-time fare on day-1 instead of needlessly widening', async () => {
		const queriedDates = new Set<string>();
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			const destination = parsed.searchParams.get('destination')!;
			queriedDates.add(departDate);
			const lateCheap = makeFlightResult({
				origin: 'DEN',
				destination,
				price: 200,
				arrivalTime: '2026-05-30T10:00:00'
			});
			const inTimeSecond = makeFlightResult({
				origin: 'DEN',
				destination,
				price: 340,
				arrivalTime: '2026-05-29T21:00:00'
			});
			return Promise.resolve(makeFetchResponse([lateCheap, inTimeSecond]));
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 1);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.daysBefore).toBe(1);
		expect(result.primary!.flight.price).toBe(340);
		expect(queriedDates.size).toBe(1);
		expect(queriedDates.has('2026-05-29')).toBe(true);
	});

	it('Case G2: max=1 widens for primary even when secondary already has in-time on day-1', async () => {
		// Two origins: JFK (primary, day-1 late, day-2 in-time) and EWR (secondary,
		// day-1 in-time). Old behavior would break on EWR's in-time day-1 and
		// display EWR or late-JFK as primary. New behavior keeps widening until JFK
		// itself goes in-time so the primary slot stays on the user's home airport.
		const queriedDates = new Set<string>();
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			queriedDates.add(`${origin}:${departDate}`);
			let arrivalTime: string;
			if (origin === 'JFK' && departDate === '2026-05-29') {
				arrivalTime = '2026-05-30T15:00:00'; // late
			} else {
				arrivalTime = `${departDate}T22:00:00`; // in-time (depart-day evening)
			}
			const flight = makeFlightResult({
				origin,
				destination,
				price: origin === 'JFK' ? 400 : 250,
				arrivalTime
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK', 'EWR'], 1);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.flight.origin).toBe('JFK'); // primary home wins
		expect(result.primary!.daysBefore).toBe(2); // widened past day-1 to find in-time JFK
		// Sanity: we did query day-2 for JFK
		expect(queriedDates.has('JFK:2026-05-28')).toBe(true);
	});

	it('onDayProgress fires once per day in order (mode B only)', async () => {
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			const flight = makeFlightResult({
				origin: 'DEN',
				destination,
				price: 1000,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const progress: Array<[number, number]> = [];
		await searchFlightsForComp(comp, ['DEN'], 3, false, (done, total) => {
			progress.push([done, total]);
		});

		expect(progress).toEqual([
			[1, 3],
			[2, 3],
			[3, 3]
		]);
	});

	it('onDayProgress is silent in mode A (max=1)', async () => {
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			const destination = parsed.searchParams.get('destination')!;
			const flight = makeFlightResult({
				origin: 'DEN',
				destination,
				price: 1000,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const onProgress = vi.fn();
		await searchFlightsForComp(comp, ['DEN'], 1, false, onProgress);

		expect(onProgress).not.toHaveBeenCalled();
	});

	it('no-inventory cache: day-2 skips destinations that returned empty on day-1', async () => {
		// Setup: 5 nearby airports. Day-1 (2026-05-29) → 4 return empty, 1 (VCE)
		// has a flight. Day-2 should skip the 4 empty ones entirely.
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: { iata: 'VCE', name: 'VCE', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 30
			},
			{
				airport: { iata: 'TSF', name: 'TSF', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 40
			},
			{
				airport: { iata: 'VRN', name: 'VRN', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 50
			},
			{
				airport: { iata: 'BGY', name: 'BGY', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 60
			},
			{
				airport: { iata: 'LIN', name: 'LIN', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 70
			}
		]);

		const requestLog: Array<{ dest: string; date: string }> = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const dest = parsed.searchParams.get('destination')!;
			const date = parsed.searchParams.get('departDate')!;
			requestLog.push({ dest, date });
			if (dest === 'VCE') {
				const flight = makeFlightResult({
					origin: 'DEN',
					destination: 'VCE',
					price: 1000,
					arrivalTime: `${date}T18:00:00`
				});
				return Promise.resolve(makeFetchResponse([flight]));
			}
			// Empty inventory for the other 4 airports.
			return Promise.resolve(makeFetchResponse([]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		await searchFlightsForComp(comp, ['DEN'], 2);

		const day1Requests = requestLog.filter((r) => r.date === '2026-05-29');
		const day2Requests = requestLog.filter((r) => r.date === '2026-05-28');

		// Day 1 probed all 5 airports (nothing known to be empty yet).
		expect(day1Requests.map((r) => r.dest).sort()).toEqual(['BGY', 'LIN', 'TSF', 'VCE', 'VRN']);
		// Day 2 skipped the 4 confirmed-empty airports and only probed VCE.
		expect(day2Requests.map((r) => r.dest)).toEqual(['VCE']);
	});

	it('no-inventory cache: errored destinations (non-ok) are NOT marked empty', async () => {
		// HTTP errors (429, 500, etc.) shouldn't poison the skip set — they
		// might succeed on retry. Only genuinely-empty scrapes are sticky.
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: { iata: 'VCE', name: 'VCE', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 30
			}
		]);

		const requestLog: Array<{ dest: string; date: string }> = [];
		let call = 0;
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			requestLog.push({
				dest: parsed.searchParams.get('destination')!,
				date: parsed.searchParams.get('departDate')!
			});
			call++;
			// First request fails (429-ish), later requests succeed with a flight.
			if (call === 1) return Promise.resolve({ ok: false } as Response);
			const flight = makeFlightResult({
				origin: 'DEN',
				destination: 'VCE',
				price: 1000,
				arrivalTime: '2026-05-28T18:00:00'
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		await searchFlightsForComp(comp, ['DEN'], 2);

		// Day-1 errored. Day-2 should still probe VCE — the error didn't
		// mark it as no-inventory.
		expect(requestLog.filter((r) => r.date === '2026-05-28').map((r) => r.dest)).toEqual(['VCE']);
	});

	it('no-inventory cache: skipCache=true disables the skip set (refresh path)', async () => {
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: { iata: 'VCE', name: 'VCE', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 30
			},
			{
				airport: { iata: 'TSF', name: 'TSF', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 40
			}
		]);

		const requestLog: Array<{ dest: string; date: string }> = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const dest = parsed.searchParams.get('destination')!;
			const date = parsed.searchParams.get('departDate')!;
			requestLog.push({ dest, date });
			if (dest === 'VCE') {
				const flight = makeFlightResult({
					origin: 'DEN',
					destination: 'VCE',
					price: 1000,
					arrivalTime: `${date}T18:00:00`
				});
				return Promise.resolve(makeFetchResponse([flight]));
			}
			return Promise.resolve(makeFetchResponse([]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		// skipCache=true — mimics the per-card refresh button.
		await searchFlightsForComp(comp, ['DEN'], 2, true);

		// With the skip disabled, day-2 re-probes TSF (even though day-1 proved it empty).
		const day2 = requestLog.filter((r) => r.date === '2026-05-28').map((r) => r.dest);
		expect(day2).toContain('TSF');
		expect(day2).toContain('VCE');
	});

	it('probes one extra chunk for a cheaperAlt when first chunk has only one destination', async () => {
		// Repro of the Cape May issue: DOV (Dover AFB) is nearest but has no
		// commercial flights, SBY (Salisbury) is next and has an expensive
		// one-stop, then a hub airport (PHL) sits in chunk 2. The algorithm
		// should surface PHL as the cheaperAlt instead of stopping at SBY.
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			// Chunk 1 — 5 closest
			{
				airport: { iata: 'DOV', name: 'DOV', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 50
			},
			{
				airport: { iata: 'ACY', name: 'ACY', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 60
			},
			{
				airport: { iata: 'OXB', name: 'OXB', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 70
			},
			{
				airport: { iata: 'SBY', name: 'SBY', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 80
			},
			{
				airport: { iata: 'ILG', name: 'ILG', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 90
			},
			// Chunk 2 — hubs
			{
				airport: { iata: 'PHL', name: 'PHL', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 100
			},
			{
				airport: { iata: 'EWR', name: 'EWR', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 120
			}
		]);

		const queried: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const dest = parsed.searchParams.get('destination')!;
			const date = parsed.searchParams.get('departDate')!;
			queried.push(dest);
			// Chunk-1 non-commercial / empty: DOV, OXB, ILG. SBY has $778. ACY empty (redirects here).
			const priceMap: Record<string, number> = { SBY: 778, PHL: 300, EWR: 310 };
			const price = priceMap[dest];
			if (price === undefined) return Promise.resolve(makeFetchResponse([]));
			const flight = makeFlightResult({
				origin: 'DEN',
				destination: dest,
				price,
				arrivalTime: `${date}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 38.93,
			longitude_degrees: -74.91,
			start_date: '2026-06-20',
			end_date: '2026-06-20'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 1);

		// Primary stays as SBY (nearest airport with flights).
		expect(result.primary).not.toBeNull();
		expect(result.primary!.flight.destination).toBe('SBY');
		expect(result.primary!.flight.price).toBe(778);

		// cheaperAlt surfaces PHL — cheapest in-hand that's cheaper than SBY.
		expect(result.cheaperAlt).not.toBeNull();
		expect(result.cheaperAlt!.flight.destination).toBe('PHL');
		expect(result.cheaperAlt!.flight.price).toBe(300);

		// Both chunks were probed (chunk-2 is what surfaced PHL).
		expect(queried).toContain('SBY');
		expect(queried).toContain('PHL');
	});

	it('stops at chunk 1 when it has ≥2 distinct destinations already', async () => {
		// No need to probe chunk 2 if chunk 1 has enough material for
		// primary + cheaperAlt. Avoids doubling the request count in the common
		// case where major airports are close (e.g. LA with LAX + BUR + LGB).
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: { iata: 'LAX', name: 'LAX', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 30
			},
			{
				airport: { iata: 'BUR', name: 'BUR', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 40
			},
			{
				airport: { iata: 'LGB', name: 'LGB', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 45
			},
			{
				airport: { iata: 'ONT', name: 'ONT', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 60
			},
			{
				airport: { iata: 'SNA', name: 'SNA', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 70
			},
			// Chunk 2 — should NOT be probed.
			{
				airport: { iata: 'PHX', name: 'PHX', latitude: 0, longitude: 0, city: '', country: '' },
				distanceKm: 600
			}
		]);

		const queried: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const dest = parsed.searchParams.get('destination')!;
			const date = parsed.searchParams.get('departDate')!;
			queried.push(dest);
			// Two distinct destinations with flights in chunk 1.
			if (dest === 'LAX' || dest === 'BUR') {
				const flight = makeFlightResult({
					origin: 'DEN',
					destination: dest,
					price: dest === 'LAX' ? 200 : 180,
					arrivalTime: `${date}T18:00:00`
				});
				return Promise.resolve(makeFetchResponse([flight]));
			}
			return Promise.resolve(makeFetchResponse([]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-06-20',
			end_date: '2026-06-20'
		});

		await searchFlightsForComp(comp, ['DEN'], 1);

		// chunk-2 airport was never queried; we had enough after chunk 1.
		expect(queried).not.toContain('PHX');
	});

	it('Case H: max=3 searches every day and picks cheapest in-time', async () => {
		const queriedDates = new Set<string>();
		const prices: Record<string, number> = {
			'2026-05-29': 1500,
			'2026-05-28': 800,
			'2026-05-27': 1200
		};
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			const destination = parsed.searchParams.get('destination')!;
			queriedDates.add(departDate);
			const flight = makeFlightResult({
				origin: 'DEN',
				destination,
				price: prices[departDate] ?? 9999,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});
		const comp = makeEnrichedCompetition({
			latitude_degrees: 45.6,
			longitude_degrees: 12.2,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['DEN'], 3);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.daysBefore).toBe(2);
		expect(result.primary!.flight.price).toBe(800);
		expect(queriedDates.size).toBe(3);
	});

	// ---- Multi-origin cases ----------------------------------------------------

	it('multi-origin: prefers primary home airport even when secondary is cheaper', async () => {
		// Primary home (JFK) at $410 wins over cheaper secondary (EWR) at $280.
		// Same destination → cheaper secondary surfaces in cheaperFromAlt (NOT
		// cheaperAlt, which now means "different destination").
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		const queriedOrigins: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			queriedOrigins.push(origin);
			// EWR cheaper than JFK for the same route.
			const price = origin === 'EWR' ? 280 : 410;
			const flight = makeFlightResult({
				origin,
				destination,
				price,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK', 'EWR'], 1);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.flight.origin).toBe('JFK');
		expect(result.primary!.flight.price).toBe(410);
		// Same destination, cheaper from secondary → cheaperFromAlt slot
		expect(result.cheaperFromAlt).not.toBeNull();
		expect(result.cheaperFromAlt!.flight.origin).toBe('EWR');
		expect(result.cheaperFromAlt!.flight.destination).toBe('LAX');
		expect(result.cheaperFromAlt!.flight.price).toBe(280);
		// No different-destination alt available
		expect(result.cheaperAlt).toBeNull();
		// Both origins were queried.
		expect(queriedOrigins).toContain('JFK');
		expect(queriedOrigins).toContain('EWR');
	});

	it('multi-origin: primary home wins even when only its result is late and a secondary is in-time', async () => {
		// JFK (primary home) only has a late flight; EWR (secondary) has an in-time
		// one. JFK still wins the primary slot — users picked JFK as their home for
		// reasons beyond arrival time, and the allowPartial toggle on the list view
		// is the right place to hide late comps. Secondary only takes the slot when
		// primary returned nothing at all.
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			// JFK arrives the day OF the comp (late). EWR arrives the day before (in-time).
			const arrivalTime = origin === 'JFK' ? `2026-05-30T18:00:00` : `${departDate}T18:00:00`;
			const flight = makeFlightResult({
				origin,
				destination,
				price: origin === 'JFK' ? 200 : 350,
				arrivalTime
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK', 'EWR'], 1);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.flight.origin).toBe('JFK');
		expect(result.primary!.flight.price).toBe(200);
	});

	it('multi-origin: secondary takes the primary slot only when primary returned nothing at all', async () => {
		// JFK returns NO_INVENTORY (empty) for everything; EWR has an in-time flight.
		// Only here does the secondary win.
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			if (origin === 'JFK') return Promise.resolve(makeFetchResponse([])); // empty
			const flight = makeFlightResult({
				origin,
				destination,
				price: 350,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK', 'EWR'], 1);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.flight.origin).toBe('EWR');
	});

	it('multi-origin: cheaperAlt surfaces a cheaper flight from a different origin', async () => {
		// Setup with JFK as primary home, EWR as secondary:
		//   JFK→LAX $600 (primary home wins the primary slot regardless of price)
		//   JFK→BUR $400 (within-chunk alt — different dest, cheaper)
		//   EWR→LAX $550 (secondary — different origin, cheaper)
		// Chosen primary = JFK→LAX $600. cheaperAlt = JFK→BUR $400 (cheapest valid alt).
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			},
			{
				airport: {
					iata: 'BUR',
					name: 'BUR',
					latitude: 34.2,
					longitude: -118.4,
					city: 'Burbank',
					country: 'US'
				},
				distanceKm: 60
			}
		]);

		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			const priceMap: Record<string, number> = {
				'JFK:LAX': 600,
				'JFK:BUR': 400,
				'EWR:LAX': 550
			};
			const price = priceMap[`${origin}:${destination}`];
			if (price === undefined) return Promise.resolve(makeFetchResponse([]));
			const flight = makeFlightResult({
				origin,
				destination,
				price,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK', 'EWR'], 1);

		expect(result.primary!.flight.origin).toBe('JFK');
		expect(result.primary!.flight.destination).toBe('LAX');
		expect(result.primary!.flight.price).toBe(600);
		// cheaperAlt: different DEST, cheaper → JFK→BUR $400
		expect(result.cheaperAlt).not.toBeNull();
		expect(result.cheaperAlt!.flight.origin).toBe('JFK');
		expect(result.cheaperAlt!.flight.destination).toBe('BUR');
		expect(result.cheaperAlt!.flight.price).toBe(400);
		// cheaperFromAlt: same DEST as primary, different ORIGIN → EWR→LAX $550
		expect(result.cheaperFromAlt).not.toBeNull();
		expect(result.cheaperFromAlt!.flight.origin).toBe('EWR');
		expect(result.cheaperFromAlt!.flight.destination).toBe('LAX');
		expect(result.cheaperFromAlt!.flight.price).toBe(550);
	});

	it('multi-origin: one origin empty falls back to origin with inventory', async () => {
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			if (origin === 'JFK') return Promise.resolve(makeFetchResponse([])); // empty
			const flight = makeFlightResult({
				origin,
				destination,
				price: 280,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK', 'EWR'], 1);

		expect(result.primary).not.toBeNull();
		expect(result.primary!.flight.origin).toBe('EWR');
	});

	it('multi-origin: all origins empty → null primary', async () => {
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		global.fetch = vi.fn().mockImplementation(() => {
			return Promise.resolve(makeFetchResponse([]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK', 'EWR'], 1);
		expect(result.primary).toBeNull();
	});

	it('cheaperFromAlt: surfaces secondary origin to same destination as primary', async () => {
		// Single destination, EWR cheaper than JFK → cheaperFromAlt populated,
		// cheaperAlt null (no different-destination option exists).
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			const flight = makeFlightResult({
				origin,
				destination,
				price: origin === 'EWR' ? 400 : 600,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK', 'EWR'], 1);

		expect(result.primary!.flight.origin).toBe('JFK');
		expect(result.primary!.flight.price).toBe(600);
		expect(result.cheaperFromAlt).not.toBeNull();
		expect(result.cheaperFromAlt!.flight.origin).toBe('EWR');
		expect(result.cheaperFromAlt!.flight.destination).toBe('LAX');
		expect(result.cheaperFromAlt!.flight.price).toBe(400);
		expect(result.cheaperAlt).toBeNull();
	});

	it('cheaperFromAlt: null when no secondary undercuts primary', async () => {
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			// JFK $400 (cheap primary), EWR $500 (more expensive secondary)
			const flight = makeFlightResult({
				origin,
				destination,
				price: origin === 'EWR' ? 500 : 400,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK', 'EWR'], 1);

		expect(result.primary!.flight.origin).toBe('JFK');
		expect(result.cheaperFromAlt).toBeNull();
	});

	it('cheaperFromAlt: null with single home airport (no secondary exists)', async () => {
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			const flight = makeFlightResult({
				origin,
				destination,
				price: 400,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		const result = await searchFlightsForComp(comp, ['JFK'], 1);

		expect(result.primary).not.toBeNull();
		expect(result.cheaperFromAlt).toBeNull();
	});

	it('multi-origin: noInventory sets are isolated per-origin', async () => {
		// JFK→LAX returns empty, so LAX gets added to JFK's noInventory.
		// EWR→LAX has a flight, and should not be skipped despite JFK's cache entry.
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 34,
					longitude: -118,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		const queryLog: Array<{ origin: string; destination: string }> = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const origin = parsed.searchParams.get('origin')!;
			const destination = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			queryLog.push({ origin, destination });
			if (origin === 'JFK') return Promise.resolve(makeFetchResponse([]));
			const flight = makeFlightResult({
				origin,
				destination,
				price: 280,
				arrivalTime: `${departDate}T18:00:00`
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			latitude_degrees: 34,
			longitude_degrees: -118,
			start_date: '2026-05-30',
			end_date: '2026-05-31'
		});

		// mode B max=2 so the day loop runs twice — tests that per-origin noInventory
		// is scoped correctly: JFK skips LAX on day-2 (confirmed empty), EWR still probes it.
		await searchFlightsForComp(comp, ['JFK', 'EWR'], 2);

		const day2JfkQueries = queryLog.filter((q) => q.origin === 'JFK' && q.destination === 'LAX');
		const day2EwrQueries = queryLog.filter((q) => q.origin === 'EWR' && q.destination === 'LAX');
		// JFK probed LAX only on day-1 (day-2 skipped via its own noInventory set).
		expect(day2JfkQueries.length).toBe(1);
		// EWR probed LAX on both days — its noInventory set is independent.
		expect(day2EwrQueries.length).toBe(2);
	});
});

function shiftDateForTest(dateStr: string, days: number): string {
	const d = new Date(dateStr + 'T00:00:00');
	d.setDate(d.getDate() + days);
	return d.toISOString().split('T')[0];
}

interface FlightFixture {
	price: number;
	arrivalTime: string;
}

describe('fetchFlightsForCompetitions', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		// Restore the default mock for findNearestAirports
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 33.94,
					longitude: -118.41,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			},
			{
				airport: {
					iata: 'SFO',
					name: 'SFO',
					latitude: 37.62,
					longitude: -122.38,
					city: 'SF',
					country: 'US'
				},
				distanceKm: 200
			}
		]);
	});

	it('filters out driveable competitions', async () => {
		const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
		global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([flight]));

		const comp1 = makeEnrichedCompetition({
			id: 'NearComp2025',
			latitude_degrees: 39.7,
			longitude_degrees: -104.9
		});
		const comp2 = makeEnrichedCompetition({
			id: 'FarComp2025',
			latitude_degrees: 34.0,
			longitude_degrees: -118.0
		});

		const distances = new Map<string, number>();
		distances.set('NearComp2025', 50); // driveable (within radius)
		distances.set('FarComp2025', 1500); // not driveable

		const onUpdate = vi.fn();
		const result = await fetchFlightsForCompetitions(
			[comp1, comp2],
			['DEN'],
			distances,
			500, // radius in km
			onUpdate
		);

		// Only the far competition should have flight data
		expect(result.has('FarComp2025')).toBe(true);
		expect(result.has('NearComp2025')).toBe(false);
	});

	it('calls onUpdate once per competition', async () => {
		const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
		global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([flight]));

		// Create 5 competitions, all non-driveable
		const comps = Array.from({ length: 5 }, (_, i) =>
			makeEnrichedCompetition({
				id: `Comp${i}`,
				latitude_degrees: 34.0 + i,
				longitude_degrees: -118.0
			})
		);

		const distances = new Map<string, number>();
		// All beyond driving radius
		for (const c of comps) {
			distances.set(c.id, 2000);
		}

		const onUpdate = vi.fn();
		await fetchFlightsForCompetitions(comps, ['DEN'], distances, 500, onUpdate);

		// Streaming: onUpdate fires once per resolved comp
		expect(onUpdate).toHaveBeenCalledTimes(5);
		// Each call receives a Map
		for (const call of onUpdate.mock.calls) {
			expect(call[0]).toBeInstanceOf(Map);
		}
	});

	it('defers closed comps: non-closed resolve before closed', async () => {
		const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
		global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([flight]));

		const openComp = makeEnrichedCompetition({
			id: 'OpenComp',
			latitude_degrees: 34,
			longitude_degrees: -118,
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 20,
				registrationStatus: 'open',
				scheduleStartTime: null,
				scheduleEndTime: null,
				venueTimezone: null
			}
		});
		const closedComp = makeEnrichedCompetition({
			id: 'ClosedComp',
			latitude_degrees: 35,
			longitude_degrees: -118,
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 100,
				registrationStatus: 'closed',
				scheduleStartTime: null,
				scheduleEndTime: null,
				venueTimezone: null
			}
		});

		const distances = new Map<string, number>();
		distances.set('OpenComp', 2000);
		distances.set('ClosedComp', 2000);

		const resolveOrder: string[] = [];
		const onUpdate = vi.fn((updated: Map<string, unknown>) => {
			// Record which comp IDs appear for the first time in each onUpdate call.
			for (const id of updated.keys()) {
				if (!resolveOrder.includes(id)) resolveOrder.push(id);
			}
		});

		await fetchFlightsForCompetitions(
			[openComp, closedComp],
			['DEN'],
			distances,
			500,
			onUpdate,
			1,
			undefined,
			false // skipClosed=false — closed still fetched, just deferred
		);

		expect(resolveOrder).toEqual(['OpenComp', 'ClosedComp']);
	});

	it('skipClosed=true: closed comps are skipped entirely', async () => {
		const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
		global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([flight]));

		const openComp = makeEnrichedCompetition({
			id: 'OpenComp',
			latitude_degrees: 34,
			longitude_degrees: -118,
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 20,
				registrationStatus: 'open',
				scheduleStartTime: null,
				scheduleEndTime: null,
				venueTimezone: null
			}
		});
		const closedComp = makeEnrichedCompetition({
			id: 'ClosedComp',
			latitude_degrees: 35,
			longitude_degrees: -118,
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 100,
				registrationStatus: 'closed',
				scheduleStartTime: null,
				scheduleEndTime: null,
				venueTimezone: null
			}
		});

		const distances = new Map<string, number>();
		distances.set('OpenComp', 2000);
		distances.set('ClosedComp', 2000);

		const onUpdate = vi.fn();
		const result = await fetchFlightsForCompetitions(
			[openComp, closedComp],
			['DEN'],
			distances,
			500,
			onUpdate,
			1,
			undefined,
			true // skipClosed=true
		);

		expect(result.has('OpenComp')).toBe(true);
		expect(result.has('ClosedComp')).toBe(false);
	});

	it('status-unknown comps (wcif=null) are NOT treated as closed', async () => {
		const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
		global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([flight]));

		const unknownComp = makeEnrichedCompetition({
			id: 'UnknownComp',
			latitude_degrees: 34,
			longitude_degrees: -118,
			wcif: null
		});

		const distances = new Map<string, number>();
		distances.set('UnknownComp', 2000);

		const result = await fetchFlightsForCompetitions(
			[unknownComp],
			['DEN'],
			distances,
			500,
			vi.fn(),
			1,
			undefined,
			true // skipClosed=true shouldn't affect unknowns
		);

		expect(result.has('UnknownComp')).toBe(true);
	});

	it('caps concurrent competitions in flight at 5', async () => {
		let inFlight = 0;
		let maxInFlight = 0;
		const resolvers: Array<() => void> = [];

		global.fetch = vi.fn().mockImplementation(() => {
			inFlight++;
			if (inFlight > maxInFlight) maxInFlight = inFlight;
			return new Promise<Response>((resolve) => {
				resolvers.push(() => {
					inFlight--;
					const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
					resolve(makeFetchResponse([flight]));
				});
			});
		});

		// Use 1 airport per comp so each comp issues 1 fetch at a time and
		// concurrency directly reflects active competitions.
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 33.94,
					longitude: -118.41,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		const comps = Array.from({ length: 12 }, (_, i) =>
			makeEnrichedCompetition({
				id: `Comp${i}`,
				latitude_degrees: 34 + i * 0.1,
				longitude_degrees: -118
			})
		);
		const distances = new Map(comps.map((c) => [c.id, 2000]));

		const onUpdate = vi.fn();
		const searchPromise = fetchFlightsForCompetitions(comps, ['DEN'], distances, 500, onUpdate);

		// Drain batches until all 12 competitions complete.
		while (resolvers.length > 0 || onUpdate.mock.calls.length < 12) {
			await new Promise((r) => setTimeout(r, 0));
			const batch = resolvers.splice(0, resolvers.length);
			for (const done of batch) done();
		}

		const result = await searchPromise;
		expect(result.size).toBe(12);
		expect(maxInFlight).toBe(5);
	});

	it('AbortSignal cancels queued competitions and suppresses stale updates', async () => {
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 33.94,
					longitude: -118.41,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);

		const controller = new AbortController();
		const pending: Array<{ reject: (err: unknown) => void }> = [];
		const routeLookups = () =>
			vi.mocked(global.fetch).mock.calls.filter(([url]) => url !== '/api/flights/cached');

		global.fetch = vi.fn().mockImplementation((url: string, init?: RequestInit) => {
			if (url === '/api/flights/cached') return Promise.resolve({ ok: false } as Response);
			return new Promise<Response>((_resolve, reject) => {
				const entry = { reject };
				pending.push(entry);
				init?.signal?.addEventListener(
					'abort',
					() => reject(new DOMException('Aborted', 'AbortError')),
					{ once: true }
				);
			});
		});

		const priorityComps = Array.from({ length: 10 }, (_, i) =>
			makeEnrichedCompetition({
				id: `Comp${i}`,
				latitude_degrees: 34 + i * 0.1,
				longitude_degrees: -118
			})
		);
		const deferredComp = makeEnrichedCompetition({
			id: 'DeferredClosed',
			latitude_degrees: 36,
			longitude_degrees: -118,
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 100,
				registrationStatus: 'closed',
				scheduleStartTime: null,
				scheduleEndTime: null,
				venueTimezone: null
			}
		});
		const comps = [...priorityComps, deferredComp];
		const distances = new Map(comps.map((c) => [c.id, 2000]));

		const onUpdate = vi.fn();
		const routeEvents: string[] = [];
		const searchPromise = fetchFlightsForCompetitions(
			comps,
			['DEN'],
			distances,
			500,
			onUpdate,
			1,
			undefined,
			false,
			(e) => routeEvents.push(e.kind),
			controller.signal
		);

		// Wait for the initial pool of 5 workers to issue their fetches.
		await new Promise((r) => setTimeout(r, 0));
		expect(routeLookups()).toHaveLength(5);

		controller.abort();
		const result = await searchPromise;

		// Remaining 5 priority comps and the deferred comp were never started.
		expect(routeLookups()).toHaveLength(5);
		expect(onUpdate).not.toHaveBeenCalled();
		expect(result.size).toBe(0);
		// Abort did not emit bogus 'error' route events.
		expect(routeEvents).not.toContain('error');
	});

	describe('with flights already cached on the server', () => {
		const makeComps = (n: number) =>
			Array.from({ length: n }, (_, i) => makeEnrichedCompetition({ id: `Comp${i}` }));
		const batchUrl = '/api/flights/cached';
		const routeLookups = () =>
			vi
				.mocked(global.fetch)
				.mock.calls.map(([url]) => String(url))
				.filter((url) => url !== batchUrl);

		/** Serves flights for every route, from the batch when `isCached` says so. */
		function serve(isCached: (destination: string) => boolean, batchStatus = 200) {
			const fares: Record<string, number> = { LAX: 200, SFO: 150 };
			const answer = (origin: string, destination: string) => ({
				flights: [makeFlightResult({ origin, destination, price: fares[destination] })],
				fetchedAt: '2025-08-14T00:00:00Z',
				fallbackUrl: `https://google.test/${origin}-${destination}`,
				pricingMode: 'round-trip-total'
			});
			global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
				if (url !== batchUrl) {
					const p = new URL(String(url), 'http://localhost').searchParams;
					return new Response(JSON.stringify(answer(p.get('origin')!, p.get('destination')!)));
				}
				const { origins, firstDay, lastDay, trips } = JSON.parse(init!.body as string);
				const answers = [];
				for (const trip of trips)
					for (const origin of origins)
						for (const airport of trip.airports.filter(isCached))
							for (let day = firstDay; day <= lastDay; day++)
								answers.push({
									route: `${origin}:${airport}:${shiftDate(trip.startDate, -day)}:${trip.returnDate}`,
									status: 200,
									body: answer(origin, airport),
									expiresInMs: 60_000
								});
				return new Response(JSON.stringify({ answers }), { status: batchStatus });
			});
		}

		function search(comps: ReturnType<typeof makeComps>, days = 3) {
			const onUpdate = vi.fn();
			const onDayProgress = vi.fn();
			const onRouteEvent = vi.fn();
			const distances = new Map(comps.map((c) => [c.id, 2000]));
			const done = fetchFlightsForCompetitions(
				comps,
				['DEN'],
				distances,
				500,
				onUpdate,
				days,
				onDayProgress,
				false,
				onRouteEvent
			);
			return { done, onUpdate, onDayProgress, onRouteEvent };
		}

		it('finds the same flights without a single route lookup', async () => {
			const comps = makeComps(30);
			serve(() => false);
			const expected = await search(comps).done;
			expect(routeLookups().length).toBeGreaterThan(0);

			serve(() => true);
			const { done, onRouteEvent, onDayProgress } = search(comps);
			expect(await done).toEqual(expected);
			expect(routeLookups()).toEqual([]);
			// The live feed and day counters only follow lookups that take time.
			expect(onRouteEvent).not.toHaveBeenCalled();
			expect(onDayProgress).not.toHaveBeenCalled();
		});

		it('shows them a few competitions at a time, with a pause in between', async () => {
			serve(() => true);
			const { done, onUpdate } = search(makeComps(60));
			const sizes: number[] = [];
			let paused = true;
			onUpdate.mockImplementation((flights: Map<string, unknown>) => {
				expect(paused).toBe(true);
				paused = false;
				setTimeout(() => (paused = true));
				sizes.push(flights.size - (sizes.length ? sizes.reduce((a, b) => a + b) : 0));
			});
			const result = await done;
			expect(result.size).toBe(60);
			expect(sizes.reduce((a, b) => a + b)).toBe(60);
			expect(sizes.length).toBeLessThan(10);
			expect(Math.max(...sizes)).toBeLessThan(30);
		});

		it('asks for competitions in screen order when the search is given one', async () => {
			serve(() => true);
			const comps = makeComps(3);
			comps.forEach((c, i) => (c.start_date = `2025-08-1${i}`));
			const rank = new Map(comps.map((c, i) => [c.id, -i]));
			const options = { getRank: () => rank } as Parameters<typeof fetchFlightsForCompetitions>[10];
			const distances = new Map(comps.map((c) => [c.id, 2000]));
			await fetchFlightsForCompetitions(
				comps,
				['DEN'],
				distances,
				500,
				vi.fn(),
				3,
				undefined,
				false,
				undefined,
				undefined,
				options
			);
			const [, init] = vi.mocked(global.fetch).mock.calls[0];
			const { trips } = JSON.parse(init!.body as string);
			// The competition being searched always comes first, then the order on screen.
			const dates = trips.map((t: { startDate: string }) => t.startDate);
			expect(dates.slice(1)).toEqual([...dates.slice(1)].sort().reverse());
		});

		it('does not pause in a hidden tab, where timers are slowed down', async () => {
			vi.stubGlobal('document', { hidden: true });
			try {
				serve(() => true);
				const { done, onUpdate } = search(makeComps(40));
				expect((await done).size).toBe(40);
				expect(onUpdate).toHaveBeenCalledTimes(1);
			} finally {
				vi.unstubAllGlobals();
			}
		});

		it('looks up only the routes that are not cached', async () => {
			serve((airport) => airport === 'LAX');
			const { done, onUpdate } = search(makeComps(1), 2);
			const flight = (await done).get('Comp0');
			expect(flight?.primary?.flight.destination).toBe('LAX');
			expect(flight?.cheaperAlt?.flight.destination).toBe('SFO');
			expect(routeLookups()).toHaveLength(2);
			expect(routeLookups().every((url) => url.includes('destination=SFO'))).toBe(true);
			expect(onUpdate).toHaveBeenCalledTimes(1);
		});

		it('looks up every route that an answer cut short left out', async () => {
			const comps = makeComps(3).map((c, i) => ({ ...c, start_date: `2025-08-1${5 + i}` }));
			serve(() => false);
			const expected = await search(comps).done;
			const allRoutes = routeLookups();

			serve(() => true);
			const complete = global.fetch;
			let kept: string[] = [];
			global.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
				const res = await complete(url, init);
				if (url !== batchUrl) return res;
				const { answers } = await res.json();
				const part = answers.slice(0, Math.floor(answers.length / 3));
				kept = part.map((a: { route: string }) => a.route);
				return new Response(JSON.stringify({ answers: part }));
			});
			expect(await search(comps).done).toEqual(expected);
			const wasLeftOut = (url: string) => {
				const p = new URL(url, 'http://localhost').searchParams;
				const route = ['origin', 'destination', 'departDate', 'returnDate'].map((k) => p.get(k));
				return !kept.includes(route.join(':'));
			};
			const leftOut = allRoutes.filter(wasLeftOut);
			expect(leftOut.length).toBeGreaterThan(0);
			expect(leftOut.length).toBeLessThan(allRoutes.length);
			expect(routeLookups().sort()).toEqual(leftOut.sort());
		});

		it('falls back to looking up every route when the batch fails', async () => {
			const comps = makeComps(3);
			serve(() => false);
			const expected = await search(comps).done;
			const lookups = routeLookups().length;

			serve(() => true, 500);
			expect(await search(comps).done).toEqual(expected);
			expect(routeLookups()).toHaveLength(lookups);
		});

		it('reports a cached failure like a failed lookup', async () => {
			global.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
				const [trip] = JSON.parse(init!.body as string).trips;
				const answers = ['LAX', 'SFO'].map((airport) => ({
					route: `DEN:${airport}:${shiftDate(trip.startDate, -1)}:${trip.returnDate}`,
					status: 503,
					body: { error: 'x', fallbackUrl: `https://google.test/${airport}` },
					expiresInMs: 60_000
				}));
				return new Response(JSON.stringify({ answers }));
			});
			const flight = (await search(makeComps(1), 1).done).get('Comp0');
			expect(flight?.primary).toBeNull();
			expect(flight?.fallbackUrl).toBe('https://google.test/LAX');
			expect(flight?.failedAirports?.map((f) => f.destination)).toEqual(['LAX', 'SFO']);
			expect(routeLookups()).toEqual([]);
		});

		it('refreshing one competition skips the cache and wins over an earlier batch', async () => {
			const [comp] = makeComps(1);
			const cachedFlights = { ready: vi.fn(), get: vi.fn() };
			serve(() => true);
			await searchFlightsForComp(comp, ['DEN'], 1, true, undefined, undefined, undefined, {
				cachedFlights
			});
			expect(cachedFlights.get).not.toHaveBeenCalled();
			expect(routeLookups().length).toBeGreaterThan(0);
			expect(routeLookups().every((url) => url.includes('nocache=1'))).toBe(true);
		});
	});

	describe('while WCIF details are still loading', () => {
		const details = (
			registrationStatus: 'open' | 'closed' | 'on-the-spot',
			scheduleEndTime: string | null = null,
			staleFrom?: string
		) => ({
			onTheSpotRegistration: false,
			competitorLimit: 100,
			competitorCount: 20,
			registrationStatus,
			scheduleStartTime: null,
			scheduleEndTime,
			venueTimezone: null,
			staleFrom
		});
		const comp = (id: string, wcif: ReturnType<typeof details> | null) =>
			makeEnrichedCompetition({ id, latitude_degrees: 34, longitude_degrees: -118, wcif });

		function run(
			comps: ReturnType<typeof comp>[],
			pending: () => boolean,
			{
				skipClosed = false,
				signal,
				getRank
			}: {
				skipClosed?: boolean;
				signal?: AbortSignal;
				getRank?: () => ReadonlyMap<string, number>;
			} = {}
		) {
			const started: Array<{ id: string; hadDetails: boolean }> = [];
			const promise = fetchFlightsForCompetitions(
				comps,
				['DEN'],
				new Map(comps.map((c) => [c.id, 2000])),
				500,
				vi.fn(),
				1,
				undefined,
				skipClosed,
				({ kind, compId, destination, daysBefore }) => {
					// Every search starts with the nearest airport, the day before.
					if (kind !== 'start' || destination !== 'LAX' || daysBefore !== 1) return;
					const hadDetails = comps.find((c) => c.id === compId)?.wcif !== null;
					started.push({ id: compId, hadDetails });
				},
				signal,
				{ detailsPending: pending, getRank }
			);
			return { started, promise };
		}

		beforeEach(() => {
			vi.useFakeTimers();
			const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
			global.fetch = vi.fn().mockImplementation(async () => makeFetchResponse([flight]));
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('searches comps with details right away and holds the rest until theirs arrive', async () => {
			let pending = true;
			const late = comp('Late', null);
			const { started, promise } = run([late, comp('Ready', details('open'))], () => pending);

			await vi.advanceTimersByTimeAsync(30_000);
			expect(started).toEqual([{ id: 'Ready', hadDetails: true }]);

			late.wcif = details('open');
			await vi.advanceTimersByTimeAsync(1000);
			expect(started[1]).toEqual({ id: 'Late', hadDetails: true });

			pending = false;
			expect((await promise).size).toBe(2);
		});

		it('never searches a comp that turns out closed when skipClosed is on', async () => {
			const late = comp('LateClosed', null);
			const { started, promise } = run([late, comp('Ready', details('open'))], () => true, {
				skipClosed: true
			});
			await vi.advanceTimersByTimeAsync(2000);
			late.wcif = details('closed');
			await vi.advanceTimersByTimeAsync(1000);
			await promise;
			expect(started.map((s) => s.id)).toEqual(['Ready']);
		});

		it('searches a comp that turns out closed last when skipClosed is off', async () => {
			const lateClosed = comp('LateClosed', null);
			const lateOpen = comp('LateOpen', null);
			const { started, promise } = run([lateClosed, lateOpen], () => true);
			await vi.advanceTimersByTimeAsync(2000);
			lateClosed.wcif = details('closed');
			await vi.advanceTimersByTimeAsync(2000);
			expect(started).toEqual([]);
			lateOpen.wcif = details('open');
			await vi.advanceTimersByTimeAsync(1000);
			await promise;
			expect(started.map((s) => s.id)).toEqual(['LateOpen', 'LateClosed']);
		});

		it('still searches comps whose details never arrive once loading ends', async () => {
			let pending = true;
			const { started, promise } = run([comp('NoDetails', null)], () => pending);
			await vi.advanceTimersByTimeAsync(5000);
			expect(started).toEqual([]);
			pending = false;
			await vi.advanceTimersByTimeAsync(1000);
			await promise;
			expect(started).toEqual([{ id: 'NoDetails', hadDetails: false }]);
		});

		it('holds a comp that old details call closed until they are checked again', async () => {
			let pending = true;
			const old = () => details('closed', null, '2025-08-01T00:00:00.000Z');
			const [reopened, stillClosed] = [comp('Reopened', old()), comp('StillClosed', old())];
			const { started, promise } = run([reopened, stillClosed], () => pending, {
				skipClosed: true
			});
			await vi.advanceTimersByTimeAsync(5000);
			expect(started).toEqual([]);

			reopened.wcif = details('open');
			await vi.advanceTimersByTimeAsync(1000);
			pending = false;
			await vi.advanceTimersByTimeAsync(1000);
			expect([...(await promise).keys()]).toEqual(['Reopened']);
		});

		it('abort ends the wait immediately', async () => {
			const controller = new AbortController();
			const { started, promise } = run([comp('Late', null)], () => true, {
				signal: controller.signal
			});
			await vi.advanceTimersByTimeAsync(1200);
			controller.abort();
			await vi.advanceTimersByTimeAsync(0);
			expect((await promise).size).toBe(0);
			expect(started).toEqual([]);
		});

		describe('when lookups get no answer', () => {
			const open = (id: string) => comp(id, details('open'));
			const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
			const offline = () => Promise.reject(new TypeError('Failed to fetch'));

			beforeEach(() => vi.stubGlobal('window', new EventTarget()));

			afterEach(async () => {
				// The outage is shared by all requests: let it end before the next test.
				global.fetch = vi.fn(async () => makeFetchResponse([flight])) as typeof fetch;
				const { promise } = run([open('Online')], () => false);
				await vi.runAllTimersAsync();
				await promise;
				vi.unstubAllGlobals();
			});

			it('searches the comp again a minute later, in screen order', async () => {
				let online = false;
				global.fetch = vi.fn(() =>
					online ? Promise.resolve(makeFetchResponse([flight])) : offline()
				) as typeof fetch;
				const { started, promise } = run([open('B'), open('A')], () => false, {
					getRank: () =>
						new Map([
							['A', 0],
							['B', 1]
						])
				});
				await vi.advanceTimersByTimeAsync(20_000);
				online = true;
				await vi.advanceTimersByTimeAsync(30_000);
				expect(started).toHaveLength(2);

				await vi.runAllTimersAsync();
				const result = await promise;
				expect(started.slice(-2).map((s) => s.id)).toEqual(['A', 'B']);
				expect(result.get('A')?.primary?.flight.price).toBe(199);
				expect(result.get('B')?.primary?.flight.price).toBe(199);
			});

			it('gives up after the second try', async () => {
				global.fetch = vi.fn(offline) as typeof fetch;
				const { started, promise } = run([open('A')], () => false);
				await vi.runAllTimersAsync();
				expect((await promise).get('A')?.failedAirports).toHaveLength(2);
				expect(started).toHaveLength(2);
			});

			it('keeps the fares of the first try when the second gets none', async () => {
				let answered = false;
				global.fetch = vi.fn(async (url) => {
					if (url === '/api/flights/cached') return new Response(null, { status: 500 });
					if (answered) return offline();
					answered = true;
					return Promise.resolve(makeFetchResponse([flight]));
				}) as typeof fetch;
				const { started, promise } = run([open('A')], () => false);
				await vi.runAllTimersAsync();
				expect((await promise).get('A')?.primary?.flight.price).toBe(199);
				expect(started).toHaveLength(2);
			});

			it('does not repeat a comp whose lookups were answered with an error', async () => {
				global.fetch = vi.fn().mockResolvedValue({
					ok: false,
					status: 503,
					json: async () => ({ fallbackUrl: null })
				});
				const { started, promise } = run([open('A')], () => false);
				await vi.runAllTimersAsync();
				await promise;
				expect(started).toHaveLength(1);
			});
		});

		describe('screen order', () => {
			const rankOf = (ids: string[]) => new Map(ids.map((id, i) => [id, i]));
			const open = (id: string) => comp(id, details('open'));

			it('searches from the top card down, then comps hidden by a filter', async () => {
				const { started, promise } = run(
					[open('Hidden1'), open('C'), open('Hidden2'), open('A'), open('B')],
					() => false,
					{ getRank: () => rankOf(['A', 'B', 'C']) }
				);
				await vi.runAllTimersAsync();
				expect((await promise).size).toBe(5);
				expect(started.map((s) => s.id)).toEqual(['A', 'B', 'C', 'Hidden1', 'Hidden2']);
			});

			it('follows a new order mid-search without repeating or dropping comps', async () => {
				const ids = Array.from({ length: 10 }, (_, i) => `Comp${i}`);
				let rank = rankOf(ids);
				const { started, promise } = run(ids.map(open), () => false, { getRank: () => rank });
				rank = rankOf([...ids].reverse()); // the first 5 are already picked
				await vi.runAllTimersAsync();
				expect((await promise).size).toBe(10);
				expect(started.map((s) => s.id)).toEqual([...ids.slice(0, 5), ...ids.slice(5).reverse()]);
			});

			it('holds the top card until its details arrive, without blocking the cards below', async () => {
				const top = comp('Top', null);
				const { started, promise } = run([open('Below'), top], () => true, {
					getRank: () => rankOf(['Top', 'Below'])
				});
				await vi.advanceTimersByTimeAsync(5000);
				expect(started.map((s) => s.id)).toEqual(['Below']);

				top.wcif = details('open');
				await vi.advanceTimersByTimeAsync(1000);
				await promise;
				expect(started[1]).toEqual({ id: 'Top', hadDetails: true });
			});

			it('gives a hidden comp that turns out to be on-the-spot its place in the list', async () => {
				// WCA's list calls it closed, so it has no card until its details arrive.
				const spot = comp('Spot', null);
				const ids = Array.from({ length: 10 }, (_, i) => `Comp${i}`);
				const withSpot = [...ids.slice(0, 6), 'Spot', ...ids.slice(6)];
				const { started, promise } = run([...ids.map(open), spot], () => true, {
					skipClosed: true,
					getRank: () => rankOf(spot.wcif ? withSpot : ids)
				});
				spot.wcif = details('on-the-spot'); // the first 5 are already picked
				await vi.runAllTimersAsync();
				await promise;
				expect(started.map((s) => s.id)).toEqual(withSpot);
			});

			it('uses screen order for comps whose details never arrive', async () => {
				const { started, promise } = run([comp('B', null), comp('A', null)], () => false, {
					getRank: () => rankOf(['A', 'B'])
				});
				await vi.runAllTimersAsync();
				await promise;
				expect(started.map((s) => s.id)).toEqual(['A', 'B']);
			});

			it('still searches closed comps last, even when shown at the top', async () => {
				const { started, promise } = run(
					[open('Open'), comp('Closed', details('closed'))],
					() => false,
					{ getRank: () => rankOf(['Closed', 'Open']) }
				);
				await vi.runAllTimersAsync();
				await promise;
				expect(started.map((s) => s.id)).toEqual(['Open', 'Closed']);
			});
		});
	});

	describe('first prices', () => {
		type Search = { origin: string; destination: string; departDate: string; returnDate?: string };
		const wcif = (registrationStatus: 'open' | 'closed' | 'on-the-spot') => ({
			onTheSpotRegistration: registrationStatus === 'on-the-spot',
			competitorLimit: 100,
			competitorCount: 20,
			registrationStatus,
			scheduleStartTime: null,
			scheduleEndTime: null,
			venueTimezone: null
		});
		const comp = (id: string, overrides: Parameters<typeof makeEnrichedCompetition>[0] = {}) =>
			makeEnrichedCompetition({ id, wcif: wcif('open'), ...overrides });
		const fare = (
			origin: string,
			destination: string,
			price: number,
			arrival = '2025-08-14T12:00:00'
		) => makeFlightResult({ origin, destination, price, arrivalTime: arrival });
		const isCombined = (s: Search) => s.destination.includes(',');

		/** Runs a search where `answer` plays the server; lookups take a second each. */
		function run(
			comps: ReturnType<typeof comp>[],
			answer: (s: Search) => FlightResult[] | Promise<FlightResult[]> | 'failed',
			{
				homes = ['DEN'],
				lookupMs = 1000,
				withFirstPrices = true,
				pending = () => false,
				cachedRoutes = [],
				signal,
				maxStops,
				getRank = () => new Map(comps.map((c, i) => [c.id, i])),
				shouldChooseAgain,
				getCompOptions,
				onUpdate = vi.fn()
			}: {
				homes?: string[];
				lookupMs?: number;
				withFirstPrices?: boolean;
				pending?: () => boolean;
				/** Routes the server has cached, answered in one batch. */
				cachedRoutes?: string[];
				signal?: AbortSignal;
				maxStops?: number;
				getRank?: () => ReadonlyMap<string, number>;
				shouldChooseAgain?: FlightSearchOptions['shouldChooseAgain'];
				getCompOptions?: FlightSearchOptions['getCompOptions'];
				onUpdate?: (flights: Map<string, CompFlightData>) => void;
			} = {}
		) {
			const searches: Search[] = [];
			const first: Array<[string, string, number]> = [];
			global.fetch = vi.fn(async (url: string) => {
				if (url === '/api/flights/cached') {
					const answers = await Promise.all(
						cachedRoutes.map(async (route) => {
							const [origin, destination, departDate] = route.split(':');
							const flights = await answer({ origin, destination, departDate });
							return { route, status: 200, body: { flights }, expiresInMs: 60_000 };
						})
					);
					return new Response(JSON.stringify({ answers }));
				}
				const search = Object.fromEntries(new URL(url, 'http://x').searchParams) as Search;
				if (!search.destination) return new Response(null); // a connection check
				searches.push(search);
				await new Promise((resolve) => setTimeout(resolve, lookupMs));
				const flights = await answer(search);
				if (flights !== 'failed') return makeFetchResponse(flights);
				return { ok: false, status: 503, json: async () => ({}) } as Response;
			}) as unknown as typeof fetch;
			const promise = fetchFlightsForCompetitions(
				comps,
				homes,
				new Map(comps.map((c) => [c.id, 2000])),
				500,
				onUpdate,
				3,
				undefined,
				true,
				undefined,
				signal,
				{
					maxStops,
					detailsPending: pending,
					getRank,
					shouldChooseAgain,
					getCompOptions,
					onFirstPrice: withFirstPrices
						? (id, { flight }) =>
								first.push([id, `${flight.origin}-${flight.destination}`, flight.price])
						: undefined
				}
			);
			return { searches, first, promise };
		}

		beforeEach(() => {
			vi.useFakeTimers({ now: new Date('2025-07-20T12:00:00Z') });
			vi.stubGlobal('window', new EventTarget());
			const airports = 'LAX SFO SAN SJC OAK SMF BUR LGB ONT SNA PSP FAT'.split(' ');
			vi.mocked(findNearestAirports).mockReturnValue(
				airports.map((iata, i) => ({
					airport: { iata, name: iata, latitude: 34, longitude: -118, city: iata, country: 'US' },
					distanceKm: 50 + i
				}))
			);
		});

		afterEach(() => {
			vi.useRealTimers();
			vi.unstubAllGlobals();
		});

		it('asks once for all homes and the 5 nearest airports, then runs the same full search', async () => {
			const answer = (s: Search) =>
				isCombined(s) ? [fare('DEN', 'SFO', 250)] : [fare(s.origin, s.destination, 300)];
			const comps = [comp('A'), comp('B')];
			const plain = run(comps, answer, { homes: ['DEN', 'COS'], withFirstPrices: false });
			await vi.runAllTimersAsync();
			const { searches, first, promise } = run(comps, answer, { homes: ['DEN', 'COS'] });
			await vi.runAllTimersAsync();

			expect(searches[0]).toMatchObject({
				origin: 'DEN,COS',
				destination: 'LAX,SFO,SAN,SJC,OAK',
				departDate: '2025-08-12'
			});
			expect(searches.filter(isCombined)).toHaveLength(2);
			expect(first).toEqual([
				['A', 'DEN-SFO', 250],
				['B', 'DEN-SFO', 250]
			]);
			expect(plain.searches.some(isCombined)).toBe(false);
			expect(searches).toHaveLength(plain.searches.length + 2);
			expect(await promise).toEqual(await plain.promise);
		});

		it('shows the nearest airport with an in-time fare, from the primary home if it has one', async () => {
			const late = '2025-08-15T12:00:00';
			const page = [
				fare('COS', 'LAX', 90),
				{ ...fare('DEN', 'SAN', 100), stops: 2 },
				fare('DEN', 'LAX', 120, late),
				fare('DEN', 'OAK', 150),
				fare('DEN', 'SAN', 180),
				fare('DEN', 'SAN', 190)
			];
			const answer = (s: Search) => (isCombined(s) ? page : []);
			const both = run([comp('A')], answer, { homes: ['DEN', 'COS'], maxStops: 1 });
			await vi.runAllTimersAsync();
			expect(both.first).toEqual([['A', 'DEN-SAN', 180]]);

			page.splice(1);
			const other = run([comp('A')], answer, { homes: ['DEN', 'COS'] });
			await vi.runAllTimersAsync();
			expect(other.first).toEqual([['A', 'COS-LAX', 90]]);
		});

		it('gives the top 10 their first prices, then their full searches, before the rest', async () => {
			const at = (i: number) => ({
				start_date: `2025-08-${10 + i}`,
				end_date: `2025-08-${10 + i}`
			});
			const comps = Array.from({ length: 14 }, (_, i) => comp(`C${i}`, at(i)));
			const { searches } = run(comps, (s) => [
				fare(s.origin, 'LAX', 200, `${s.departDate}T12:00:00`)
			]);
			await vi.runAllTimersAsync();
			// Each competition is told apart by its first day: 3 days before for the first price.
			const order = searches.filter(isCombined).map((s) => Number(s.departDate.slice(8)) - 7);
			expect(order).toEqual(comps.map((_, i) => i));
			expect(searches.slice(0, 10).every(isCombined)).toBe(true);
			const eleventh = searches.findIndex((s) => isCombined(s) && s.departDate === '2025-08-17');
			const lastTop = searches.findIndex((s) => !isCombined(s) && s.departDate === '2025-08-18');
			expect(eleventh).toBeGreaterThan(lastTop);
		});

		it('skips competitions closed by date until their details allow on-the-spot entry', async () => {
			let pending = true;
			const closedByDate = { registration_close: '2025-07-01T00:00:00Z', wcif: null };
			const spot = comp('Spot', closedByDate);
			const closed = comp('Closed', closedByDate);
			const answer = (s: Search) => [fare(s.origin, 'LAX', 200)];
			const { first, searches, promise } = run(
				[spot, closed, comp('NoDetails', { wcif: null })],
				answer,
				{
					pending: () => pending
				}
			);
			await vi.advanceTimersByTimeAsync(5000);
			expect(first.map(([id]) => id)).toEqual(['NoDetails']);
			expect(searches).toHaveLength(1);

			spot.wcif = wcif('on-the-spot');
			closed.wcif = wcif('closed');
			pending = false;
			await vi.runAllTimersAsync();
			expect(first.map(([id]) => id)).toEqual(['NoDetails', 'Spot']);
			expect([...(await promise).keys()].sort()).toEqual(['NoDetails', 'Spot']);
		});

		it('leaves later, or not at all, when the earlier days are over', async () => {
			vi.setSystemTime(new Date('2025-08-14T18:00:00Z'));
			const today = { start_date: '2025-08-14', end_date: '2025-08-14' };
			const { searches } = run([comp('Tomorrow'), comp('Today', today)], () => []);
			await vi.runAllTimersAsync();
			const days = searches.filter(isCombined).map((s) => s.departDate);
			expect(new Set(days)).toEqual(new Set(['2025-08-14']));
		});

		it.each([
			['fails', 'failed' as const, 3],
			['is empty', [], 3 * 3]
		])(
			'gives up when every combined search %s, and still finds every fare',
			async (_, page, lookups) => {
				const comps = Array.from({ length: 12 }, (_, i) => comp(`C${i}`));
				const answer = (s: Search) => (isCombined(s) ? page : [fare(s.origin, s.destination, 300)]);
				const { searches, first, promise } = run(comps, answer);
				await vi.runAllTimersAsync();
				expect(searches.filter(isCombined)).toHaveLength(lookups);
				expect(first).toEqual([]);
				expect([...(await promise).values()].every((r) => r.primary?.flight.price === 300)).toBe(
					true
				);
			}
		);

		it('searches a hidden competition again once the filter shows it and its details load', async () => {
			// Hidden by the event filter: no details, no place on screen, searched all the same.
			const comps = Array.from({ length: 12 }, (_, i) => comp(`C${i}`, { wcif: null }));
			const [changed] = comps;
			const seen: Array<CompFlightData | undefined> = [];
			const { searches, promise } = run(
				comps,
				// Landing on the first day counts as late, until the schedule says it starts at noon.
				({ origin, departDate }) =>
					departDate === '2025-08-14'
						? [fare(origin, 'LAX', 100, '2025-08-15T06:00:00')]
						: [fare(origin, 'LAX', 300)],
				{
					getRank: () => new Map(changed.wcif ? [[changed.id, 0]] : []),
					shouldChooseAgain: (c, earlier) => isChoiceOutdated(earlier, c, {}),
					onUpdate: (flights) => seen.push(flights.get(changed.id))
				}
			);
			await vi.advanceTimersByTimeAsync(10_000);
			expect(seen.at(-1)?.primary?.flight.price).toBe(300);

			changed.wcif = { ...wcif('open'), scheduleStartTime: '2025-08-15T12:00:00Z' };
			await vi.runAllTimersAsync();
			const flights = await promise;
			expect(flights.get(changed.id)?.primary?.flight.price).toBe(100);
			// Two results, a fare on the card throughout, and no first price on top of it
			expect(new Set(seen).size).toBe(2);
			expect(seen.every((f) => f?.primary)).toBe(true);
			expect(searches.some(isCombined)).toBe(false);
		});

		it('gives a competition one more turn for every filter change that matters', async () => {
			const at = (hour: string) => ({
				...{ eventId: '', rounds: [], lastEndTime: `2025-08-15T${hour}:50:00Z` },
				...{
					round1StartTime: `2025-08-15T${hour}:00:00Z`,
					firstStartTime: `2025-08-15T${hour}:00:00Z`
				}
			});
			const eventSchedules = { '333': at('09'), clock: at('16') };
			const comps = Array.from({ length: 12 }, (_, i) =>
				comp(`C${i}`, { wcif: { ...wcif('open'), eventSchedules } })
			);
			let activeEvents = ['333'];
			const prices: Array<number | undefined> = [];
			const { searches, promise } = run(
				comps,
				// The day before lands at noon: too late for 3x3x3, in time for clock.
				({ origin, departDate }) =>
					departDate === '2025-08-14'
						? [fare(origin, 'LAX', 100, '2025-08-15T12:00:00')]
						: [fare(origin, 'LAX', 300)],
				{
					withFirstPrices: false,
					getCompOptions: () => ({ activeEvents }),
					shouldChooseAgain: (c, earlier) => isChoiceOutdated(earlier, c, { activeEvents }),
					onUpdate: (flights) => {
						const price = flights.get('C0')?.primary?.flight.price;
						if (prices.at(-1) !== price) prices.push(price);
					}
				}
			);
			await vi.advanceTimersByTimeAsync(7000);
			activeEvents = ['clock'];
			await vi.advanceTimersByTimeAsync(7000);
			activeEvents = ['333'];
			await vi.runAllTimersAsync();
			expect(prices).toEqual([300, 100, 300]);
			const final = [...(await promise).values()].map((f) => f.primary?.flight.price);
			expect(final).toEqual(comps.map(() => 300));
			// Nobody is searched more than once per change.
			const full = searches.filter((s) => s.destination === 'LAX' && s.departDate.endsWith('14'));
			expect(full.length).toBeGreaterThan(12);
			expect(full.length).toBeLessThanOrEqual(12 * 3);
		});

		it.each<[string, () => unknown]>([
			['far too cheap', () => [fare('DEN', 'LAX', 1)]],
			['about other airports and homes', () => [fare('XXX', 'YYY', 1), fare('DEN', 'ZZZ', 2)]],
			['about another day', () => [fare('DEN', 'LAX', 1, '2031-01-01T10:00:00')]],
			['empty', () => []],
			['refused', () => 'failed'],
			['without a list of flights', () => undefined],
			['full of broken flights', () => [null, {}, { origin: 'DEN', destination: 'LAX' }]],
			['cut off', () => Promise.reject(new TypeError('Failed to fetch'))],
			['never answered', () => new Promise(() => {})]
		])(
			'ends with the same fares after the same lookups if combined pages are %s',
			async (_, page) => {
				const comps = Array.from({ length: 14 }, (_, i) =>
					comp(`C${i}`, { start_date: `2025-08-${10 + i}`, end_date: `2025-08-${10 + i}` })
				);
				const answer = (s: Search) => {
					if (isCombined(s)) return page() as FlightResult[];
					const price = 200 + Number(s.departDate.slice(8)) + s.destination.charCodeAt(0);
					if (s.destination === 'SAN') return 'failed';
					return s.destination === 'LAX'
						? []
						: [fare(s.origin, s.destination, price, s.departDate)];
				};
				const plain = run(comps, answer, { withFirstPrices: false });
				await vi.runAllTimersAsync();
				vi.setSystemTime(new Date('2025-07-20T12:00:00Z'));
				const { searches, promise } = run(comps, answer);
				await vi.runAllTimersAsync();

				expect(await promise).toEqual(await plain.promise);
				const single = (list: Search[]) => list.filter((s) => !isCombined(s));
				const sorted = (list: Search[]) =>
					single(list)
						.map((s) => JSON.stringify(s))
						.sort();
				expect(sorted(searches)).toEqual(sorted(plain.searches));
				// Full searches start in the same order too. The day of the way back tells them apart.
				const order = (list: Search[]) => [...new Set(single(list).map((s) => s.returnDate))];
				expect(order(searches)).toEqual(order(plain.searches));
				expect(order(searches)).toHaveLength(comps.length);
			}
		);

		it('stops when full searches are answered at once, from the cache', async () => {
			const comps = Array.from({ length: 30 }, (_, i) => comp(`C${i}`));
			const { searches, promise } = run(comps, (s) => [fare(s.origin, 'LAX', 200)], {
				lookupMs: 5
			});
			await vi.runAllTimersAsync();
			expect((await promise).size).toBe(30);
			expect(searches.filter(isCombined)).toHaveLength(10);
		});

		it('asks for none when the server has a whole search cached', async () => {
			const answer = (s: Search) => [fare(s.origin, s.destination, 200)];
			const nearest = ['LAX', 'SFO', 'SAN', 'SJC', 'OAK'];
			const days = ['2025-08-17', '2025-08-18', '2025-08-19'];
			const later = comp('A', { start_date: '2025-08-20', end_date: '2025-08-21' });
			const cachedRoutes = days.flatMap((day) =>
				nearest.map((iata) => `DEN:${iata}:${day}:2025-08-22`)
			);
			const cached = run([later], answer, { cachedRoutes });
			await vi.runAllTimersAsync();
			expect((await cached.promise).get('A')?.primary?.flight.price).toBe(200);
			expect(cached.searches).toEqual([]);

			// One route missing: the search takes a lookup, so a first price is worth it.
			const almost = run([later], answer, { cachedRoutes: cachedRoutes.slice(1) });
			await vi.runAllTimersAsync();
			expect(almost.searches.map(isCombined)).toEqual([true, false]);
		});

		it('asks again after a lost connection', async () => {
			const isOffline = () => Date.now() < Date.parse('2025-07-20T12:00:30Z');
			const { first, promise } = run([comp('A')], (s) =>
				isOffline()
					? Promise.reject(new TypeError('Failed to fetch'))
					: [fare(s.origin, 'LAX', 200)]
			);
			await vi.runAllTimersAsync();
			expect((await promise).get('A')?.primary?.flight.price).toBe(200);
			expect(first.length).toBeLessThanOrEqual(1);
		});

		it('moves on when a first price is held up, and ignores it once the search is over', async () => {
			const answer = (s: Search) =>
				isCombined(s)
					? new Promise<FlightResult[]>((resolve) =>
							setTimeout(() => resolve([fare('DEN', 'LAX', 100)]), 60_000)
						)
					: [fare(s.origin, 'LAX', 200)];
			const held = run([comp('A')], answer);
			await vi.advanceTimersByTimeAsync(45_000);
			expect((await held.promise).get('A')?.primary?.flight.price).toBe(200);
			await vi.runAllTimersAsync();
			expect(held.first).toEqual([]);

			const controller = new AbortController();
			const stopped = run([comp('A')], answer, { signal: controller.signal });
			await vi.advanceTimersByTimeAsync(500);
			controller.abort();
			await vi.runAllTimersAsync();
			await stopped.promise;
			expect(stopped.first).toEqual([]);
		});
	});

	describe('with expired answers', () => {
		const comp = (id: string) =>
			makeEnrichedCompetition({
				id,
				latitude_degrees: 34,
				longitude_degrees: -118,
				wcif: {
					onTheSpotRegistration: false,
					competitorLimit: 100,
					competitorCount: 20,
					registrationStatus: 'open',
					scheduleStartTime: null,
					scheduleEndTime: null,
					venueTimezone: null
				}
			});
		const sfo = makeFlightResult({ origin: 'DEN', destination: 'SFO', price: 150 });
		const lax = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 90 });
		const oldEmpty = () =>
			({
				ok: true,
				json: async () => ({ flights: [], fetchedAt: '2025-08-01T00:00:00Z', stale: true })
			}) as unknown as Response;
		const failure = () =>
			({ ok: false, status: 503, json: async () => ({}) }) as unknown as Response;

		/** SFO has a fare. LAX has an old "no flights", and `lax` when asked again. */
		function run(
			comps: ReturnType<typeof comp>[],
			laxNow: (url: string) => Response,
			sfoNow: (url: string) => Response = () => makeFetchResponse([sfo]),
			{ batch = [], ...options }: { batch?: object[] } & FlightSearchOptions = {}
		) {
			const urls: string[] = [];
			global.fetch = vi.fn().mockImplementation(async (url: string) => {
				if (url === '/api/flights/cached') return new Response(JSON.stringify({ answers: batch }));
				urls.push(url);
				if (url.includes('destination=SFO')) return sfoNow(url);
				return url.includes('stale=1') ? oldEmpty() : laxNow(url);
			});
			const log: string[] = [];
			const updates: Array<Map<string, CompFlightData>> = [];
			const onRouteEvent = vi.fn(() => void log.push('route'));
			const promise = fetchFlightsForCompetitions(
				comps,
				['DEN'],
				new Map(comps.map((c) => [c.id, 2000])),
				500,
				(m) => {
					log.push('update');
					updates.push(m);
				},
				1,
				undefined,
				true,
				onRouteEvent,
				undefined,
				{ ...options, onRecheck: () => void log.push('recheck') }
			);
			return { promise, urls, updates, log };
		}

		it('shows them first, then updates only the competition whose answer changed', async () => {
			const a = { ...comp('A'), start_date: '2025-09-20' };
			// Only this competition's route has flights now.
			const { promise, updates, log } = run([a, comp('B')], (url) =>
				makeFetchResponse(url.includes('departDate=2025-09-19') ? [lax] : [])
			);
			const result = await promise;

			expect(updates).toHaveLength(3);
			expect(updates[1].get('A')?.primary?.flight.destination).toBe('SFO');
			expect([...updates[2].keys()]).toEqual(['A']);
			expect(result.get('A')?.primary?.flight.destination).toBe('LAX');
			expect(result.get('B')?.primary?.flight.destination).toBe('SFO');
			expect(log.slice(log.indexOf('recheck'))).toEqual(['recheck', 'update']);
		});

		it('asks the second time without accepting expired answers or skipping the cache', async () => {
			const { promise, urls } = run([comp('A')], () => makeFetchResponse([]));
			await promise;
			const asked = urls.map((u) => u.match(/destination=(\w+)/)![1] + /&(stale|nocache)/.test(u));
			// Only the expired answer is asked for again.
			expect(asked).toEqual(['LAXtrue', 'SFOtrue', 'LAXfalse']);
		});

		it('takes them from the batch, but checks them one by one', async () => {
			const answer = (iata: string, body: object) => ({
				route: `DEN:${iata}:2025-09-29:2025-10-01`,
				status: 200,
				body,
				expiresInMs: 60_000
			});
			const batch = [
				answer('LAX', { flights: [], fetchedAt: '2025-08-01T00:00:00Z', stale: true }),
				answer('SFO', { flights: [sfo], fetchedAt: '2025-08-01T00:00:00Z' })
			];
			const firstPrice = vi.fn();
			const a = { ...comp('A'), start_date: '2025-09-30', end_date: '2025-09-30' };
			const { promise, urls } = run([a], () => makeFetchResponse([lax]), undefined, {
				batch,
				onFirstPrice: firstPrice
			});
			expect((await promise).get('A')?.primary?.flight.destination).toBe('LAX');
			// The LAX check, then the search it leads to. None of it from the batch, which is old.
			expect(urls.map((u) => u.match(/destination=(\w+)/)![1])).toEqual(['LAX', 'LAX', 'SFO']);
			expect(urls.some((u) => u.includes('stale=1'))).toBe(false);
			expect(firstPrice).not.toHaveBeenCalled();
		});

		it('keeps the old answer, without a warning, when the recheck fails', async () => {
			const { promise, updates } = run([comp('A')], failure);
			const data = (await promise).get('A');
			expect(data?.primary?.flight.destination).toBe('SFO');
			expect(data?.failedAirports).toBeUndefined();
			expect(updates).toHaveLength(1);
		});

		it('stops at the first route with flights and searches from there', async () => {
			const { promise, urls } = run(
				[comp('A')],
				() => makeFetchResponse([lax]),
				(url) => (url.includes('stale=1') ? oldEmpty() : makeFetchResponse([]))
			);
			expect((await promise).get('A')?.primary?.flight.destination).toBe('LAX');
			// Once with the old answer, and once in the search that follows the LAX hit.
			expect(urls.filter((u) => u.includes('destination=SFO'))).toHaveLength(2);
		});
	});

	describe('with an event filter (isWanted)', () => {
		const comp = (id: string, registrationStatus: 'open' | 'closed' = 'open') =>
			makeEnrichedCompetition({
				id,
				latitude_degrees: 34,
				longitude_degrees: -118,
				wcif: {
					onTheSpotRegistration: false,
					competitorLimit: 100,
					competitorCount: 20,
					registrationStatus,
					scheduleStartTime: null,
					scheduleEndTime: null,
					venueTimezone: null
				}
			});
		const comps = (prefix: string, count: number) =>
			Array.from({ length: count }, (_, i) => comp(`${prefix}${i}`));

		/** Every competition takes one lookup of `lookupMs`: too long to have come from the cache. */
		const lookupMs = 4000;
		function run(
			pool: ReturnType<typeof comp>[],
			isWanted: (id: string) => boolean,
			options: FlightSearchOptions = {}
		) {
			const started: string[] = [];
			const promise = fetchFlightsForCompetitions(
				pool,
				['DEN'],
				new Map(pool.map((c) => [c.id, 2000])),
				500,
				vi.fn(),
				1,
				undefined,
				false,
				(event) => {
					if (event.kind === 'start') started.push(event.compId);
				},
				undefined,
				{ ...options, isWanted: (c) => isWanted(c.id) }
			);
			return { started, promise };
		}

		beforeEach(() => {
			vi.useFakeTimers();
			(findNearestAirports as ReturnType<typeof vi.fn>).mockReturnValue([
				{ airport: { iata: 'LAX', latitude: 33.94, longitude: -118.41 }, distanceKm: 50 }
			]);
			const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
			global.fetch = vi.fn().mockImplementation(async (url: string) => {
				if (url.startsWith('/api/flights/cached')) return makeFetchResponse([]);
				await new Promise((resolve) => setTimeout(resolve, lookupMs));
				return makeFetchResponse([flight]);
			});
		});

		afterEach(() => {
			vi.useRealTimers();
		});

		it('searches only wanted competitions and ends without the others', async () => {
			const { started, promise } = run([comp('Hidden'), comp('Shown')], (id) => id === 'Shown');
			await vi.advanceTimersByTimeAsync(lookupMs + 500);
			expect([...(await promise).keys()]).toEqual(['Shown']);
			expect(started).toEqual(['Shown']);
		});

		it('ends at once when nothing is wanted', async () => {
			const { promise } = run(comps('Hidden', 3), () => false);
			expect((await promise).size).toBe(0);
			expect(global.fetch).not.toHaveBeenCalled();
		});

		it('searches competitions that become wanted, with all its workers', async () => {
			let wanted = 'Shown';
			const { started, promise } = run([comp('Shown'), ...comps('Later', 4)], (id) =>
				id.startsWith(wanted)
			);
			await vi.advanceTimersByTimeAsync(100);
			expect(started).toEqual(['Shown']);

			wanted = 'Later';
			await vi.advanceTimersByTimeAsync(500);
			expect(started).toEqual(['Shown', 'Later0', 'Later1', 'Later2', 'Later3']);

			await vi.advanceTimersByTimeAsync(lookupMs + 500);
			expect((await promise).size).toBe(5);
		});

		it('finishes competitions already being searched when they are no longer wanted', async () => {
			let isWanted = true;
			const { started, promise } = run(comps('Comp', 7), () => isWanted);
			await vi.advanceTimersByTimeAsync(100);
			isWanted = false;
			await vi.advanceTimersByTimeAsync(lookupMs + 500);
			expect((await promise).size).toBe(5);
			expect(started).toHaveLength(5);
		});

		it('searches open competitions that become wanted before the remaining closed ones', async () => {
			let wanted = 'Closed';
			const closed = Array.from({ length: 7 }, (_, i) => comp(`Closed${i}`, 'closed'));
			const { started, promise } = run([...closed, comp('Open')], (id) => id.startsWith(wanted));
			await vi.advanceTimersByTimeAsync(100);
			expect(started).toHaveLength(5);

			wanted = '';
			await vi.advanceTimersByTimeAsync(lookupMs * 4);
			expect((await promise).size).toBe(8);
			expect(started.slice(5)).toEqual(['Open', 'Closed5', 'Closed6']);
		});

		it('takes competitions that become wanted in the screen order of the new filter', async () => {
			let shown = comps('Shown', 6).map((c) => c.id);
			const pool = [...comps('Shown', 6), ...comps('Later', 7)];
			const { started, promise } = run(pool, (id) => shown.includes(id), {
				getRank: () => new Map(shown.map((id, i) => [id, i]))
			});
			await vi.advanceTimersByTimeAsync(100);
			shown = ['Later6', 'Later5', 'Later4', 'Shown5', 'Later3', 'Later2', 'Later1', 'Later0'];
			await vi.advanceTimersByTimeAsync(lookupMs * 4);
			await promise;
			expect(started.slice(5)).toEqual(shown);
		});

		it('asks for cached flights only for wanted competitions, and for the others in one go later', async () => {
			let wanted = 'Shown';
			const { promise } = run([...comps('Later', 6), ...comps('Shown', 2)], (id) =>
				id.startsWith(wanted)
			);
			const batchSizes = () =>
				vi
					.mocked(global.fetch)
					.mock.calls.filter(([url]) => url === '/api/flights/cached')
					.map(([, init]) => JSON.parse(init!.body as string).trips.length);
			await vi.advanceTimersByTimeAsync(100);
			expect(batchSizes()).toEqual([2]);

			wanted = 'Later';
			await vi.advanceTimersByTimeAsync(lookupMs * 4);
			await promise;
			expect(batchSizes()).toEqual([2, 6]);
		});

		it('waits out a lost connection for competitions that become wanted', async () => {
			vi.stubGlobal('window', new EventTarget());
			const answer = vi.mocked(global.fetch).getMockImplementation()!;
			let isOnline = true;
			global.fetch = vi.fn((url, init) =>
				isOnline ? answer(url, init) : Promise.reject(new TypeError('Failed to fetch'))
			);
			let wanted = 'Shown';
			const { promise } = run([comp('Shown'), ...comps('Later', 3)], (id) => id.startsWith(wanted));
			await vi.advanceTimersByTimeAsync(100);
			isOnline = false;
			wanted = 'Later';
			await vi.advanceTimersByTimeAsync(90_000);
			isOnline = true;
			await vi.advanceTimersByTimeAsync(30_000);
			const found = await promise;
			vi.unstubAllGlobals();
			expect([...found.keys()].sort()).toEqual(['Later0', 'Later1', 'Later2', 'Shown']);
			for (const data of found.values()) {
				expect(data.primary?.flight.price).toBe(199);
				expect(data.failedAirports).toBeUndefined();
			}
		});

		it('only gets the link for one that becomes wanted once its departure day is over', async () => {
			vi.mocked(findNearestAirports).mockReturnValue(
				['LAX', 'SFO'].map((iata) => ({
					airport: { iata, name: iata, latitude: 34, longitude: -118, city: iata, country: 'US' },
					distanceKm: 50
				}))
			);
			vi.setSystemTime('2025-08-01T00:00:00Z');
			const shown = { ...comp('Shown'), start_date: '2025-08-20', end_date: '2025-08-21' };
			const later = { ...comp('Later'), start_date: '2025-08-01', end_date: '2025-08-02' };
			let isLaterWanted = false;
			const { promise } = run([shown, later], (id) => id === 'Shown' || isLaterWanted);
			await vi.advanceTimersByTimeAsync(100);
			vi.setSystemTime('2025-08-01T12:00:00Z');
			isLaterWanted = true;
			await vi.advanceTimersByTimeAsync(lookupMs * 2);
			expect((await promise).size).toBe(2);
			const days = vi
				.mocked(global.fetch)
				.mock.calls.map(([url]) => String(url).match(/departDate=([\d-]+)/)?.[1])
				.filter(Boolean);
			expect(days).toEqual(['2025-08-19', '2025-08-19', '2025-07-31']);
		});

		describe('and first prices', () => {
			/** Shows `ids`, in that order, until told otherwise. */
			function runOnScreen(
				pool: ReturnType<typeof comp>[],
				ids: string[],
				options: FlightSearchOptions = {}
			) {
				const screen = { ids };
				const first: string[] = [];
				const result = run(pool, (id) => screen.ids.includes(id), {
					...options,
					getRank: () => new Map(screen.ids.map((id, i) => [id, i])),
					onFirstPrice: (id) => first.push(id)
				});
				return { screen, first, ...result };
			}

			beforeEach(() => {
				vi.stubGlobal('window', new EventTarget());
			});
			afterEach(() => {
				vi.unstubAllGlobals();
			});

			it('asks for them only for the cards on screen', async () => {
				const { screen, first, promise } = runOnScreen(
					[...comps('Shown', 2), ...comps('Later', 2)],
					['Shown0', 'Shown1']
				);
				await vi.advanceTimersByTimeAsync(lookupMs + 100);
				expect(first).toEqual(['Shown0', 'Shown1']);

				screen.ids = ['Later1', 'Later0'];
				await vi.advanceTimersByTimeAsync(lookupMs * 5);
				await promise;
				expect(first).toEqual(['Shown0', 'Shown1', 'Later1', 'Later0']);
			});

			it('leaves cards that appear while it checks expired answers to the next search', async () => {
				const pool = [...comps('Shown', 7), { ...comp('Later'), start_date: '2025-11-20' }];
				const ids = pool.map((c) => c.id);
				const asked: string[] = [];
				const answer = vi.mocked(global.fetch).getMockImplementation()!;
				global.fetch = vi.fn(async (url, init) => {
					asked.push(String(url));
					const res = await answer(url, init);
					if (!String(url).includes('stale=1')) return res;
					return new Response(JSON.stringify({ flights: [], fetchedAt: '', stale: true }));
				});
				const { screen, promise } = runOnScreen(pool, ids.slice(0, 7), {
					onRecheck: () => {
						screen.ids = ids;
					}
				});
				await vi.advanceTimersByTimeAsync(lookupMs * 20);
				const found = await promise;
				expect(found.size).toBe(7);
				expect(found.get('Shown6')?.primary?.flight.price).toBe(199);
				expect(asked.filter((url) => url.includes('departDate=2025-11-19'))).toEqual([]);
			});

			it('keeps all its workers when the filter shows nothing for a moment', async () => {
				const pool = comps('Comp', 20);
				const ids = pool.map((c) => c.id);
				const { screen, started, promise } = runOnScreen(pool, ids);
				const startedAt = Date.now();
				const took = promise.then(() => Date.now() - startedAt);
				await vi.advanceTimersByTimeAsync(lookupMs / 2);
				screen.ids = [];
				await vi.advanceTimersByTimeAsync(lookupMs / 4);
				screen.ids = ids;
				await vi.advanceTimersByTimeAsync(lookupMs * 40);
				expect(started).toHaveLength(20);
				// 20 searches and at least 10 first prices: 6 rounds for five workers, 30 for one.
				expect(await took).toBeLessThan(lookupMs * 10);
			});
		});
	});
});

describe('isFlightLate — event-aware & arrival buffer', () => {
	const makeEventComp = () =>
		makeEnrichedCompetition({
			start_date: '2026-08-15',
			end_date: '2026-08-16',
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 50,
				registrationStatus: 'open',
				scheduleStartTime: '2026-08-15T14:00:00Z', // 09:00 Chicago
				scheduleEndTime: '2026-08-16T22:00:00Z',
				venueTimezone: 'America/Chicago',
				eventSchedules: {
					'333': {
						eventId: '333',
						round1StartTime: '2026-08-15T14:00:00Z', // 09:00 local
						firstStartTime: '2026-08-15T14:00:00Z',
						lastEndTime: '2026-08-15T17:00:00Z',
						rounds: []
					},
					'444': {
						eventId: '444',
						round1StartTime: '2026-08-15T18:00:00Z', // 13:00 local
						firstStartTime: '2026-08-15T18:00:00Z',
						lastEndTime: '2026-08-16T20:00:00Z',
						rounds: []
					}
				}
			}
		});

	it('activeEvents narrows the effective start window to chosen events', () => {
		const comp = makeEventComp();
		// Arrives 11:00 local: after 333 (09:00) but before 444 (13:00).
		const flight = { arrivalTime: '2026-08-15T11:00:00' };
		expect(isFlightLate(flight, comp, undefined, { activeEvents: ['333'] })).toBe(true);
		expect(isFlightLate(flight, comp, undefined, { activeEvents: ['444'] })).toBe(false);
	});

	it('arrivalBufferMinutes is added to arrivalTime before comparing', () => {
		const comp = makeEventComp();
		// 333 starts 09:00 local; arriving 08:30 local
		const flight = { arrivalTime: '2026-08-15T08:30:00' };
		expect(isFlightLate(flight, comp, undefined, { arrivalBufferMinutes: 0 })).toBe(false);
		expect(isFlightLate(flight, comp, undefined, { arrivalBufferMinutes: 30 })).toBe(false);
		expect(isFlightLate(flight, comp, undefined, { arrivalBufferMinutes: 45 })).toBe(true);
	});

	it('preserves fallback when wcif is null even if options are passed', () => {
		const comp = makeEnrichedCompetition({ start_date: '2026-08-15', wcif: null });
		expect(
			isFlightLate({ arrivalTime: '2026-08-14T23:30:00' }, comp, 1, {
				arrivalBufferMinutes: 120,
				activeEvents: ['333']
			})
		).toBe(false);
		expect(
			isFlightLate({ arrivalTime: '2026-08-15T01:00:00' }, comp, 1, {
				arrivalBufferMinutes: 0
			})
		).toBe(true);
	});
});

describe('computeTargetReturnDate', () => {
	const makeCompWithEnd = (endUtc: string, eventSchedules?: Record<string, never> | object) =>
		makeEnrichedCompetition({
			start_date: '2026-08-15',
			end_date: '2026-08-16',
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 50,
				registrationStatus: 'open',
				scheduleStartTime: '2026-08-15T14:00:00Z',
				scheduleEndTime: endUtc,
				venueTimezone: 'America/Chicago',
				...(eventSchedules ? { eventSchedules } : {})
			} as ReturnType<typeof makeEnrichedCompetition>['wcif']
		});

	it('defaults to comp.end_date + 1 day', () => {
		const comp = makeCompWithEnd('2026-08-16T21:00:00Z');
		expect(computeTargetReturnDate(comp)).toBe('2026-08-17');
	});

	it('uses leaveEarlyLocal date prefix when provided', () => {
		const comp = makeCompWithEnd('2026-08-16T23:00:00Z');
		expect(
			computeTargetReturnDate(comp, {
				leaveEarlyLocal: '2026-08-15T16:30:00',
				allowSameDayReturn: true
			})
		).toBe('2026-08-15');
	});

	it('returns comp.end_date when allowSameDayReturn is true and buffered end <= 20:30 local', () => {
		// 23:00Z = 18:00 CDT; + 120m buffer = 20:00 <= 20:30
		const comp = makeCompWithEnd('2026-08-16T23:00:00Z');
		expect(computeTargetReturnDate(comp, { allowSameDayReturn: true })).toBe('2026-08-16');
	});

	it('returns end_date + 1 when buffered end exceeds 20:30 local', () => {
		// 23:45Z = 18:45 CDT; + 120m buffer = 20:45 > 20:30
		const comp = makeCompWithEnd('2026-08-16T23:45:00Z');
		expect(computeTargetReturnDate(comp, { allowSameDayReturn: true })).toBe('2026-08-17');
		// With 60m buffer: 18:45 + 60m = 19:45 <= 20:30 → same-day allowed
		expect(
			computeTargetReturnDate(comp, {
				allowSameDayReturn: true,
				departureBufferMinutes: 60
			})
		).toBe('2026-08-16');
	});

	it('respects activeEvents when checking allowSameDayReturn', () => {
		const comp = makeCompWithEnd('2026-08-17T00:00:00Z', {
			'333': {
				eventId: '333',
				round1StartTime: '2026-08-15T14:00:00Z',
				firstStartTime: '2026-08-15T14:00:00Z',
				lastEndTime: '2026-08-16T22:00:00Z', // 17:00 CDT + 120m = 19:00 <= 20:30
				rounds: []
			},
			'555': {
				eventId: '555',
				round1StartTime: '2026-08-15T15:00:00Z',
				firstStartTime: '2026-08-15T15:00:00Z',
				lastEndTime: '2026-08-17T00:00:00Z', // 19:00 CDT + 120m = 21:00 > 20:30
				rounds: []
			}
		});
		expect(
			computeTargetReturnDate(comp, {
				allowSameDayReturn: true,
				activeEvents: ['333']
			})
		).toBe('2026-08-16');
		expect(
			computeTargetReturnDate(comp, {
				allowSameDayReturn: true,
				activeEvents: ['333', '555']
			})
		).toBe('2026-08-17');
	});
});

describe('itineraries retention, currency, maxStops, and FlightSearchOptions', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
		const mockFn = findNearestAirports as ReturnType<typeof vi.fn>;
		mockFn.mockReturnValue([
			{
				airport: {
					iata: 'LAX',
					name: 'LAX',
					latitude: 33.94,
					longitude: -118.41,
					city: 'LA',
					country: 'US'
				},
				distanceKm: 50
			}
		]);
	});

	it('fetchFlightForAirport appends currency (non-USD) and maxStops (0|1|2) query params', async () => {
		const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
		const fetchMock = vi.fn().mockResolvedValue(makeFetchResponse([flight]));
		global.fetch = fetchMock;

		await fetchFlightForAirport(
			'DEN',
			'LAX',
			'2025-08-14',
			'2025-08-17',
			false,
			1,
			undefined,
			undefined,
			undefined,
			undefined,
			{ currency: 'EUR', maxStops: 0 }
		);
		expect(fetchMock.mock.calls[0][0]).toContain('&currency=EUR');
		expect(fetchMock.mock.calls[0][0]).toContain('&maxStops=0');

		await fetchFlightForAirport(
			'DEN',
			'LAX',
			'2025-08-14',
			'2025-08-17',
			false,
			1,
			undefined,
			undefined,
			undefined,
			undefined,
			{ currency: 'USD', maxStops: null }
		);
		expect(fetchMock.mock.calls[1][0]).not.toContain('currency=');
		expect(fetchMock.mock.calls[1][0]).not.toContain('maxStops=');
	});

	it('searchFlightsForComp retains up to 12 deduplicated itineraries sorted by price, plus returnDateUsed and currency', async () => {
		const manyFlights = Array.from({ length: 15 }, (_, i) =>
			makeFlightResult({
				origin: 'DEN',
				destination: 'LAX',
				price: 500 - i * 20, // unsorted descending in API response
				departureTime: `2026-08-14T${String(6 + (i % 12)).padStart(2, '0')}:00:00`,
				arrivalTime: `2026-08-14T${String(9 + (i % 12)).padStart(2, '0')}:00:00`
			})
		);
		// Include an exact duplicate of the cheapest flight
		const duplicate = { ...manyFlights[14] };

		const fetchMock = vi
			.fn()
			.mockResolvedValue(
				makeFetchResponse([...manyFlights, duplicate], 'https://flights.google.com')
			);
		global.fetch = fetchMock;

		const comp = makeEnrichedCompetition({
			start_date: '2026-08-15',
			end_date: '2026-08-16',
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 50,
				registrationStatus: 'open',
				scheduleStartTime: '2026-08-15T16:00:00Z',
				scheduleEndTime: '2026-08-16T22:00:00Z',
				venueTimezone: 'America/Los_Angeles'
			}
		});

		const result = await searchFlightsForComp(
			comp,
			['DEN'],
			1,
			false,
			undefined,
			undefined,
			undefined,
			{
				currency: 'CAD',
				maxStops: 1,
				allowSameDayReturn: true
			}
		);

		expect(result.currency).toBe('CAD');
		expect(result.returnDateUsed).toBe('2026-08-16');
		expect(result.itineraries).toBeDefined();
		expect(result.itineraries!.length).toBe(12);
		const prices = result.itineraries!.map((item) => item.flight.price);
		expect(prices).toEqual([...prices].sort((a, b) => a - b));
		expect(prices[0]).toBe(220);
		expect(fetchMock.mock.calls[0][0]).toContain('&returnDate=2026-08-16');
		expect(fetchMock.mock.calls[0][0]).toContain('&currency=CAD');
		expect(fetchMock.mock.calls[0][0]).toContain('&maxStops=1');
	});

	it('searchFlightsForComp uses activeEvents and arrivalBufferMinutes for Mode A widening', async () => {
		const queriedDates: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const departDate = new URL(url, 'http://localhost').searchParams.get('departDate')!;
			queriedDates.push(departDate);
			const flight = makeFlightResult({
				origin: 'DEN',
				destination: 'LAX',
				price: 250,
				// Day-1 arrives 11:00 local; day-2 arrives 18:00 day before
				arrivalTime: departDate === '2026-08-14' ? '2026-08-15T11:00:00' : '2026-08-14T18:00:00'
			});
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const comp = makeEnrichedCompetition({
			start_date: '2026-08-15',
			end_date: '2026-08-16',
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 50,
				registrationStatus: 'open',
				scheduleStartTime: '2026-08-15T16:00:00Z', // 09:00 PDT
				scheduleEndTime: '2026-08-16T23:00:00Z',
				venueTimezone: 'America/Los_Angeles',
				eventSchedules: {
					'333': {
						eventId: '333',
						round1StartTime: '2026-08-15T16:00:00Z', // 09:00 PDT
						firstStartTime: '2026-08-15T16:00:00Z',
						lastEndTime: '2026-08-15T19:00:00Z',
						rounds: []
					},
					'444': {
						eventId: '444',
						round1StartTime: '2026-08-15T20:00:00Z', // 13:00 PDT
						firstStartTime: '2026-08-15T20:00:00Z',
						lastEndTime: '2026-08-16T20:00:00Z',
						rounds: []
					}
				}
			}
		});

		// With activeEvents=['444'] and 60m buffer (11:00 + 60m = 12:00 <= 13:00), day-1 is in-time → no widening
		const res444 = await searchFlightsForComp(
			comp,
			['DEN'],
			1,
			false,
			undefined,
			undefined,
			undefined,
			{
				activeEvents: ['444'],
				arrivalBufferMinutes: 60
			}
		);
		expect(res444.primary!.daysBefore).toBe(1);
		expect(queriedDates).toEqual(['2026-08-14']);

		// With 150m buffer (11:00 + 150m = 13:30 > 13:00), day-1 is late → widens to day-2
		queriedDates.length = 0;
		const resLate = await searchFlightsForComp(
			comp,
			['DEN'],
			1,
			false,
			undefined,
			undefined,
			undefined,
			{
				activeEvents: ['444'],
				arrivalBufferMinutes: 150
			}
		);
		expect(resLate.primary!.daysBefore).toBe(2);
		expect(queriedDates).toEqual(['2026-08-14', '2026-08-13']);
	});

	it('fetchFlightsForCompetitions threads getCompOptions overrides per competition', async () => {
		const requestedReturnDates: Record<string, string> = {};
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			const returnDate = parsed.searchParams.get('returnDate')!;
			requestedReturnDates[departDate] = returnDate;
			const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 200 });
			return Promise.resolve(makeFetchResponse([flight]));
		});

		const compA = makeEnrichedCompetition({
			id: 'CompA',
			start_date: '2026-08-15',
			end_date: '2026-08-16',
			latitude_degrees: 34,
			longitude_degrees: -118
		});
		const compB = makeEnrichedCompetition({
			id: 'CompB',
			start_date: '2026-09-12',
			end_date: '2026-09-13',
			latitude_degrees: 34,
			longitude_degrees: -118
		});
		const distances = new Map([
			['CompA', 2000],
			['CompB', 2000]
		]);

		const res = await fetchFlightsForCompetitions(
			[compA, compB],
			['DEN'],
			distances,
			500,
			vi.fn(),
			1,
			undefined,
			false,
			undefined,
			undefined,
			{
				currency: 'GBP',
				getCompOptions: (c) => (c.id === 'CompA' ? { leaveEarlyLocal: '2026-08-15T18:00:00' } : {})
			}
		);

		expect(res.get('CompA')?.returnDateUsed).toBe('2026-08-15');
		expect(res.get('CompA')?.currency).toBe('GBP');
		expect(res.get('CompB')?.returnDateUsed).toBe('2026-09-14');
		expect(requestedReturnDates['2026-08-14']).toBe('2026-08-15');
		expect(requestedReturnDates['2026-09-11']).toBe('2026-09-14');
	});
});

describe('selectFilteredFlight', () => {
	const comp = makeEnrichedCompetition({
		start_date: '2026-08-15',
		end_date: '2026-08-16',
		wcif: {
			onTheSpotRegistration: false,
			competitorLimit: 100,
			competitorCount: 50,
			registrationStatus: 'open',
			scheduleStartTime: '2026-08-15T16:00:00Z', // 09:00 PDT
			scheduleEndTime: '2026-08-16T23:00:00Z',
			venueTimezone: 'America/Los_Angeles',
			eventSchedules: {
				'333': {
					eventId: '333',
					round1StartTime: '2026-08-15T16:00:00Z', // 09:00 PDT
					firstStartTime: '2026-08-15T16:00:00Z',
					lastEndTime: '2026-08-15T19:00:00Z',
					rounds: []
				},
				'222': {
					eventId: '222',
					round1StartTime: '2026-08-15T18:00:00Z', // 11:00 PDT
					firstStartTime: '2026-08-15T18:00:00Z',
					lastEndTime: '2026-08-15T21:00:00Z',
					rounds: []
				},
				'444': {
					eventId: '444',
					round1StartTime: '2026-08-15T21:00:00Z', // 14:00 PDT
					firstStartTime: '2026-08-15T21:00:00Z',
					lastEndTime: '2026-08-16T21:00:00Z',
					rounds: []
				}
			}
		}
	});

	const makeAirportFlight = (
		overrides: Partial<ReturnType<typeof makeFlightResult>> & { daysBefore?: number }
	) => {
		const { daysBefore = 1, ...flightOverrides } = overrides;
		return {
			flight: makeFlightResult(flightOverrides),
			fetchedAt: '2026-08-14T00:00:00Z',
			fallbackUrl: 'https://flights.google.com',
			daysBefore
		};
	};

	it('filters by maxPrice and maxStops and updates primary, cheaperAlt, and cheaperFromAlt', () => {
		const jfkLaxOneStop = makeAirportFlight({
			origin: 'JFK',
			destination: 'LAX',
			price: 300,
			stops: 1,
			arrivalTime: '2026-08-14T20:00:00'
		});
		const jfkLaxNonstop = makeAirportFlight({
			origin: 'JFK',
			destination: 'LAX',
			price: 420,
			stops: 0,
			arrivalTime: '2026-08-14T21:00:00'
		});
		const jfkBurNonstop = makeAirportFlight({
			origin: 'JFK',
			destination: 'BUR',
			price: 260,
			stops: 0,
			arrivalTime: '2026-08-14T19:00:00'
		});
		const ewrLaxNonstop = makeAirportFlight({
			origin: 'EWR',
			destination: 'LAX',
			price: 350,
			stops: 0,
			arrivalTime: '2026-08-14T20:00:00'
		});

		const data = {
			primary: jfkLaxOneStop,
			cheaperAlt: jfkBurNonstop,
			cheaperFromAlt: null,
			fallbackUrl: 'https://flights.google.com',
			itineraries: [jfkBurNonstop, jfkLaxOneStop, ewrLaxNonstop, jfkLaxNonstop]
		};

		// maxStops=0 drops jfkLaxOneStop ($300), promoting jfkLaxNonstop ($420) and exposing ewrLaxNonstop ($350) as cheaperFromAlt
		const nonstopOnly = selectFilteredFlight(data, comp, {
			maxStops: 0,
			primaryHome: 'JFK'
		});
		expect(nonstopOnly.primary?.flight.price).toBe(420);
		expect(nonstopOnly.primary?.flight.stops).toBe(0);
		expect(nonstopOnly.cheaperAlt?.flight.destination).toBe('BUR');
		expect(nonstopOnly.cheaperFromAlt?.flight.origin).toBe('EWR');
		expect(nonstopOnly.isLate).toBe(false);
		expect(nonstopOnly.missedEvents).toEqual([]);

		// maxPrice=360 drops jfkLaxNonstop ($420) too → jfkBurNonstop ($260) becomes primary
		const budget = selectFilteredFlight(data, comp, {
			maxStops: 0,
			maxPrice: 360,
			primaryHome: 'JFK'
		});
		expect(budget.primary?.flight.destination).toBe('BUR');
		expect(budget.primary?.flight.price).toBe(260);
		expect(budget.cheaperAlt).toBeNull();
	});

	it('falls back to primary/cheaperAlt/cheaperFromAlt when itineraries is missing', () => {
		const primary = makeAirportFlight({
			origin: 'JFK',
			destination: 'LAX',
			price: 500,
			stops: 1,
			arrivalTime: '2026-08-14T18:00:00'
		});
		const cheaperAlt = makeAirportFlight({
			origin: 'JFK',
			destination: 'BUR',
			price: 250,
			stops: 0,
			arrivalTime: '2026-08-14T18:00:00'
		});
		const data = {
			primary,
			cheaperAlt,
			cheaperFromAlt: null,
			fallbackUrl: null
		};

		const filtered = selectFilteredFlight(data, comp, { maxPrice: 300, primaryHome: 'JFK' });
		expect(filtered.primary?.flight.destination).toBe('BUR');
		expect(filtered.primary?.flight.price).toBe(250);
	});

	it('returns nulls and empty missedEvents when no itinerary passes filters', () => {
		const data = {
			primary: makeAirportFlight({ price: 400, stops: 1 }),
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: null
		};
		const res = selectFilteredFlight(data, comp, { maxPrice: 200 });
		expect(res).toEqual({
			primary: null,
			cheaperAlt: null,
			cheaperFromAlt: null,
			isLate: false,
			missedEvents: []
		});
	});

	it('computes isLate and missedEvents using activeEvents and arrivalBufferMinutes', () => {
		// Arrives 10:30 PDT: with 45m buffer → 11:15 PDT (misses 333 at 09:00 and 222 at 11:00, catches 444 at 14:00)
		const lateFlight = makeAirportFlight({
			origin: 'JFK',
			destination: 'LAX',
			price: 220,
			arrivalTime: '2026-08-15T10:30:00'
		});
		const data = {
			primary: lateFlight,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: null,
			itineraries: [lateFlight]
		};

		const allEventsRes = selectFilteredFlight(data, comp, {
			arrivalBufferMinutes: 45,
			primaryHome: 'JFK'
		});
		expect(allEventsRes.isLate).toBe(true);
		expect(allEventsRes.missedEvents).toEqual(['333', '222']);

		// With only 444 active, 11:15 <= 14:00 → not late and no missed events
		const only444Res = selectFilteredFlight(data, comp, {
			activeEvents: ['444'],
			arrivalBufferMinutes: 45,
			primaryHome: 'JFK'
		});
		expect(only444Res.isLate).toBe(false);
		expect(only444Res.missedEvents).toEqual([]);
	});

	it('prefers primaryHome+in-time, then primaryHome+late, then any+in-time, then any+late', () => {
		const jfkLate = makeAirportFlight({
			origin: 'JFK',
			destination: 'LAX',
			price: 300,
			arrivalTime: '2026-08-15T12:00:00'
		});
		const ewrInTime = makeAirportFlight({
			origin: 'EWR',
			destination: 'LAX',
			price: 250,
			arrivalTime: '2026-08-14T20:00:00'
		});
		const data = {
			primary: jfkLate,
			cheaperAlt: null,
			cheaperFromAlt: ewrInTime,
			fallbackUrl: null,
			itineraries: [ewrInTime, jfkLate]
		};

		// primaryHome='JFK' prefers jfkLate over ewrInTime
		const res = selectFilteredFlight(data, comp, { primaryHome: 'JFK' });
		expect(res.primary?.flight.origin).toBe('JFK');
		expect(res.isLate).toBe(true);
		expect(res.cheaperFromAlt?.flight.origin).toBe('EWR');
	});
});

describe('fetchReturnFlights', () => {
	beforeEach(() => {
		vi.restoreAllMocks();
	});

	it('calls /api/flights as one-way (without returnDate) and passes non-USD currency & maxStops', async () => {
		const retFlight = makeFlightResult({
			origin: 'LAX',
			destination: 'DEN',
			departureTime: '2026-08-16T19:30:00',
			arrivalTime: '2026-08-16T22:45:00',
			price: 180,
			currency: 'EUR'
		});
		const fetchMock = vi
			.fn()
			.mockResolvedValue(makeFetchResponse([retFlight], 'https://flights.google.com/ret'));
		global.fetch = fetchMock;

		const res = await fetchReturnFlights('LAX', 'DEN', '2026-08-16', 'EUR', 1);

		const calledUrl = fetchMock.mock.calls[0][0] as string;
		expect(calledUrl).toContain('origin=LAX');
		expect(calledUrl).toContain('destination=DEN');
		expect(calledUrl).toContain('departDate=2026-08-16');
		expect(calledUrl).not.toContain('returnDate=');
		expect(calledUrl).toContain('currency=EUR');
		expect(calledUrl).toContain('maxStops=1');
		expect(res.flights).toEqual([retFlight]);
		expect(res.fallbackUrl).toBe('https://flights.google.com/ret');
		expect(res.roundTripFallbackUrl).toBeNull();
		expect(res.error).toBeNull();
	});

	it('forwards outboundDepartDate and skipCache and returns roundTripFallbackUrl when provided', async () => {
		const retFlight = makeFlightResult({ origin: 'GVA', destination: 'LTN', price: 140 });
		global.fetch = vi.fn().mockResolvedValue({
			ok: true,
			status: 200,
			json: async () => ({
				flights: [retFlight],
				fetchedAt: '2026-11-01T00:00:00Z',
				fallbackUrl: 'https://flights.google.com/ret-oneway',
				roundTripFallbackUrl: 'https://flights.google.com/ret-rt'
			})
		} as unknown as Response);

		const res = await fetchReturnFlights(
			'GVA',
			'LTN',
			'2026-12-20',
			'GBP',
			0,
			undefined,
			'2026-12-18',
			true
		);
		const calledUrl = (global.fetch as ReturnType<typeof vi.fn>).mock.calls[0][0] as string;
		expect(calledUrl).toContain('outboundDepartDate=2026-12-18');
		expect(calledUrl).toContain('nocache=1');
		expect(res.roundTripFallbackUrl).toBe('https://flights.google.com/ret-rt');
		expect(res.error).toBeNull();
	});

	it('preserves fallbackUrl and returns error message on HTTP error and null error on abort', async () => {
		global.fetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 503,
			json: async () => ({
				fallbackUrl: 'https://flights.google.com/fallback',
				roundTripFallbackUrl: 'https://flights.google.com/fallback-rt'
			})
		} as unknown as Response);

		const errRes = await fetchReturnFlights('LAX', 'DEN', '2026-08-16');
		expect(errRes).toEqual({
			flights: [],
			fallbackUrl: 'https://flights.google.com/fallback',
			roundTripFallbackUrl: 'https://flights.google.com/fallback-rt',
			pricingMode: 'one-way',
			error: 'Return flight times are temporarily unavailable.'
		});

		const controller = new AbortController();
		controller.abort();
		const abortRes = await fetchReturnFlights(
			'LAX',
			'DEN',
			'2026-08-16',
			'USD',
			null,
			controller.signal
		);
		expect(abortRes).toEqual({
			flights: [],
			fallbackUrl: null,
			roundTripFallbackUrl: null,
			pricingMode: 'one-way',
			error: null
		});
	});
});

describe('lost connection', () => {
	const MINUTE = 60_000;
	const flight = makeFlightResult({ origin: 'DEN', destination: 'LAX', price: 199 });
	const comp = makeEnrichedCompetition({ latitude_degrees: 34, longitude_degrees: -118 });
	const lost = () => Promise.reject(new TypeError('Failed to fetch'));
	const answered = () => Promise.resolve(makeFetchResponse([flight], 'https://google/flights'));
	/** Single flight lookups, without the batch and the checks whether the server answers. */
	let flightRequests: string[];

	beforeEach(() => {
		vi.restoreAllMocks();
		vi.useFakeTimers();
		vi.stubGlobal('window', new EventTarget());
		flightRequests = [];
		(findNearestAirports as ReturnType<typeof vi.fn>).mockReturnValue([
			{ airport: { iata: 'LAX', name: 'LAX', city: 'LA', country: 'US' }, distanceKm: 50 }
		]);
	});

	afterEach(async () => {
		await vi.advanceTimersByTimeAsync(5000);
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	const nothingCached = async () => new Response(JSON.stringify({ answers: [] }));

	function mockFlights(
		flights: () => Promise<Response>,
		health = answered,
		batch: () => Promise<Response> = nothingCached
	) {
		global.fetch = vi.fn((url) => {
			if (url === '/api/health') return health();
			if (url === '/api/flights/cached') return batch();
			flightRequests.push(String(url));
			return flights();
		});
	}

	function search(count: number, signal?: AbortSignal) {
		const comps = Array.from({ length: count }, (_, i) => ({ ...comp, id: `Comp${i}` }));
		const events: string[] = [];
		const result = fetchFlightsForCompetitions(
			comps,
			['DEN'],
			new Map(comps.map((c) => [c.id, 2000])),
			500,
			vi.fn(),
			1,
			undefined,
			false,
			(e) => events.push(e.kind),
			signal
		);
		return { result, events };
	}

	it('a search waits out a one-minute drop and still prices every competition', async () => {
		let online = false;
		const request = () => (online ? answered() : lost());
		mockFlights(request, request, () => (online ? nothingCached() : lost()));
		const { result, events } = search(8);
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(events).toEqual(Array(5).fill('start'));
		expect(flightRequests).toHaveLength(5);

		online = true;
		await vi.advanceTimersByTimeAsync(5000);
		const flights = await result;
		expect(flights.size).toBe(8);
		for (const f of flights.values()) {
			expect(f.primary?.flight.price).toBe(199);
			expect(f.failedAirports).toBeUndefined();
		}
		expect(events).not.toContain('error');
	});

	it('a search repeats a request whose answer was cut off halfway', async () => {
		const cutOff = () =>
			Promise.resolve({ ok: true, status: 200, json: lost } as unknown as Response);
		mockFlights(vi.fn(answered).mockImplementationOnce(cutOff));
		const { result } = search(1);
		await vi.advanceTimersByTimeAsync(0);
		expect((await result).get('Comp0')?.primary?.flight.price).toBe(199);
		expect(flightRequests).toHaveLength(2);
		expect(flightRequests[1]).toBe(flightRequests[0]);
	});

	it('a search cancels at once while waiting, without reporting failed routes', async () => {
		mockFlights(lost, lost);
		const controller = new AbortController();
		const { result, events } = search(8, controller.signal);
		await vi.advanceTimersByTimeAsync(4500);
		controller.abort();
		expect((await result).size).toBe(0);
		expect(events).toEqual(Array(5).fill('start'));
		const sent = vi.mocked(global.fetch).mock.calls.length;
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(global.fetch).toHaveBeenCalledTimes(sent);
	});

	it.each([502, 503])(
		'a search still reports HTTP %i at once, without a repeat',
		async (status) => {
			mockFlights(() =>
				Promise.resolve({ ok: false, status, json: async () => ({}) } as unknown as Response)
			);
			const { result, events } = search(1);
			await vi.advanceTimersByTimeAsync(0);
			expect((await result).get('Comp0')?.failedAirports).toHaveLength(1);
			expect(events).toEqual(['start', 'error']);
			expect(flightRequests).toHaveLength(1);
		}
	);

	it('a drop does not use up a 429 retry', async () => {
		const busy = () =>
			Promise.resolve({
				ok: false,
				status: 429,
				headers: new Headers({ 'Retry-After': '1' }),
				json: async () => ({})
			} as unknown as Response);
		mockFlights(
			vi
				.fn(answered)
				.mockImplementationOnce(busy)
				.mockImplementationOnce(lost)
				.mockImplementationOnce(busy)
		);
		const { result } = search(1);
		await vi.advanceTimersByTimeAsync(2000);
		expect((await result).get('Comp0')?.primary?.flight.price).toBe(199);
	});

	it('a card refresh, a retry and return flights fail at once and send nothing twice', async () => {
		mockFlights(lost);
		const existing: CompFlightData = {
			primary: null,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: null,
			failedAirports: [{ origin: 'DEN', destination: 'LAX', fallbackUrl: null, daysBefore: [1] }]
		};
		const refreshed = await searchFlightsForComp(comp, ['DEN'], 1, true);
		const retried = await retryFailedAirportsForComp(comp, existing, ['DEN']);
		const returns = await fetchReturnFlights('LAX', 'DEN', '2025-08-17');

		expect(refreshed.failedAirports).toHaveLength(1);
		expect(retried.failedAirports).toHaveLength(1);
		expect(returns.error).toBe('Return flight times are temporarily unavailable.');
		expect(global.fetch).toHaveBeenCalledTimes(3);
	});
});

describe('filterCatchableReturnFlights', () => {
	it('keeps flights departing at or after cutoffLocal + departureBufferMinutes and drops empty departureTime', () => {
		const flights = [
			makeFlightResult({ departureTime: '', price: 100 }),
			makeFlightResult({ departureTime: '2026-08-16T17:59:00', price: 150 }),
			makeFlightResult({ departureTime: '2026-08-16T18:00:00', price: 200 }),
			makeFlightResult({ departureTime: '2026-08-16T19:45:00', price: 220 }),
			makeFlightResult({ departureTime: '2026-08-17T07:00:00', price: 250 })
		];

		// cutoff 16:00 + default 120m = 18:00
		const catchable = filterCatchableReturnFlights(flights, '2026-08-16T16:00:00');
		expect(catchable.map((f) => f.price)).toEqual([200, 220, 250]);

		// custom 90m buffer: cutoff 16:00 + 90m = 17:30
		const catchable90 = filterCatchableReturnFlights(flights, '2026-08-16T16:00:00', 90);
		expect(catchable90.map((f) => f.price)).toEqual([150, 200, 220, 250]);
	});
});

describe('allowSameDayArrival', () => {
	const makeWcif = (scheduleStartTime: string, scheduleEndTime: string, venueTimezone: string) => ({
		onTheSpotRegistration: false,
		competitorLimit: 100,
		competitorCount: 50,
		registrationStatus: 'open' as const,
		scheduleStartTime,
		scheduleEndTime,
		venueTimezone
	});

	beforeEach(() => {
		vi.restoreAllMocks();
		(findNearestAirports as ReturnType<typeof vi.fn>).mockReturnValue([
			{
				airport: {
					iata: 'CDG',
					name: 'Charles de Gaulle',
					latitude: 49.0,
					longitude: 2.5,
					city: 'Paris',
					country: 'FR'
				},
				distanceKm: 25
			}
		]);
	});

	it('does not probe comp.start_date (daysBefore=0) when allowSameDayArrival is false/omitted', async () => {
		const probedDates: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			probedDates.push(departDate);
			return Promise.resolve(
				makeFetchResponse([
					makeFlightResult({
						origin: 'LHR',
						destination: 'CDG',
						price: 120,
						arrivalTime: `${departDate}T18:00:00`
					})
				])
			);
		});

		const comp = makeEnrichedCompetition({
			start_date: '2026-08-15',
			end_date: '2026-08-16',
			wcif: makeWcif('2026-08-15T10:00:00Z', '2026-08-16T16:00:00Z', 'Europe/Paris')
		});

		const res = await searchFlightsForComp(comp, ['LHR'], 1);
		expect(probedDates).not.toContain('2026-08-15');
		expect(probedDates).toContain('2026-08-14');
		expect(res.primary?.daysBefore).toBe(1);
	});

	it('probes daysBefore=0 first and selects an in-time morning arrival without widening to day 1 in Mode A', async () => {
		const probedDates: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			probedDates.push(departDate);
			return Promise.resolve(
				makeFetchResponse([
					makeFlightResult({
						origin: 'LHR',
						destination: 'CDG',
						price: 95,
						departureTime: `${departDate}T06:30:00`,
						arrivalTime: `${departDate}T08:45:00`
					})
				])
			);
		});

		// Venue starts at 10:30 UTC = 12:30 Europe/Paris; 08:45 + 90m buffer = 10:15 <= 12:30
		const comp = makeEnrichedCompetition({
			start_date: '2026-08-15',
			end_date: '2026-08-16',
			wcif: makeWcif('2026-08-15T10:30:00Z', '2026-08-16T16:00:00Z', 'Europe/Paris')
		});

		const res = await searchFlightsForComp(
			comp,
			['LHR'],
			1,
			false,
			undefined,
			undefined,
			undefined,
			{
				allowSameDayArrival: true,
				arrivalBufferMinutes: 90
			}
		);

		expect(probedDates).toEqual(['2026-08-15']);
		expect(res.primary?.daysBefore).toBe(0);
		expect(res.primary?.flight.price).toBe(95);
	});

	it('widens from daysBefore=0 to daysBefore=1 in Mode A when same-day arrival exceeds arrivalBufferMinutes', async () => {
		const probedDates: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const departDate = parsed.searchParams.get('departDate')!;
			probedDates.push(departDate);
			// Day-0 lands 09:30 (+ 90m = 11:00 > 10:00 Paris start); day-1 lands 19:00 previous evening
			const arrival = departDate === '2026-08-15' ? '2026-08-15T09:30:00' : '2026-08-14T19:00:00';
			const price = departDate === '2026-08-15' ? 80 : 140;
			return Promise.resolve(
				makeFetchResponse([
					makeFlightResult({
						origin: 'LHR',
						destination: 'CDG',
						price,
						arrivalTime: arrival
					})
				])
			);
		});

		// 08:00Z = 10:00 Europe/Paris
		const comp = makeEnrichedCompetition({
			start_date: '2026-08-15',
			end_date: '2026-08-16',
			wcif: makeWcif('2026-08-15T08:00:00Z', '2026-08-16T16:00:00Z', 'Europe/Paris')
		});

		const res = await searchFlightsForComp(
			comp,
			['LHR'],
			1,
			false,
			undefined,
			undefined,
			undefined,
			{
				allowSameDayArrival: true,
				arrivalBufferMinutes: 90
			}
		);

		expect(probedDates).toEqual(['2026-08-15', '2026-08-14']);
		expect(res.primary?.daysBefore).toBe(1);
		expect(res.primary?.flight.price).toBe(140);
	});

	it('does not poison noInventory for daysBefore=1 when a same-day round-trip (daysBefore=0) returns empty', async () => {
		(findNearestAirports as ReturnType<typeof vi.fn>).mockReturnValue([
			{
				airport: {
					iata: 'ZAG',
					name: 'Zagreb',
					latitude: 45.74,
					longitude: 16.07,
					city: 'Zagreb',
					country: 'HR'
				},
				distanceKm: 10
			},
			{
				airport: {
					iata: 'LJU',
					name: 'Ljubljana',
					latitude: 46.22,
					longitude: 14.46,
					city: 'Ljubljana',
					country: 'SI'
				},
				distanceKm: 126
			}
		]);

		const probedRoutes: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const dest = parsed.searchParams.get('destination')!;
			const departDate = parsed.searchParams.get('departDate')!;
			const returnDate = parsed.searchParams.get('returnDate')!;
			probedRoutes.push(`${dest}:${departDate}:${returnDate}`);

			// No same-day round-trip flights on 2027-01-06 -> 2027-01-06 for ZAG,
			// but Ryanair flies STN->ZAG the day before (2027-01-05 -> 2027-01-06) for $108.
			if (dest === 'ZAG' && departDate === '2027-01-05' && returnDate === '2027-01-06') {
				return Promise.resolve(
					makeFetchResponse([
						makeFlightResult({
							origin: 'STN',
							destination: 'ZAG',
							airline: 'Ryanair',
							stops: 0,
							price: 108,
							departureTime: '2027-01-05T10:05:00',
							arrivalTime: '2027-01-05T13:20:00'
						})
					])
				);
			}
			if (dest === 'LJU' && departDate === '2027-01-05') {
				return Promise.resolve(
					makeFetchResponse([
						makeFlightResult({
							origin: 'STN',
							destination: 'LJU',
							airline: 'KLM',
							stops: 1,
							price: 294,
							departureTime: '2027-01-05T06:30:00',
							arrivalTime: '2027-01-05T12:20:00'
						})
					])
				);
			}
			return Promise.resolve(makeFetchResponse([]));
		});

		// Venue ends 15:00 CET (14:00Z) so allowSameDayReturn picks returnDate = 2027-01-06.
		const comp = makeEnrichedCompetition({
			start_date: '2027-01-06',
			end_date: '2027-01-06',
			wcif: makeWcif('2027-01-06T08:00:00Z', '2027-01-06T14:00:00Z', 'Europe/Belgrade')
		});

		const res = await searchFlightsForComp(
			comp,
			['STN'],
			1,
			false,
			undefined,
			undefined,
			undefined,
			{
				allowSameDayArrival: true,
				allowSameDayReturn: true,
				arrivalBufferMinutes: 90,
				departureBufferMinutes: 120
			}
		);

		expect(probedRoutes).toContain('ZAG:2027-01-06:2027-01-06');
		expect(probedRoutes).toContain('ZAG:2027-01-05:2027-01-06');
		expect(res.primary?.daysBefore).toBe(1);
		expect(res.primary?.flight.destination).toBe('ZAG');
		expect(res.primary?.flight.price).toBe(108);
	});
});

describe('failedAirports reporting', () => {
	const wcif = {
		onTheSpotRegistration: false,
		competitorLimit: 90,
		competitorCount: 40,
		registrationStatus: 'open' as const,
		scheduleStartTime: '2027-01-02T14:00:00Z',
		scheduleEndTime: '2027-01-03T22:00:00Z',
		venueTimezone: 'America/Chicago'
	};

	beforeEach(() => {
		vi.restoreAllMocks();
		(findNearestAirports as ReturnType<typeof vi.fn>).mockReturnValue([
			{
				airport: {
					iata: 'MSP',
					name: 'Minneapolis-Saint Paul',
					latitude: 44.88,
					longitude: -93.22,
					city: 'Minneapolis',
					country: 'US'
				},
				distanceKm: 15
			},
			{
				airport: {
					iata: 'EAU',
					name: 'Chippewa Valley Regional',
					latitude: 44.87,
					longitude: -91.48,
					city: 'Eau Claire',
					country: 'US'
				},
				distanceKm: 135
			}
		]);
	});

	it('records closer errored airports in failedAirports when routing to a farther airport', async () => {
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const dest = parsed.searchParams.get('destination')!;
			if (dest === 'MSP') {
				return Promise.resolve({
					ok: false,
					status: 503,
					json: async () => ({ fallbackUrl: 'https://flights.google.com/den-msp' })
				} as unknown as Response);
			}
			if (dest === 'EAU') {
				return Promise.resolve(
					makeFetchResponse([
						makeFlightResult({
							origin: 'DEN',
							destination: 'EAU',
							price: 639,
							departureTime: '2027-01-01T20:57:00',
							arrivalTime: '2027-01-02T08:00:00'
						})
					])
				);
			}
			return Promise.resolve(makeFetchResponse([]));
		});

		const comp = makeEnrichedCompetition({
			start_date: '2027-01-02',
			end_date: '2027-01-03',
			wcif
		});

		const res = await searchFlightsForComp(comp, ['DEN'], 1);
		expect(res.primary?.flight.destination).toBe('EAU');
		expect(res.nearestAirportIata).toBe('MSP');
		expect(res.failedAirports).toEqual([
			{
				origin: 'DEN',
				destination: 'MSP',
				fallbackUrl: 'https://flights.google.com/den-msp',
				daysBefore: [1]
			}
		]);
	});

	it('omits an airport from failedAirports if another probed day succeeded for the same route', async () => {
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			const dest = parsed.searchParams.get('destination')!;
			const depart = parsed.searchParams.get('departDate')!;
			if (dest === 'MSP' && depart === '2027-01-01') {
				return Promise.resolve({
					ok: false,
					status: 503,
					json: async () => ({ fallbackUrl: 'https://flights.google.com/den-msp-d1' })
				} as unknown as Response);
			}
			if (dest === 'MSP' && depart === '2026-12-31') {
				return Promise.resolve(
					makeFetchResponse([
						makeFlightResult({
							origin: 'DEN',
							destination: 'MSP',
							price: 201,
							departureTime: '2026-12-31T10:00:00',
							arrivalTime: '2026-12-31T13:30:00'
						})
					])
				);
			}
			return Promise.resolve(makeFetchResponse([]));
		});

		const comp = makeEnrichedCompetition({
			start_date: '2027-01-02',
			end_date: '2027-01-03',
			wcif
		});

		const res = await searchFlightsForComp(comp, ['DEN'], 2);
		expect(res.primary?.flight.destination).toBe('MSP');
		expect(res.failedAirports).toBeUndefined();
	});
});

describe('retryFailedAirportsForComp', () => {
	const wcif = {
		onTheSpotRegistration: false,
		competitorLimit: 90,
		competitorCount: 40,
		registrationStatus: 'open' as const,
		scheduleStartTime: '2027-01-02T14:00:00Z',
		scheduleEndTime: '2027-01-03T22:00:00Z',
		venueTimezone: 'America/Chicago'
	};
	const comp = makeEnrichedCompetition({
		start_date: '2027-01-02',
		end_date: '2027-01-03',
		wcif
	});

	beforeEach(() => {
		vi.restoreAllMocks();
		(findNearestAirports as ReturnType<typeof vi.fn>).mockReturnValue([
			{
				airport: {
					iata: 'MSP',
					name: 'Minneapolis-Saint Paul',
					latitude: 44.88,
					longitude: -93.22,
					city: 'Minneapolis',
					country: 'US'
				},
				distanceKm: 15
			},
			{
				airport: {
					iata: 'EAU',
					name: 'Chippewa Valley Regional',
					latitude: 44.87,
					longitude: -91.48,
					city: 'Eau Claire',
					country: 'US'
				},
				distanceKm: 135
			}
		]);
	});

	function makeEauFlight() {
		return {
			flight: makeFlightResult({
				origin: 'DEN',
				destination: 'EAU',
				price: 639,
				departureTime: '2027-01-01T20:57:00',
				arrivalTime: '2027-01-02T08:00:00'
			}),
			fetchedAt: '2027-01-01T00:00:00Z',
			fallbackUrl: 'https://flights.google.com/den-eau',
			daysBefore: 1
		};
	}

	it('retries only failed MSP (not EAU), promotes MSP to primary, and keeps EAU in itineraries', async () => {
		const requestedDests: string[] = [];
		global.fetch = vi.fn().mockImplementation((url: string) => {
			const parsed = new URL(url, 'http://localhost');
			requestedDests.push(parsed.searchParams.get('destination')!);
			expect(parsed.searchParams.get('nocache')).toBe('1');
			return Promise.resolve(
				makeFetchResponse([
					makeFlightResult({
						origin: 'DEN',
						destination: 'MSP',
						airline: 'Frontier',
						price: 201,
						departureTime: '2027-01-01T21:40:00',
						arrivalTime: '2027-01-02T01:00:00'
					})
				])
			);
		});

		const eau = makeEauFlight();
		const existing: CompFlightData = {
			primary: eau,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: eau.fallbackUrl,
			nearestAirportIata: 'MSP',
			failedAirports: [
				{
					origin: 'DEN',
					destination: 'MSP',
					fallbackUrl: 'https://flights.google.com/den-msp',
					daysBefore: [1]
				}
			],
			itineraries: [eau],
			returnDateUsed: '2027-01-03',
			currency: 'USD'
		};

		const merged = await retryFailedAirportsForComp(comp, existing, ['DEN']);
		expect(requestedDests).toEqual(['MSP']);
		expect(merged.primary?.flight.destination).toBe('MSP');
		expect(merged.primary?.flight.price).toBe(201);
		expect(merged.nearestAirportIata).toBeUndefined();
		expect(merged.failedAirports).toBeUndefined();
		expect(merged.itineraries?.map((i) => i.flight.destination)).toEqual(['MSP', 'EAU']);
	});

	it('preserves existing EAU flight and keeps MSP in failedAirports when MSP still fails', async () => {
		global.fetch = vi.fn().mockResolvedValue({
			ok: false,
			status: 503,
			json: async () => ({ fallbackUrl: 'https://flights.google.com/den-msp-retry' })
		} as unknown as Response);

		const eau = makeEauFlight();
		const existing: CompFlightData = {
			primary: eau,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: eau.fallbackUrl,
			nearestAirportIata: 'MSP',
			failedAirports: [
				{
					origin: 'DEN',
					destination: 'MSP',
					fallbackUrl: 'https://flights.google.com/den-msp',
					daysBefore: [1]
				}
			],
			itineraries: [eau],
			returnDateUsed: '2027-01-03',
			currency: 'USD'
		};

		const merged = await retryFailedAirportsForComp(comp, existing, ['DEN']);
		expect(merged.primary?.flight.destination).toBe('EAU');
		expect(merged.primary?.flight.price).toBe(639);
		expect(merged.failedAirports).toEqual([
			{
				origin: 'DEN',
				destination: 'MSP',
				fallbackUrl: 'https://flights.google.com/den-msp-retry',
				daysBefore: [1]
			}
		]);
	});

	it('clears MSP from failedAirports if retry confirms empty inventory while keeping EAU', async () => {
		global.fetch = vi.fn().mockResolvedValue(makeFetchResponse([]));

		const eau = makeEauFlight();
		const existing: CompFlightData = {
			primary: eau,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: eau.fallbackUrl,
			nearestAirportIata: 'MSP',
			failedAirports: [
				{
					origin: 'DEN',
					destination: 'MSP',
					fallbackUrl: 'https://flights.google.com/den-msp',
					daysBefore: [1]
				},
				{
					origin: 'DEN',
					destination: 'RST',
					fallbackUrl: 'https://flights.google.com/den-rst',
					daysBefore: [1]
				}
			],
			itineraries: [eau],
			returnDateUsed: '2027-01-03',
			currency: 'USD'
		};

		const merged = await retryFailedAirportsForComp(comp, existing, ['DEN'], {
			probes: [existing.failedAirports![0]]
		});
		expect(global.fetch).toHaveBeenCalledTimes(1);
		expect(merged.primary?.flight.destination).toBe('EAU');
		// Retried MSP confirmed empty so removed; untouched RST stays in failedAirports
		expect(merged.failedAirports).toEqual([existing.failedAirports![1]]);
	});

	it('returns existing untouched without fetching if AbortSignal is already aborted', async () => {
		global.fetch = vi.fn();
		const eau = makeEauFlight();
		const existing: CompFlightData = {
			primary: eau,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: eau.fallbackUrl,
			failedAirports: [
				{
					origin: 'DEN',
					destination: 'MSP',
					fallbackUrl: 'https://flights.google.com/den-msp',
					daysBefore: [1]
				}
			],
			itineraries: [eau],
			returnDateUsed: '2027-01-03',
			currency: 'USD'
		};

		const ac = new AbortController();
		ac.abort();
		const merged = await retryFailedAirportsForComp(comp, existing, ['DEN'], {
			signal: ac.signal
		});
		expect(global.fetch).not.toHaveBeenCalled();
		expect(merged).toBe(existing);
	});
});

describe('paired round-trip return flights & segment hydration', () => {
	it('passes serialized outboundSegments and returns round-trip-total pricingMode', async () => {
		let requestedUrl = '';
		global.fetch = vi.fn().mockImplementation((url: string) => {
			requestedUrl = url;
			return Promise.resolve({
				ok: true,
				json: async () => ({
					flights: [
						makeFlightResult({
							origin: 'DAY',
							destination: 'COS',
							price: 586,
							departureTime: '2026-12-21T05:40:00',
							arrivalTime: '2026-12-21T10:56:00'
						})
					],
					fallbackUrl: 'https://flights.google.com/ret-ow',
					roundTripFallbackUrl: 'https://flights.google.com/ret-rt',
					pricingMode: 'round-trip-total'
				})
			} as unknown as Response);
		});

		const segments = [
			{ from: 'COS', to: 'DEN', date: '2026-12-19', airline: 'UA', flightNumber: '4642' },
			{ from: 'DEN', to: 'DAY', date: '2026-12-19', airline: 'UA', flightNumber: '1234' }
		];
		const res = await fetchReturnFlights(
			'DAY',
			'COS',
			'2026-12-21',
			'USD',
			null,
			undefined,
			'2026-12-19',
			false,
			segments
		);

		const parsed = new URL(requestedUrl, 'http://localhost');
		expect(parsed.searchParams.get('outboundDepartDate')).toBe('2026-12-19');
		expect(parsed.searchParams.get('outboundSegments')).toBe(
			'COS.DEN.2026-12-19.UA.4642,DEN.DAY.2026-12-19.UA.1234'
		);
		expect(res.pricingMode).toBe('round-trip-total');
		expect(res.flights[0].price).toBe(586);
	});

	it('resolveOutboundSegments re-fetches round-trip outbound to hydrate legacy flights without segments', async () => {
		const target = makeFlightResult({
			origin: 'COS',
			destination: 'DAY',
			airline: 'United',
			stops: 1,
			price: 589,
			departureTime: '2026-12-19T15:12:00',
			arrivalTime: '2026-12-19T22:39:00'
		});
		const hydratedSegs = [
			{ from: 'COS', to: 'DEN', date: '2026-12-19', airline: 'UA', flightNumber: '4642' },
			{ from: 'DEN', to: 'DAY', date: '2026-12-19', airline: 'UA', flightNumber: '1234' }
		];

		global.fetch = vi.fn().mockResolvedValue(
			makeFetchResponse([
				{
					...target,
					price: 586,
					segments: hydratedSegs
				}
			])
		);

		const resolved = await resolveOutboundSegments(target, '2026-12-19', '2026-12-21');
		expect(resolved.segments).toEqual(hydratedSegs);
	});
});

describe('departure days that are over', () => {
	const nearby = ['MSP', 'EAU'].map((iata, i) => ({
		airport: { iata, name: iata, latitude: 44.9, longitude: -93, city: iata, country: 'US' },
		distanceKm: 15 + i
	}));
	const comp = makeEnrichedCompetition({ start_date: '2026-12-26', end_date: '2026-12-27' });
	const linkFor = (params: URLSearchParams) =>
		`https://flights.google.com/${params.get('origin')}-${params.get('destination')}-${params.get('departDate')}`;

	let requested: URLSearchParams[];
	/** Arrival time for a departure date, or null for "no flights". */
	let arrival: (departDate: string) => string | null;
	const requestedDays = () => [...new Set(requested.map((p) => p.get('departDate')))];

	beforeEach(() => {
		(findNearestAirports as ReturnType<typeof vi.fn>).mockReturnValue(nearby);
		requested = [];
		arrival = () => null;
		global.fetch = vi.fn().mockImplementation(async (url: string) => {
			const params = new URL(url, 'http://localhost').searchParams;
			requested.push(params);
			const arrivalTime = arrival(params.get('departDate')!);
			const flight = makeFlightResult({
				origin: params.get('origin')!,
				destination: params.get('destination')!,
				arrivalTime: arrivalTime ?? ''
			});
			return makeFetchResponse(arrivalTime ? [flight] : [], linkFor(params));
		});
	});

	it('counts a day as over only when it has ended in UTC-12', () => {
		vi.setSystemTime('2026-12-25T11:59:59Z');
		expect(isDayOverEverywhere('2026-12-24')).toBe(false);
		vi.setSystemTime('2026-12-25T12:00:00Z');
		expect(isDayOverEverywhere('2026-12-24')).toBe(true);
		expect(isDayOverEverywhere('2026-12-25')).toBe(false);
	});

	it.each([
		['2026-12-25T11:59:59Z', ['2026-12-25', '2026-12-24']],
		['2026-12-25T12:00:00Z', ['2026-12-25']]
	])('at %s searches %j of the 3 days before, and progress reaches the end', async (now, days) => {
		vi.setSystemTime(now);
		arrival = (departDate) => `${departDate}T15:00:00`;
		const progress: number[][] = [];
		const res = await searchFlightsForComp(comp, ['DEN'], 3, false, (...p) => progress.push(p));

		expect(requestedDays()).toEqual(days);
		expect(res.primary).not.toBeNull();
		expect(progress.slice(0, days.length)).toEqual(days.map((_, i) => [i + 1, 3]));
		expect(progress.at(-1)).toEqual([3, 3]);
	});

	it('widens a late day-before search only to days that are not over', async () => {
		vi.setSystemTime('2026-12-24T18:00:00Z');
		arrival = () => '2026-12-26T23:00:00';
		const res = await searchFlightsForComp(comp, ['DEN'], 1);

		expect(requestedDays()).toEqual(['2026-12-25', '2026-12-24']);
		expect(res.primary?.flight.arrivalTime).toBe('2026-12-26T23:00:00');
	});

	it.each([1, 3])(
		'searches only the start date for same-day arrival today (%i days before)',
		async (maxDays) => {
			vi.setSystemTime('2026-12-26T18:00:00Z');
			arrival = () => '2026-12-26T23:00:00';
			const res = await searchFlightsForComp(
				comp,
				['DEN', 'COS'],
				maxDays,
				false,
				undefined,
				undefined,
				undefined,
				{ allowSameDayArrival: true }
			);

			expect(requested).toHaveLength(4);
			expect(requestedDays()).toEqual(['2026-12-26']);
			expect(res.primary?.daysBefore).toBe(0);
		}
	);

	it.each([1, 3])(
		'makes one lookup for the Google Flights link when every day is over (%i days before)',
		async (maxDays) => {
			vi.setSystemTime('2026-12-26T18:00:00Z');
			const progress: number[][] = [];
			const res = await searchFlightsForComp(comp, ['DEN', 'COS'], maxDays, false, (...p) =>
				progress.push(p)
			);

			expect(requested).toHaveLength(1);
			expect(res.primary).toBeNull();
			expect(res.fallbackUrl).toBe('https://flights.google.com/DEN-MSP-2026-12-25');
			expect(progress.at(-1)).toEqual(maxDays === 1 ? undefined : [3, 3]);
		}
	);

	it('retries failed routes only for days that are not over, and drops the rest', async () => {
		vi.setSystemTime('2026-12-25T18:00:00Z');
		const failed = (destination: string, daysBefore: number[]) => ({
			origin: 'DEN',
			destination,
			fallbackUrl: null,
			daysBefore
		});
		const existing: CompFlightData = {
			primary: null,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: 'https://flights.google.com/kept',
			failedAirports: [failed('MSP', [1, 2, 3]), failed('EAU', [2, 3])]
		};
		const merged = await retryFailedAirportsForComp(comp, existing, ['DEN']);

		expect(requested.map(linkFor)).toEqual(['https://flights.google.com/DEN-MSP-2026-12-25']);
		expect(merged.failedAirports).toBeUndefined();
		expect(merged.fallbackUrl).toBe('https://flights.google.com/kept');
	});
});
