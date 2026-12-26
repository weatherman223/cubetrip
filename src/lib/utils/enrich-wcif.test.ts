import { describe, it, expect, vi, afterEach } from 'vitest';
import type {
	WCIFPublicData,
	WCIFActivity,
	EnrichedCompetition,
	RegistrationAnswer
} from '$lib/server/wca/types';
import {
	enrichWCIF,
	computeRegistrationStatus,
	getRegistrationStatus,
	collectActivities,
	computeScheduleTimes,
	computeEventSchedules,
	addMinutesToLocal,
	computeEffectiveWindow,
	getMissedEvents
} from './enrich-wcif';
import { makeEnrichedCompetition } from '$lib/test-utils/fixtures';

// Helper to build a minimal WCIFPublicData
function makeWcif(overrides: Partial<WCIFPublicData> = {}): WCIFPublicData {
	return {
		id: 'Test2026',
		name: 'Test Competition 2026',
		competitorLimit: 100,
		competitorCount: 50,
		registrationInfo: {
			openTime: '2025-01-01T00:00:00Z',
			closeTime: '2025-12-31T23:59:59Z',
			baseEntryFee: 1500,
			currencyCode: 'USD',
			onTheSpotRegistration: false,
			useWcaRegistration: true
		},
		schedule: { startDate: '2025-06-01', numberOfDays: 2, venues: [] },
		...overrides
	};
}

function makeActivity(
	id: number,
	start: string,
	end: string,
	children: WCIFActivity[] = []
): WCIFActivity {
	return {
		id,
		name: `Activity ${id}`,
		activityCode: `other-${id}`,
		startTime: start,
		endTime: end,
		childActivities: children
	};
}

describe('computeRegistrationStatus', () => {
	afterEach(() => vi.useRealTimers());

	it('returns closed when cancelled', () => {
		expect(computeRegistrationStatus('2025-01-01T00:00:00Z', makeWcif())).toBe('closed');
	});

	it('returns not-open-yet before open window (no OTS)', () => {
		vi.useFakeTimers({ now: new Date('2024-06-01T00:00:00Z') });
		const wcif = makeWcif({
			registrationInfo: {
				...makeWcif().registrationInfo,
				openTime: '2025-01-01T00:00:00Z',
				closeTime: '2025-12-31T23:59:59Z',
				onTheSpotRegistration: false
			}
		});
		expect(computeRegistrationStatus(null, wcif)).toBe('not-open-yet');
	});

	it('returns not-open-yet before open window even when OTS is true', () => {
		vi.useFakeTimers({ now: new Date('2024-06-01T00:00:00Z') });
		const wcif = makeWcif({
			registrationInfo: {
				...makeWcif().registrationInfo,
				openTime: '2025-01-01T00:00:00Z',
				closeTime: '2025-12-31T23:59:59Z',
				onTheSpotRegistration: true
			}
		});
		expect(computeRegistrationStatus(null, wcif)).toBe('not-open-yet');
	});

	it('returns open when in window and under limit', () => {
		vi.useFakeTimers({ now: new Date('2025-06-15T00:00:00Z') });
		expect(computeRegistrationStatus(null, makeWcif({ competitorCount: 50 }))).toBe('open');
	});

	it('returns open when in window and no competitor limit', () => {
		vi.useFakeTimers({ now: new Date('2025-06-15T00:00:00Z') });
		expect(
			computeRegistrationStatus(null, makeWcif({ competitorLimit: null, competitorCount: 999 }))
		).toBe('open');
	});

	it('returns waitlist when in window and at limit (boundary)', () => {
		vi.useFakeTimers({ now: new Date('2025-06-15T00:00:00Z') });
		expect(
			computeRegistrationStatus(null, makeWcif({ competitorLimit: 100, competitorCount: 100 }))
		).toBe('waitlist');
	});

	it('returns waitlist when in window and over limit', () => {
		vi.useFakeTimers({ now: new Date('2025-06-15T00:00:00Z') });
		expect(
			computeRegistrationStatus(null, makeWcif({ competitorLimit: 100, competitorCount: 150 }))
		).toBe('waitlist');
	});

	it('returns on-the-spot after close when OTS is true', () => {
		vi.useFakeTimers({ now: new Date('2026-06-01T00:00:00Z') });
		const wcif = makeWcif({
			registrationInfo: {
				...makeWcif().registrationInfo,
				onTheSpotRegistration: true
			}
		});
		expect(computeRegistrationStatus(null, wcif)).toBe('on-the-spot');
	});

	it('returns closed after close when OTS is false', () => {
		vi.useFakeTimers({ now: new Date('2026-06-01T00:00:00Z') });
		expect(computeRegistrationStatus(null, makeWcif())).toBe('closed');
	});

	it('returns open when now equals openTime (boundary)', () => {
		vi.useFakeTimers({ now: new Date('2025-01-01T00:00:00Z') });
		expect(computeRegistrationStatus(null, makeWcif())).toBe('open');
	});

	it('returns open when now equals closeTime (boundary)', () => {
		vi.useFakeTimers({ now: new Date('2025-12-31T23:59:59Z') });
		expect(computeRegistrationStatus(null, makeWcif())).toBe('open');
	});
});

