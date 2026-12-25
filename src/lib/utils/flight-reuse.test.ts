import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CompFlightData } from '$lib/types';
import type { EnrichedCompetition, EnrichedWCIF } from '$lib/server/wca/types';
import { makeEnrichedCompetition, makeFlightResult } from '$lib/test-utils/fixtures';
import {
	fetchFlightsForCompetitions,
	getFlightSearchKey,
	needsFlightSearch,
	retryFailedAirportsForComp,
	searchFlightsForComp,
	type FlightSearchOptions
} from './flight-search';
import { EMPTY_ROUTE_TTL_MS, FARE_TTL_MS } from './flight-ttl';

vi.mock('./airport-lookup', () => ({
	findNearestAirports: () =>
		['ORD', 'MDW'].map((iata, i) => ({ airport: { iata }, distanceKm: 20 + i }))
}));

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-08-01T12:00:00Z');
const ago = (ms: number) => new Date(NOW - ms).toISOString();

// 333 opens the competition; 444 starts later and finishes earlier than 333's final.
const event = (eventId: string, start: string, end: string) => ({
	eventId,
	round1StartTime: start,
	firstStartTime: start,
	lastEndTime: end,
	rounds: []
});
const wcif = {
	registrationStatus: 'open',
	scheduleStartTime: '2026-08-15T09:00:00Z',
	scheduleEndTime: '2026-08-16T17:00:00Z',
	venueTimezone: 'UTC',
	eventSchedules: {
		'333': event('333', '2026-08-15T09:00:00Z', '2026-08-16T17:00:00Z'),
		'222': event('222', '2026-08-15T11:00:00Z', '2026-08-16T15:00:00Z'),
		'444': event('444', '2026-08-15T14:00:00Z', '2026-08-15T16:00:00Z')
	}
} as unknown as EnrichedWCIF;

const comp = (overrides: { wcif?: EnrichedWCIF | null } = {}) =>
	makeEnrichedCompetition({
		id: 'Comp',
		start_date: '2026-08-15',
		end_date: '2026-08-16',
		latitude_degrees: 41.88,
		longitude_degrees: -87.63,
		wcif,
		...overrides
	});

const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

/** Answers like the server: the same URL always gives the same flights. */
function stubServer(answer?: (p: URLSearchParams) => Partial<{ flights: []; fetchedAt: string }>) {
	const urls: string[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => {
			urls.push(url);
			const p = new URL(url, 'http://x').searchParams;
			const depart = p.get('departDate')!;
			const flights = Array.from({ length: 8 }, (_, i) => {
				// Lands between early that day and after the first events of the next one.
				// Later is cheaper, so the pick sits right at the latest arrival allowed.
				const hours = hash(`${url}#${i}`) % 32;
				return makeFlightResult({
					origin: p.get('origin')!,
					destination: p.get('destination')!,
					price: 500 - hours * 10,
					currency: p.get('currency') ?? 'USD',
					arrivalTime: new Date(Date.parse(depart + 'T08:00:00Z') + hours * HOUR)
						.toISOString()
						.slice(0, 19)
				});
			});
			return {
				ok: true,
				json: async () => ({ flights, fetchedAt: ago(HOUR), fallbackUrl: null, ...answer?.(p) })
			};
		})
	);
	return urls;
}

const DEFAULTS = {
	currency: 'USD',
	allowSameDayArrival: false,
	allowSameDayReturn: false,
	arrivalBufferMinutes: 90,
	departureBufferMinutes: 120,
	activeEvents: ['333', '222', '444'],
	leaveEarlyLocal: null as string | null
};
type Settings = typeof DEFAULTS;

const keyFor = (
	overrides: Partial<Settings> = {},
	{ c = comp(), homes = ['DEN'], days = 3 } = {}
) => getFlightSearchKey(c, homes, days, { ...DEFAULTS, ...overrides });

