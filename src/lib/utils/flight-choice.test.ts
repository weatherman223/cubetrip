import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlightResult } from '$lib/server/flights/types';
import type { EnrichedCompetition, EnrichedWCIF } from '$lib/server/wca/types';
import type { AirportFlight, CompFlightData } from '$lib/types';
import { makeEnrichedCompetition, makeFlightResult } from '$lib/test-utils/fixtures';
import {
	afterChoosingAgain,
	isChoiceOutdated,
	noteChoosingAgain,
	shouldChooseAgain,
	type Schedule
} from './flight-choice';
import { searchFlightsForComp, shiftDate } from './flight-search';

const DAY = '2025-08-15';

/** Details of a competition in UTC, with each event running for the hour it is given. */
function details(hours: Record<string, string>): EnrichedWCIF {
	const windows = Object.entries(hours).map(([id, start]) => {
		const time = `${start}:00:00Z`;
		const end = `${start}:59:00Z`;
		return [id, { round1StartTime: time, firstStartTime: time, lastEndTime: end }] as const;
	});
	const times = Object.values(hours).sort();
	return {
		onTheSpotRegistration: false,
		competitorLimit: 100,
		competitorCount: 20,
		registrationStatus: 'open',
		scheduleStartTime: `${times[0]}:00:00Z`,
		scheduleEndTime: `${times.at(-1)}:59:00Z`,
		venueTimezone: 'UTC',
		eventSchedules: Object.fromEntries(windows)
	} as EnrichedWCIF;
}

const morningAndClock = details({ '333': `${DAY}T09`, clock: `${DAY}T16` });
const comp = (overrides: Parameters<typeof makeEnrichedCompetition>[0] = {}) =>
	makeEnrichedCompetition({ start_date: DAY, end_date: DAY, wcif: morningAndClock, ...overrides });
const fare = (arrivalTime: string, price = 200): AirportFlight => ({
	flight: makeFlightResult({ arrivalTime, price }),
	fetchedAt: '2025-08-01T00:00:00Z',
	fallbackUrl: null,
	daysBefore: 1
});
const chosen = (overrides: Partial<CompFlightData> = {}): CompFlightData => ({
	primary: fare('2025-08-14T20:00:00'),
	cheaperAlt: null,
	cheaperFromAlt: null,
	fallbackUrl: null,
	returnDateUsed: '2025-08-16',
	decidingArrivals: { inTime: '2025-08-14T20:00:00', late: `${DAY}T10:00:00` },
	...overrides
});

describe('isChoiceOutdated', () => {
	const events = (...activeEvents: string[]) => ({ activeEvents, arrivalBufferMinutes: 90 });

	it('is false while every arrival counts as it did', () => {
		expect(isChoiceOutdated(chosen(), comp(), events('333', 'clock'))).toBe(false);
	});

	it('is true once a late arrival is in time, or the other way round', () => {
		// Landing at 10:00 misses 3x3x3 at 9:00 but not clock at 16:00.
		expect(isChoiceOutdated(chosen(), comp(), events('clock'))).toBe(true);
		const forClock = chosen({ decidingArrivals: { inTime: `${DAY}T10:00:00` } });
		expect(isChoiceOutdated(forClock, comp(), events('clock'))).toBe(false);
		expect(isChoiceOutdated(forClock, comp(), events('333', 'clock'))).toBe(true);
	});

	it('is false for other events if no arrival lies between their starts', () => {
		const late = chosen({ decidingArrivals: { late: `${DAY}T18:00:00` } });
		expect(isChoiceOutdated(late, comp(), events('clock'))).toBe(false);
	});

	it('notices details that arrive later, and only if they matter', () => {
		// Without details, landing on the first day counts as late.
		const early = chosen({ decidingArrivals: { late: `${DAY}T05:00:00` } });
		expect(isChoiceOutdated(early, comp({ wcif: null }), events('333'))).toBe(false);
		expect(isChoiceOutdated(early, comp(), events('333'))).toBe(true);
		const noon = chosen({ decidingArrivals: { late: `${DAY}T12:00:00` } });
		expect(isChoiceOutdated(noon, comp({ wcif: null }), events('333'))).toBe(false);
		expect(isChoiceOutdated(noon, comp(), events('333'))).toBe(false);
	});

	it('is true if the way back would be on another day', () => {
		const sameDay = { ...events('333'), allowSameDayReturn: true, departureBufferMinutes: 120 };
		expect(isChoiceOutdated(chosen(), comp(), sameDay)).toBe(true);
	});

	it('is no longer true once a search for it has started, until something changes again', () => {
		const data = chosen();
		const { wcif } = comp();
		expect(isChoiceOutdated(data, comp({ wcif }), events('clock'))).toBe(true);
		noteChoosingAgain(data);
		expect(isChoiceOutdated(data, comp({ wcif }), events('clock'))).toBe(false);

		expect(isChoiceOutdated(data, comp({ wcif }), events('333'))).toBe(false);
		expect(isChoiceOutdated(data, comp({ wcif }), events('clock'))).toBe(true);
		noteChoosingAgain(data);
		expect(isChoiceOutdated(data, comp({ wcif: { ...wcif! } }), events('clock'))).toBe(true);
	});

	it('is false for a result that does not say what it was chosen by', () => {
		const older = chosen({ decidingArrivals: undefined, returnDateUsed: undefined });
		expect(isChoiceOutdated(older, comp(), events('clock'))).toBe(false);
	});
});