describe('getRegistrationStatus', () => {
	const openTime = '2025-01-01T00:00:00Z';
	const closeTime = '2025-12-31T23:59:59Z';
	const cancelledAt = '2025-02-01T00:00:00Z';

	afterEach(() => vi.useRealTimers());

	/** The same competition before and after its details load. */
	function statuses(now: string, cancelled: string | null, registered: number, onTheSpot: boolean) {
		vi.useFakeTimers({ now: new Date(now) });
		const comp = makeEnrichedCompetition({
			registration_open: openTime,
			registration_close: closeTime,
			cancelled_at: cancelled
		});
		const list = getRegistrationStatus(comp);
		const wcif = makeWcif({ competitorCount: registered });
		wcif.registrationInfo = {
			...wcif.registrationInfo,
			openTime,
			closeTime,
			onTheSpotRegistration: onTheSpot
		};
		comp.wcif = enrichWCIF(cancelled, wcif);
		return { list, details: getRegistrationStatus(comp) };
	}

	it.each([
		// when, now, cancelled, registered (of 100), on-the-spot, from the list, from the details
		['before opening', '2024-12-31T23:59:59Z', null, 0, false, 'not-open-yet', 'not-open-yet'],
		['at opening', openTime, null, 0, false, 'open-unchecked', 'open'],
		['one place left', '2025-06-01T00:00:00Z', null, 99, false, 'open-unchecked', 'open'],
		['full', '2025-06-01T00:00:00Z', null, 100, false, 'open-unchecked', 'waitlist'],
		['at closing', closeTime, null, 0, false, 'open-unchecked', 'open'],
		['after closing', '2026-01-01T00:00:00Z', null, 0, false, 'closed', 'closed'],
		['on-the-spot entries', '2026-01-01T00:00:00Z', null, 0, true, 'closed', 'on-the-spot'],
		['cancelled', '2025-06-01T00:00:00Z', cancelledAt, 0, true, 'closed', 'closed']
	])('%s', (_when, now, cancelled, registered, onTheSpot, list, details) => {
		expect(statuses(now, cancelled, registered, onTheSpot)).toEqual({ list, details });
	});

	it('never says something from the list that the details can contradict, except on-the-spot', () => {
		const possible: Record<string, string[]> = {
			'not-open-yet': ['not-open-yet'],
			'open-unchecked': ['open', 'waitlist'],
			closed: ['closed', 'on-the-spot']
		};
		const seconds = (iso: string, offset: number) =>
			new Date(Date.parse(iso) + offset * 1000).toISOString();
		for (const edge of [openTime, closeTime])
			for (const offset of [-86_400, -1, 0, 1, 86_400])
				for (const cancelled of [null, cancelledAt])
					for (const registered of [0, 100])
						for (const onTheSpot of [false, true]) {
							const now = seconds(edge, offset);
							const { list, details } = statuses(now, cancelled, registered, onTheSpot);
							expect(possible[list], `${now} ${list} -> ${details}`).toContain(details);
						}
	});

	describe('with the answer from WCA', () => {
		const MINUTE = 60_000;
		const askedAt = Date.parse('2025-06-01T12:00:00Z');

		function statusWith(
			answer: RegistrationAnswer['status'],
			options: {
				/** Minutes from the answer to the details. Left out: no details. */
				detailsAfter?: number;
				registered?: number;
				onTheSpot?: boolean;
				cancelled?: boolean;
				opens?: number;
				closes?: number;
			} = {}
		) {
			const { detailsAfter, registered = 50, onTheSpot = false, cancelled = false } = options;
			vi.useFakeTimers({ now: askedAt + 8 * MINUTE });
			const iso = (minutes: number) => new Date(askedAt + minutes * MINUTE).toISOString();
			const comp = makeEnrichedCompetition({
				registration_open: iso(options.opens ?? -9999),
				registration_close: iso(options.closes ?? 9999),
				cancelled_at: cancelled ? iso(-60) : null
			});
			comp.registrationAnswer = { status: answer, fetchedAt: askedAt };
			if (detailsAfter !== undefined) {
				const wcif = makeWcif({ competitorCount: registered });
				wcif.fetchedAt = askedAt + detailsAfter * MINUTE;
				wcif.registrationInfo.openTime = comp.registration_open;
				wcif.registrationInfo.closeTime = comp.registration_close;
				wcif.registrationInfo.onTheSpotRegistration = onTheSpot;
				comp.wcif = enrichWCIF(comp.cancelled_at, wcif);
			}
			return getRegistrationStatus(comp);
		}

		it('settles open or full before the details load', () => {
			expect(statusWith('open')).toBe('open');
			expect(statusWith('waitlist')).toBe('waitlist');
		});

		it('beats older details, both ways', () => {
			expect(statusWith('waitlist', { detailsAfter: -1, registered: 50 })).toBe('waitlist');
			expect(statusWith('open', { detailsAfter: -1, registered: 100 })).toBe('open');
			expect(statusWith('closed', { detailsAfter: -1, registered: 50 })).toBe('closed');
		});

		it('beats details cached before they had a time', () => {
			vi.useFakeTimers({ now: askedAt });
			const comp = makeEnrichedCompetition({ wcif: enrichWCIF(null, makeWcif()) });
			comp.registrationAnswer = { status: 'waitlist', fetchedAt: askedAt };
			comp.registration_close = '2025-12-31T00:00:00Z';
			expect(getRegistrationStatus(comp)).toBe('waitlist');
		});

		it('gives way to newer details', () => {
			expect(statusWith('open', { detailsAfter: 1, registered: 100 })).toBe('waitlist');
			expect(statusWith('closed', { detailsAfter: 1 })).toBe('open');
		});

		it('stays full for 5 minutes, because details leave out paid registrations', () => {
			expect(statusWith('waitlist', { detailsAfter: 5, registered: 99 })).toBe('waitlist');
			expect(statusWith('waitlist', { detailsAfter: 6, registered: 99 })).toBe('open');
		});

		it('beats the dates in the list when those have changed', () => {
			expect(statusWith('closed')).toBe('closed');
			expect(statusWith('open', { closes: -60 })).toBe('open');
			// Even in the last moment the list still calls open
			expect(statusWith('closed', { closes: 8 })).toBe('closed');
			expect(statusWith('not-open-yet', { opens: -60 })).toBe('not-open-yet');
		});

		it('gives way to the clock when registration opens or closes after it', () => {
			expect(statusWith('not-open-yet', { opens: 3 })).toBe('open-unchecked');
			expect(statusWith('open', { closes: 3 })).toBe('closed');
			expect(statusWith('waitlist', { closes: 3, detailsAfter: -1 })).toBe('closed');
			expect(statusWith('open', { closes: 3, detailsAfter: -1, onTheSpot: true })).toBe(
				'on-the-spot'
			);
			// WCA can have worked its answer out 5 minutes before sending it
			expect(statusWith('not-open-yet', { opens: -3 })).toBe('open-unchecked');
			expect(statusWith('waitlist', { opens: -3 })).toBe('waitlist');
		});

		it('leaves cancellations and on-the-spot entries to the other sources', () => {
			expect(statusWith('open', { cancelled: true })).toBe('closed');
			expect(statusWith('closed', { detailsAfter: -1, onTheSpot: true })).toBe('on-the-spot');
		});
	});
});