const search = (
	overrides: FlightSearchOptions = {},
	{ c = comp(), homes = ['DEN'], days = 3 } = {}
) =>
	searchFlightsForComp(c, homes, days, false, undefined, undefined, undefined, {
		...DEFAULTS,
		...overrides
	});

afterEach(() => vi.unstubAllGlobals());

describe('getFlightSearchKey', () => {
	it('gives the same key only to searches that request and pick the same flights', async () => {
		const byKey = new Map<string, string>();
		let runs = 0;
		const variants: Array<{ c: EnrichedCompetition; homes: string[]; days: number }> = [
			{ c: comp(), homes: ['DEN'], days: 1 },
			{ c: comp(), homes: ['DEN'], days: 3 },
			{ c: comp(), homes: ['DEN', 'COS'], days: 2 },
			{ c: comp({ wcif: null }), homes: ['DEN'], days: 2 }
		];
		for (const variant of variants)
			for (const allowSameDayArrival of [false, true])
				for (const [allowSameDayReturn, departureBufferMinutes] of [
					[false, 300],
					[true, 120],
					[true, 300]
				] as Array<[boolean, number]>)
					for (const arrivalBufferMinutes of [90, 240])
						for (const activeEvents of [['333', '222'], ['333'], ['444']])
							for (const leaveEarlyLocal of [null, '2026-08-15T18:00:00']) {
								const settings = {
									allowSameDayArrival,
									allowSameDayReturn,
									departureBufferMinutes,
									arrivalBufferMinutes,
									activeEvents,
									leaveEarlyLocal
								};
								const urls = stubServer();
								const result = await search(settings, variant);
								const outcome = JSON.stringify([urls, result]);
								const key = keyFor(settings, variant);
								expect(result.searchKey).toBe(key);
								expect(byKey.get(key) ?? outcome).toBe(outcome);
								byKey.set(key, outcome);
								runs++;
							}
		// Many of these settings have to share a key, or the check above proves nothing.
		expect(byKey.size).toBeLessThan(runs / 2);
	}, 30_000);

	it('changes with home airports, max days, currency and same-day arrival', () => {
		const keys = [
			keyFor(),
			keyFor({}, { homes: ['COS'] }),
			keyFor({}, { homes: ['DEN', 'COS'] }),
			keyFor({}, { days: 2 }),
			keyFor({ currency: 'EUR' }),
			keyFor({ allowSameDayArrival: true })
		];
		expect(new Set(keys).size).toBe(keys.length);
	});

	it('ignores the departure buffer until it moves the return date', () => {
		expect(keyFor({ departureBufferMinutes: 300 })).toBe(keyFor());
		const sameDay = { allowSameDayReturn: true };
		// 333 ends 17:00: 120 minutes later is still an evening flight home, 300 is not.
		expect(keyFor(sameDay)).not.toBe(keyFor());
		expect(keyFor({ ...sameDay, departureBufferMinutes: 180 })).toBe(keyFor(sameDay));
		expect(keyFor({ ...sameDay, departureBufferMinutes: 300 })).toBe(keyFor());
	});

	it('follows the arrival buffer only when the schedule is known', () => {
		expect(keyFor({ arrivalBufferMinutes: 60 })).not.toBe(keyFor());
		const c = comp({ wcif: null });
		expect(keyFor({ arrivalBufferMinutes: 60 }, { c })).toBe(keyFor({}, { c }));
	});

	it('changes when details arrive, and with event picks that move the start', () => {
		expect(keyFor({}, { c: comp({ wcif: null }) })).not.toBe(keyFor());
		expect(keyFor({ activeEvents: ['444'] })).not.toBe(keyFor());
		expect(keyFor({ activeEvents: ['333', '222'] })).toBe(keyFor());
	});
});