describe('a new search when the choice is not outdated', () => {
	afterEach(() => vi.restoreAllMocks());

	/** The same pseudo-random number between 0 and 1 for the same text. */
	const roll = (text: string) => {
		let h = 2166136261;
		for (const c of text) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
		h = Math.imul(h ^ (h >>> 15), 2246822507);
		return ((h ^ (h >>> 13)) >>> 0) / 2 ** 32;
	};

	/** Fares for one route and day, cheapest first. Many land around the start of the events. */
	const fares = (seed: string, origin: string, destination: string, date: string) => {
		const key = `${seed}${origin}${destination}${date}`;
		if (roll(`${key}none`) < 0.4) return [];
		return Array.from({ length: 1 + Math.floor(roll(`${key}n`) * 12) }, (_, i): FlightResult => {
			const hours = Math.floor(roll(`${key}${i}h`) * 44);
			const day = shiftDate(date, Math.floor((6 + hours) / 24));
			const time = `${String((6 + hours) % 24).padStart(2, '0')}:${roll(`${key}${i}m`) < 0.5 ? '00' : '30'}:00`;
			const arrivalTime = roll(`${key}${i}gap`) < 0.1 ? '' : `${day}T${time}`;
			// Few different prices, so that ties happen.
			const price = 100 + 25 * Math.floor(roll(`${key}${i}p`) * 20);
			return makeFlightResult({ origin, destination, price, arrivalTime, duration: 60 * hours });
		}).sort((a, b) => a.price - b.price);
	};

	async function search(seed: string, c: EnrichedCompetition, days: number, schedule: Schedule) {
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				const q = new URL(url, 'http://x').searchParams;
				const flights = fares(seed, q.get('origin')!, q.get('destination')!, q.get('departDate')!);
				return new Response(JSON.stringify({ flights, fetchedAt: '2025-08-01T00:00:00Z' }));
			})
		);
		const { activeEvents, ...options } = schedule;
		const homes = roll(`${seed}homes`) < 0.5 ? ['DEN'] : ['DEN', 'COS'];
		return searchFlightsForComp(c, homes, days, false, undefined, undefined, undefined, {
			...options,
			activeEvents
		});
	}

	it('gives exactly the same result, and the new choice is never outdated itself', async () => {
		const wcif = details({
			'333': `${DAY}T09`,
			clock: `${DAY}T16`,
			'222': '2025-08-16T10',
			sq1: '2025-08-16T18'
		});
		const picks = [['333', 'clock', '222', 'sq1'], ['clock'], ['222'], ['sq1'], ['222', 'sq1']];
		let same = 0;
		let outdated = 0;
		let needed = 0;
		for (let n = 0; n < 200; n++) {
			const seed = `run${n}:`;
			const pick = <T>(name: string, list: T[]) =>
				list[Math.floor(roll(seed + name) * list.length)];
			const schedule = (name: string): Schedule => ({
				activeEvents: pick(name, picks),
				allowSameDayReturn: roll(`${seed}return`) < 0.3,
				arrivalBufferMinutes: pick('buffer', [0, 90, 240]),
				departureBufferMinutes: 120
			});
			const days = pick('days', [1, 3]);
			const place = { end_date: '2025-08-16', latitude_degrees: 34, longitude_degrees: -118 };
			const before = comp({ ...place, wcif: roll(`${seed}details`) < 0.3 ? null : wcif });
			const after = comp({ ...place, wcif });

			const first = await search(seed, before, days, schedule('before'));
			const second = await search(seed, after, days, schedule('after'));
			expect(isChoiceOutdated(second, after, schedule('after'))).toBe(false);

			const { decidingArrivals: _, ...firstFares } = first;
			const { decidingArrivals: __, ...secondFares } = second;
			const isSame = JSON.stringify(firstFares) === JSON.stringify(secondFares);
			if (isChoiceOutdated(first, after, schedule('after'))) {
				outdated++;
				if (!isSame) needed++;
			} else {
				same++;
				expect(secondFares).toEqual(firstFares);
			}
		}
		// Neither answer is rare, so the check above means something.
		expect(same).toBeGreaterThan(50);
		expect(needed).toBeGreaterThan(25);
		expect(outdated).toBeGreaterThan(needed);
	});
});