describe('collectActivities', () => {
	it('returns empty for empty input', () => {
		expect(collectActivities([])).toEqual([]);
	});

	it('returns single activity with no children', () => {
		const a = makeActivity(1, 'T09:00', 'T10:00');
		expect(collectActivities([a])).toEqual([a]);
	});

	it('flattens one level of children (DFS pre-order)', () => {
		const child = makeActivity(2, 'T09:30', 'T10:00');
		const parent = makeActivity(1, 'T09:00', 'T10:00', [child]);
		const result = collectActivities([parent]);
		expect(result.map((a) => a.id)).toEqual([1, 2]);
	});

	it('flattens deeply nested children', () => {
		const grandchild = makeActivity(3, 'T09:30', 'T09:45');
		const child = makeActivity(2, 'T09:00', 'T10:00', [grandchild]);
		const parent = makeActivity(1, 'T08:00', 'T11:00', [child]);
		const result = collectActivities([parent]);
		expect(result.map((a) => a.id)).toEqual([1, 2, 3]);
	});

	it('handles multiple siblings with children', () => {
		const c1 = makeActivity(3, 'T09:00', 'T10:00');
		const c2 = makeActivity(4, 'T11:00', 'T12:00');
		const p1 = makeActivity(1, 'T09:00', 'T10:00', [c1]);
		const p2 = makeActivity(2, 'T11:00', 'T12:00', [c2]);
		expect(collectActivities([p1, p2]).map((a) => a.id)).toEqual([1, 3, 2, 4]);
	});
});