describe('needsFlightSearch', () => {
	const fares = (overrides: Partial<CompFlightData> = {}): CompFlightData => ({
		primary: null,
		cheaperAlt: null,
		cheaperFromAlt: null,
		fallbackUrl: null,
		searchKey: 'key',
		staleAt: NOW + 1,
		...overrides
	});

	it('keeps fares loaded with the same settings', () => {
		expect(needsFlightSearch(fares(), 'key', NOW)).toBe(false);
	});

	it('searches when fares are missing or loaded with other settings', () => {
		expect(needsFlightSearch(undefined, 'key', NOW)).toBe(true);
		expect(needsFlightSearch(fares(), 'other', NOW)).toBe(true);
		expect(needsFlightSearch(fares({ searchKey: undefined }), 'key', NOW)).toBe(true);
	});

	it('searches again once an answer has expired, or when its age is unknown', () => {
		expect(needsFlightSearch(fares({ staleAt: NOW }), 'key', NOW)).toBe(true);
		expect(needsFlightSearch(fares({ staleAt: undefined }), 'key', NOW)).toBe(true);
		expect(needsFlightSearch(fares({ staleAt: NaN }), 'key', NOW)).toBe(true);
	});

	it('searches again when some routes failed', () => {
		const failedAirports = [{ origin: 'DEN', destination: 'ORD', fallbackUrl: null }];
		expect(needsFlightSearch(fares({ failedAirports }), 'key', NOW)).toBe(true);
		expect(needsFlightSearch(fares({ failedAirports: [] }), 'key', NOW)).toBe(false);
	});

	it('expires fares when the oldest answer behind them leaves the server cache', async () => {
		stubServer();
		expect((await search()).staleAt).toBe(NOW - HOUR + FARE_TTL_MS);

		// One route on one day without flights, checked 90 minutes ago.
		stubServer((p) =>
			p.get('destination') === 'MDW' ? { flights: [], fetchedAt: ago(1.5 * HOUR) } : {}
		);
		expect((await search()).staleAt).toBe(NOW - 1.5 * HOUR + EMPTY_ROUTE_TTL_MS);

		stubServer(() => ({ flights: [], fetchedAt: ago(0) }));
		const none = await search();
		expect(none.primary).toBeNull();
		expect(needsFlightSearch(none, keyFor(), NOW + EMPTY_ROUTE_TTL_MS - 1)).toBe(false);
		expect(needsFlightSearch(none, keyFor(), NOW + EMPTY_ROUTE_TTL_MS)).toBe(true);
	});

	it('searches again after a retry merged recovered routes into older fares', async () => {
		stubServer();
		const loaded = await search();
		const merged = await retryFailedAirportsForComp(comp(), loaded, ['DEN'], {
			...DEFAULTS,
			probes: [{ origin: 'DEN', destination: 'ORD', fallbackUrl: null }]
		});
		expect(merged.failedAirports).toBeUndefined();
		expect(needsFlightSearch(merged, keyFor(), NOW)).toBe(true);
	});
});

describe('restarting a search', () => {
	const start = (signal: AbortSignal) =>
		fetchFlightsForCompetitions(
			[comp()],
			['DEN'],
			new Map(),
			300,
			() => {},
			1,
			undefined,
			false,
			undefined,
			signal,
			{ ...DEFAULTS, startDelayMs: 250 }
		);

	it('sends nothing for restarts replaced within the delay', async () => {
		vi.useFakeTimers();
		try {
			const urls = stubServer();
			for (let i = 0; i < 20; i++) {
				const controller = new AbortController();
				const run = start(controller.signal);
				await vi.advanceTimersByTimeAsync(16);
				controller.abort();
				expect((await run).size).toBe(0);
			}
			expect(urls).toEqual([]);

			const last = start(new AbortController().signal);
			await vi.advanceTimersByTimeAsync(250);
			expect((await last).size).toBe(1);
			expect(urls.length).toBeGreaterThan(0);
		} finally {
			vi.useRealTimers();
		}
	});
});