describe('shouldChooseAgain', () => {
	const clock: Schedule = { activeEvents: ['clock'], arrivalBufferMinutes: 90 };
	const nothing = { isEdited: false, isDriveable: false, skipClosed: true };

	it('picks a searched competition whose choice is outdated', () => {
		expect(shouldChooseAgain(comp(), chosen(), clock, nothing)).toBe(true);
	});

	it.each([
		['is up to date', comp(), chosen(), { activeEvents: ['333'] }, nothing],
		['was not searched yet', comp(), undefined, clock, nothing],
		['was edited on its card, which has a button', comp(), chosen(), clock, { isEdited: true }],
		['is within driving range', comp(), chosen(), clock, { isDriveable: true }],
		[
			'is closed and closed ones are skipped',
			comp({ wcif: { ...morningAndClock, registrationStatus: 'closed' } }),
			chosen(),
			clock,
			nothing
		],
		[
			'closed since its details were read',
			{ ...comp(), registrationAnswer: { status: 'closed' as const, fetchedAt: Date.now() } },
			chosen(),
			clock,
			nothing
		]
	])('leaves a competition alone that %s', (_, c, data, schedule, flags) => {
		expect(shouldChooseAgain(c, data, schedule, { ...nothing, ...flags })).toBe(false);
	});

	it('includes closed ones when those are searched too', () => {
		const closed = comp({ wcif: { ...morningAndClock, registrationStatus: 'closed' } });
		expect(shouldChooseAgain(closed, chosen(), clock, { ...nothing, skipClosed: false })).toBe(
			true
		);
	});
});

describe('afterChoosingAgain', () => {
	const failedAirports = [{ origin: 'DEN', destination: 'LAX', fallbackUrl: null }];
	const failedLookups = [{ ...failedAirports[0], daysBefore: [1] }];

	it('says nothing on the card if its flights are the same, and keeps loaded return flights', () => {
		const failed = { failedAirports, failedLookups };
		const before = chosen({ returnItineraries: [makeFlightResult()], ...failed });
		const result = chosen({ decidingArrivals: { late: `${DAY}T18:00:00` } });
		const { fares, status } = afterChoosingAgain(before, result);
		expect(status).toBeNull();
		expect(fares.returnItineraries).toBe(before.returnItineraries);
		expect(fares.decidingArrivals).toEqual({ late: `${DAY}T18:00:00` });
		expect(fares.failedAirports).toBeUndefined();
		expect(fares.failedLookups).toBeUndefined();
	});

	it('marks the card if its flights changed, and drops the old return flights', () => {
		const before = chosen({ returnItineraries: [makeFlightResult()] });
		const result = chosen({ primary: fare(`${DAY}T10:00:00`, 150) });
		expect(afterChoosingAgain(before, result)).toEqual({ fares: result, status: 'done' });
	});

	it('keeps the earlier fare with a retry if lookups failed, and is then left alone', () => {
		const failed = { failedAirports, failedLookups };
		const nothingFound = chosen({ primary: null, ...failed, decidingArrivals: {} });
		const { fares, status } = afterChoosingAgain(chosen(), nothingFound);
		expect(status).toBe('error');
		expect(fares.primary).toEqual(chosen().primary);
		expect(fares.failedAirports).toBe(failedAirports);
		expect(fares.failedLookups).toBe(failedLookups);
		expect(isChoiceOutdated(fares, comp(), { activeEvents: ['clock'] })).toBe(false);
	});

	it('takes "no flights" for an answer if every lookup worked', () => {
		const nothingFound = chosen({ primary: null, decidingArrivals: {} });
		expect(afterChoosingAgain(chosen(), nothingFound).fares.primary).toBeNull();
	});
});