describe('computeScheduleTimes', () => {
	it('returns nulls for empty venues', () => {
		const wcif = makeWcif({ schedule: { startDate: '2025-06-01', numberOfDays: 1, venues: [] } });
		expect(computeScheduleTimes(wcif)).toEqual({ start: null, end: null });
	});

	it('returns nulls for rooms with no activities', () => {
		const wcif = makeWcif({
			schedule: {
				startDate: '2025-06-01',
				numberOfDays: 1,
				venues: [
					{
						id: 1,
						name: 'V',
						latitudeMicrodegrees: 0,
						longitudeMicrodegrees: 0,
						countryIso2: 'US',
						timezone: 'UTC',
						rooms: [{ id: 1, name: 'R', activities: [] }]
					}
				]
			}
		});
		expect(computeScheduleTimes(wcif)).toEqual({ start: null, end: null });
	});

	it('returns times for a single activity', () => {
		const a = makeActivity(1, '2025-06-01T09:00:00Z', '2025-06-01T10:00:00Z');
		const wcif = makeWcif({
			schedule: {
				startDate: '2025-06-01',
				numberOfDays: 1,
				venues: [
					{
						id: 1,
						name: 'V',
						latitudeMicrodegrees: 0,
						longitudeMicrodegrees: 0,
						countryIso2: 'US',
						timezone: 'UTC',
						rooms: [{ id: 1, name: 'R', activities: [a] }]
					}
				]
			}
		});
		expect(computeScheduleTimes(wcif)).toEqual({
			start: '2025-06-01T09:00:00Z',
			end: '2025-06-01T10:00:00Z'
		});
	});

	it('picks min start and max end across multiple activities', () => {
		const a1 = makeActivity(1, '2025-06-01T09:00:00Z', '2025-06-01T10:00:00Z');
		const a2 = makeActivity(2, '2025-06-01T08:00:00Z', '2025-06-01T11:00:00Z');
		const a3 = makeActivity(3, '2025-06-01T10:00:00Z', '2025-06-01T12:00:00Z');
		const wcif = makeWcif({
			schedule: {
				startDate: '2025-06-01',
				numberOfDays: 1,
				venues: [
					{
						id: 1,
						name: 'V',
						latitudeMicrodegrees: 0,
						longitudeMicrodegrees: 0,
						countryIso2: 'US',
						timezone: 'UTC',
						rooms: [{ id: 1, name: 'R', activities: [a1, a2, a3] }]
					}
				]
			}
		});
		expect(computeScheduleTimes(wcif)).toEqual({
			start: '2025-06-01T08:00:00Z',
			end: '2025-06-01T12:00:00Z'
		});
	});

	it('includes nested child activities in min/max', () => {
		const child = makeActivity(2, '2025-06-01T06:00:00Z', '2025-06-01T13:00:00Z');
		const parent = makeActivity(1, '2025-06-01T09:00:00Z', '2025-06-01T12:00:00Z', [child]);
		const wcif = makeWcif({
			schedule: {
				startDate: '2025-06-01',
				numberOfDays: 1,
				venues: [
					{
						id: 1,
						name: 'V',
						latitudeMicrodegrees: 0,
						longitudeMicrodegrees: 0,
						countryIso2: 'US',
						timezone: 'UTC',
						rooms: [{ id: 1, name: 'R', activities: [parent] }]
					}
				]
			}
		});
		expect(computeScheduleTimes(wcif)).toEqual({
			start: '2025-06-01T06:00:00Z',
			end: '2025-06-01T13:00:00Z'
		});
	});
});

describe('enrichWCIF', () => {
	it('composes registration status and schedule times', () => {
		vi.useFakeTimers({ now: new Date('2025-06-15T00:00:00Z') });
		const a = makeActivity(1, '2025-06-01T09:00:00Z', '2025-06-01T17:00:00Z');
		const wcif = makeWcif({
			schedule: {
				startDate: '2025-06-01',
				numberOfDays: 1,
				venues: [
					{
						id: 1,
						name: 'V',
						latitudeMicrodegrees: 0,
						longitudeMicrodegrees: 0,
						countryIso2: 'US',
						timezone: 'UTC',
						rooms: [{ id: 1, name: 'R', activities: [a] }]
					}
				]
			}
		});
		const result = enrichWCIF(null, wcif);
		expect(result.registrationStatus).toBe('open');
		expect(result.scheduleStartTime).toBe('2025-06-01T09:00:00Z');
		expect(result.scheduleEndTime).toBe('2025-06-01T17:00:00Z');
		expect(result.competitorCount).toBe(50);
		vi.useRealTimers();
	});

	it('handles cancelled competition', () => {
		const result = enrichWCIF('2025-01-01', makeWcif());
		expect(result.registrationStatus).toBe('closed');
	});

	it('surfaces the first venue timezone for venue-local schedule comparisons', () => {
		const wcif = makeWcif({
			schedule: {
				startDate: '2025-06-01',
				numberOfDays: 1,
				venues: [
					{
						id: 1,
						name: 'V',
						latitudeMicrodegrees: 0,
						longitudeMicrodegrees: 0,
						countryIso2: 'US',
						timezone: 'America/Chicago',
						rooms: []
					}
				]
			}
		});
		expect(enrichWCIF(null, wcif).venueTimezone).toBe('America/Chicago');
	});

	it('venueTimezone is null when the schedule has no venues', () => {
		const wcif = makeWcif({
			schedule: { startDate: '2025-06-01', numberOfDays: 1, venues: [] }
		});
		expect(enrichWCIF(null, wcif).venueTimezone).toBeNull();
	});

	it('populates baseEntryFee, currencyCode, and eventSchedules', () => {
		const wcif = makeWcif({
			registrationInfo: {
				...makeWcif().registrationInfo,
				baseEntryFee: 2500,
				currencyCode: 'EUR'
			},
			schedule: {
				startDate: '2026-06-01',
				numberOfDays: 1,
				venues: [
					{
						id: 1,
						name: 'Main Venue',
						latitudeMicrodegrees: 0,
						longitudeMicrodegrees: 0,
						countryIso2: 'DE',
						timezone: 'Europe/Berlin',
						rooms: [
							{
								id: 1,
								name: 'Main Hall',
								activities: [
									{
										id: 10,
										name: '3x3x3 Cube, Round 1, Group 1',
										activityCode: '333-r1-g1',
										startTime: '2026-06-01T07:00:00Z',
										endTime: '2026-06-01T08:00:00Z',
										childActivities: []
									}
								]
							}
						]
					}
				]
			}
		});

		const enriched = enrichWCIF(null, wcif);
		expect(enriched.baseEntryFee).toBe(2500);
		expect(enriched.currencyCode).toBe('EUR');
		expect(enriched.eventSchedules?.['333']).toEqual({
			eventId: '333',
			round1StartTime: '2026-06-01T07:00:00Z',
			firstStartTime: '2026-06-01T07:00:00Z',
			lastEndTime: '2026-06-01T08:00:00Z',
			rounds: [
				{
					activityCode: '333-r1',
					name: '3x3x3 Cube, Round 1',
					startTime: '2026-06-01T07:00:00Z',
					endTime: '2026-06-01T08:00:00Z'
				}
			]
		});
	});

	it('preserves zero baseEntryFee instead of coercing to null', () => {
		const wcif = makeWcif({
			registrationInfo: {
				...makeWcif().registrationInfo,
				baseEntryFee: 0,
				currencyCode: 'USD'
			}
		});
		const enriched = enrichWCIF(null, wcif);
		expect(enriched.baseEntryFee).toBe(0);
		expect(enriched.currencyCode).toBe('USD');
	});
});

describe('computeEventSchedules', () => {
	it('ignores other-* activities including other-r1 and collects nested childActivities', () => {
		const wcif = makeWcif({
			schedule: {
				startDate: '2026-06-01',
				numberOfDays: 2,
				venues: [
					{
						id: 1,
						name: 'Venue',
						latitudeMicrodegrees: 0,
						longitudeMicrodegrees: 0,
						countryIso2: 'US',
						timezone: 'America/Chicago',
						rooms: [
							{
								id: 1,
								name: 'Room A',
								activities: [
									{
										id: 1,
										name: 'Lunch',
										activityCode: 'other-lunch',
										startTime: '2026-06-01T17:00:00Z',
										endTime: '2026-06-01T18:00:00Z',
										childActivities: []
									},
									{
										id: 2,
										name: 'Custom Round',
										activityCode: 'other-r1',
										startTime: '2026-06-01T13:00:00Z',
										endTime: '2026-06-01T14:00:00Z',
										childActivities: []
									},
									{
										id: 3,
										name: '3x3x3 Cube, Round 1',
										activityCode: '333-r1',
										startTime: '2026-06-01T15:00:00Z',
										endTime: '2026-06-01T17:00:00Z',
										childActivities: [
											{
												id: 4,
												name: '3x3x3 Cube, Round 1, Group 1',
												activityCode: '333-r1-g1',
												startTime: '2026-06-01T14:30:00Z',
												endTime: '2026-06-01T15:30:00Z',
												childActivities: []
											},
											{
												id: 5,
												name: '3x3x3 Cube, Round 1, Group 2',
												activityCode: '333-r1-g2',
												startTime: '2026-06-01T15:30:00Z',
												endTime: '2026-06-01T17:15:00Z',
												childActivities: []
											}
										]
									}
								]
							},
							{
								id: 2,
								name: 'Room B',
								activities: [
									{
										id: 6,
										name: '3x3x3 Cube, Round 2',
										activityCode: '333-r2',
										startTime: '2026-06-02T16:00:00Z',
										endTime: '2026-06-02T17:00:00Z',
										childActivities: []
									},
									{
										id: 7,
										name: '3x3x3 Fewest Moves, Round 1, Attempt 1',
										activityCode: '333fm-r1-a1',
										startTime: '2026-06-01T13:00:00Z',
										endTime: '2026-06-01T14:00:00Z',
										childActivities: []
									}
								]
							}
						]
					}
				]
			}
		});

		const schedules = computeEventSchedules(wcif);
		expect(Object.keys(schedules).sort()).toEqual(['333', '333fm']);
		expect(schedules['other']).toBeUndefined();

		expect(schedules['333']).toEqual({
			eventId: '333',
			round1StartTime: '2026-06-01T14:30:00Z',
			firstStartTime: '2026-06-01T14:30:00Z',
			lastEndTime: '2026-06-02T17:00:00Z',
			rounds: [
				{
					activityCode: '333-r1',
					name: '3x3x3 Cube, Round 1',
					startTime: '2026-06-01T14:30:00Z',
					endTime: '2026-06-01T17:15:00Z'
				},
				{
					activityCode: '333-r2',
					name: '3x3x3 Cube, Round 2',
					startTime: '2026-06-02T16:00:00Z',
					endTime: '2026-06-02T17:00:00Z'
				}
			]
		});

		expect(schedules['333fm'].rounds[0].name).toBe('3x3x3 Fewest Moves, Round 1');
	});

	it('sorts rounds chronologically and falls back round1StartTime to firstStartTime when -r1 is absent', () => {
		const wcif = makeWcif({
			schedule: {
				startDate: '2026-06-01',
				numberOfDays: 2,
				venues: [
					{
						id: 1,
						name: 'Venue',
						latitudeMicrodegrees: 0,
						longitudeMicrodegrees: 0,
						countryIso2: 'US',
						timezone: 'UTC',
						rooms: [
							{
								id: 1,
								name: 'Room',
								activities: [
									{
										id: 1,
										name: '4x4x4 Cube, Final',
										activityCode: '444-r3',
										startTime: '2026-06-02T12:00:00Z',
										endTime: '2026-06-02T13:00:00Z',
										childActivities: []
									},
									{
										id: 2,
										name: '4x4x4 Cube, Round 2',
										activityCode: '444-r2',
										startTime: '2026-06-01T10:00:00Z',
										endTime: '2026-06-01T11:30:00Z',
										childActivities: []
									}
								]
							}
						]
					}
				]
			}
		});

		const schedules = computeEventSchedules(wcif);
		expect(schedules['444'].rounds.map((r) => r.activityCode)).toEqual(['444-r2', '444-r3']);
		expect(schedules['444'].firstStartTime).toBe('2026-06-01T10:00:00Z');
		expect(schedules['444'].round1StartTime).toBe('2026-06-01T10:00:00Z');
		expect(schedules['444'].lastEndTime).toBe('2026-06-02T13:00:00Z');
	});
});

describe('addMinutesToLocal', () => {
	it('adds minutes within the same day', () => {
		expect(addMinutesToLocal('2026-06-01T09:15:00', 90)).toBe('2026-06-01T10:45:00');
	});

	it('crosses midnight, month, and year boundaries cleanly in UTC', () => {
		expect(addMinutesToLocal('2026-06-01T23:30:00', 90)).toBe('2026-06-02T01:00:00');
		expect(addMinutesToLocal('2026-12-31T23:00:00', 120)).toBe('2027-01-01T01:00:00');
	});

	it('subtracts negative minutes across midnight', () => {
		expect(addMinutesToLocal('2026-06-02T00:30:00', -90)).toBe('2026-06-01T23:00:00');
	});

	it('handles zero minutes and HH:MM strings without seconds', () => {
		expect(addMinutesToLocal('2026-06-01T09:00:00', 0)).toBe('2026-06-01T09:00:00');
		expect(addMinutesToLocal('2026-06-01T09:00', 45)).toBe('2026-06-01T09:45:00');
	});

	it('returns invalid inputs unchanged', () => {
		expect(addMinutesToLocal('not-a-date', 60)).toBe('not-a-date');
		expect(addMinutesToLocal('2026-06-01T09:00:00', Number.NaN)).toBe('2026-06-01T09:00:00');
	});
});

describe('computeEffectiveWindow', () => {
	function makeComp(): Pick<EnrichedCompetition, 'wcif'> {
		return {
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 50,
				registrationStatus: 'open',
				scheduleStartTime: '2026-08-15T13:00:00Z', // 08:00 CDT
				scheduleEndTime: '2026-08-16T23:00:00Z', // 18:00 CDT
				venueTimezone: 'America/Chicago',
				eventSchedules: {
					'333': {
						eventId: '333',
						round1StartTime: '2026-08-15T14:00:00Z', // 09:00 CDT
						firstStartTime: '2026-08-15T14:00:00Z',
						lastEndTime: '2026-08-16T22:00:00Z', // 17:00 CDT
						rounds: []
					},
					'333bf': {
						eventId: '333bf',
						round1StartTime: '2026-08-15T13:00:00Z', // 08:00 CDT
						firstStartTime: '2026-08-15T13:00:00Z',
						lastEndTime: '2026-08-15T16:00:00Z', // 11:00 CDT
						rounds: []
					},
					pyram: {
						eventId: 'pyram',
						round1StartTime: '2026-08-16T15:00:00Z', // 10:00 CDT Aug 16
						firstStartTime: '2026-08-16T15:00:00Z',
						lastEndTime: '2026-08-16T18:00:00Z', // 13:00 CDT Aug 16
						rounds: []
					}
				}
			}
		};
	}

	it('narrows window to activeEventIds and converts to venue-local time', () => {
		const res = computeEffectiveWindow(makeComp(), ['pyram', 'unknown', 'pyram']);
		expect(res).toEqual({
			startUtc: '2026-08-16T15:00:00Z',
			endUtc: '2026-08-16T18:00:00Z',
			startLocal: '2026-08-16T10:00:00',
			endLocal: '2026-08-16T13:00:00',
			activeEventIds: ['pyram']
		});
	});

	it('takes min start and max end across multiple active events', () => {
		const res = computeEffectiveWindow(makeComp(), ['333', 'pyram']);
		expect(res).toEqual({
			startUtc: '2026-08-15T14:00:00Z',
			endUtc: '2026-08-16T22:00:00Z',
			startLocal: '2026-08-15T09:00:00',
			endLocal: '2026-08-16T17:00:00',
			activeEventIds: ['333', 'pyram']
		});
	});

	it('falls back to full schedule times when activeEventIds is omitted or unmatched', () => {
		expect(computeEffectiveWindow(makeComp())).toEqual({
			startUtc: '2026-08-15T13:00:00Z',
			endUtc: '2026-08-16T23:00:00Z',
			startLocal: '2026-08-15T08:00:00',
			endLocal: '2026-08-16T18:00:00',
			activeEventIds: []
		});
		expect(computeEffectiveWindow(makeComp(), ['sq1']).activeEventIds).toEqual([]);
	});

	it('caps endLocal with leaveEarlyLocal only when leaveEarlyLocal is earlier', () => {
		const earlier = computeEffectiveWindow(makeComp(), ['333'], '2026-08-16T14:00:00');
		expect(earlier.endLocal).toBe('2026-08-16T14:00:00');

		const later = computeEffectiveWindow(makeComp(), ['333'], '2026-08-16T20:00:00');
		expect(later.endLocal).toBe('2026-08-16T17:00:00');
	});

	it('sets endLocal from leaveEarlyLocal when schedule endLocal is null', () => {
		const res = computeEffectiveWindow({ wcif: null }, undefined, '2026-08-16T15:00:00');
		expect(res).toEqual({
			startUtc: null,
			endUtc: null,
			startLocal: null,
			endLocal: '2026-08-16T15:00:00',
			activeEventIds: []
		});
	});

	it('keeps UTC strings as-is when venueTimezone is null', () => {
		const comp = makeComp();
		comp.wcif!.venueTimezone = null;
		const res = computeEffectiveWindow(comp, ['pyram']);
		expect(res.startLocal).toBe('2026-08-16T15:00:00Z');
		expect(res.endLocal).toBe('2026-08-16T18:00:00Z');
	});
});

describe('getMissedEvents', () => {
	const comp: Pick<EnrichedCompetition, 'wcif'> = {
		wcif: {
			onTheSpotRegistration: false,
			competitorLimit: 100,
			competitorCount: 50,
			registrationStatus: 'open',
			scheduleStartTime: '2026-08-15T13:00:00Z',
			scheduleEndTime: '2026-08-16T22:00:00Z',
			venueTimezone: 'America/Chicago',
			eventSchedules: {
				'333bf': {
					eventId: '333bf',
					round1StartTime: '2026-08-15T13:00:00Z', // 08:00 CDT
					firstStartTime: '2026-08-15T13:00:00Z',
					lastEndTime: '2026-08-15T15:00:00Z',
					rounds: []
				},
				'333': {
					eventId: '333',
					round1StartTime: '2026-08-15T14:00:00Z', // 09:00 CDT
					firstStartTime: '2026-08-15T14:00:00Z',
					lastEndTime: '2026-08-16T22:00:00Z',
					rounds: []
				},
				pyram: {
					eventId: 'pyram',
					round1StartTime: '2026-08-15T16:00:00Z', // 11:00 CDT
					firstStartTime: '2026-08-15T16:00:00Z',
					lastEndTime: '2026-08-15T18:00:00Z',
					rounds: []
				}
			}
		}
	};

	it('identifies events missed after applying arrivalBufferMinutes', () => {
		// Lands 07:30 + 90m buffer = 09:00 -> misses 333bf (08:00), makes 333 (exact 09:00) & pyram (11:00)
		expect(getMissedEvents('2026-08-15T07:30:00', comp, undefined, 90)).toEqual(['333bf']);

		// Lands 07:31 + 90m buffer = 09:01 -> misses 333bf and 333
		expect(getMissedEvents('2026-08-15T07:31:00', comp, undefined, 90)).toEqual(['333bf', '333']);
	});

	it('filters only activeEventIds when provided and ignores unknown event IDs', () => {
		expect(getMissedEvents('2026-08-15T10:30:00', comp, ['333', 'pyram', 'unknown'], 0)).toEqual([
			'333'
		]);
	});

	it('returns empty array when wcif or eventSchedules is missing', () => {
		expect(getMissedEvents('2026-08-15T10:00:00', { wcif: null })).toEqual([]);
	});
});
