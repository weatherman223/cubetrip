import { describe, it, expect } from 'vitest';
import type { EnrichedWCIF } from '$lib/server/wca/types';
import type { AirportFlight, CompFlightData } from '$lib/types';
import { makeEnrichedCompetition, makeFlightResult } from '$lib/test-utils/fixtures';
import { selectFilteredFlight } from './flight-search';
import { rememberedFlightSelection } from './flight-selection-memo';

type Filters = Parameters<typeof selectFilteredFlight>[2];

function round1At(eventId: string, startTime: string) {
	return {
		eventId,
		round1StartTime: startTime,
		firstStartTime: startTime,
		lastEndTime: '2026-08-15T23:00:00Z',
		rounds: []
	};
}

function makeWcif(overrides: Partial<EnrichedWCIF> = {}): EnrichedWCIF {
	return {
		onTheSpotRegistration: false,
		competitorLimit: 100,
		competitorCount: 50,
		registrationStatus: 'open',
		scheduleStartTime: '2026-08-15T16:00:00Z', // 09:00 in Los Angeles
		scheduleEndTime: '2026-08-15T23:00:00Z',
		venueTimezone: 'America/Los_Angeles',
		eventSchedules: {
			'333': round1At('333', '2026-08-15T16:00:00Z'), // 09:00
			'222': round1At('222', '2026-08-15T21:00:00Z') // 14:00
		},
		...overrides
	};
}

function makeFlight(origin: string, price: number, stops: number, arrival: string): AirportFlight {
	return {
		flight: makeFlightResult({ origin, destination: 'LAX', price, stops, arrivalTime: arrival }),
		fetchedAt: '2026-08-01T00:00:00Z',
		fallbackUrl: null,
		daysBefore: 1
	};
}

function makeData(): CompFlightData {
	const nonstop = makeFlight('JFK', 400, 0, '2026-08-15T07:00:00');
	const oneStop = makeFlight('JFK', 360, 1, '2026-08-15T06:30:00');
	const otherHome = makeFlight('EWR', 200, 1, '2026-08-14T20:00:00');
	return {
		primary: nonstop,
		cheaperAlt: null,
		cheaperFromAlt: otherHome,
		fallbackUrl: null,
		itineraries: [otherHome, oneStop, nonstop]
	};
}

const makeComp = () => makeEnrichedCompetition({ start_date: '2026-08-15', wcif: makeWcif() });

const filters: Filters = {
	maxPrice: 500,
	maxStops: 1,
	activeEvents: ['333', '222'],
	arrivalBufferMinutes: 60,
	primaryHome: 'JFK'
};

describe('rememberedFlightSelection', () => {
	it('returns the same answer while nothing has changed', () => {
		const data = makeData();
		const comp = makeComp();
		const first = rememberedFlightSelection(data, comp, filters);

		expect(first).toEqual(selectFilteredFlight(data, comp, filters));
		expect(rememberedFlightSelection(data, comp, filters)).toBe(first);
	});

	it('ignores lists and objects rebuilt with the same content', () => {
		const data = makeData();
		const comp = makeComp();
		const first = rememberedFlightSelection(data, comp, filters);

		const rebuilt = { ...filters, activeEvents: [...filters.activeEvents!] };
		expect(rememberedFlightSelection(data, { ...comp }, rebuilt)).toBe(first);
	});

	// Every change here also changes the answer, so a missed one cannot pass by luck.
	it.each<[string, Filters]>([
		['maxPrice', { ...filters, maxPrice: 350 }],
		['maxStops', { ...filters, maxStops: 0 }],
		['activeEvents', { ...filters, activeEvents: ['222'], arrivalBufferMinutes: 180 }],
		['arrivalBufferMinutes', { ...filters, arrivalBufferMinutes: 180 }],
		['primaryHome', { ...filters, primaryHome: 'EWR' }]
	])('recalculates when %s changes, and again when it changes back', (name, changed) => {
		// The event list only matters once the buffer makes the first event unreachable.
		const start = name === 'activeEvents' ? { ...filters, arrivalBufferMinutes: 180 } : filters;
		const data = makeData();
		const comp = makeComp();
		const before = rememberedFlightSelection(data, comp, start);
		const after = rememberedFlightSelection(data, comp, changed);

		expect(after).toEqual(selectFilteredFlight(data, comp, changed));
		expect(after).not.toEqual(before);
		expect(rememberedFlightSelection(data, comp, start)).toEqual(before);
	});

	it.each<[string, Filters]>([
		['order', { ...filters, activeEvents: ['222', '333'] }],
		['being empty', { ...filters, activeEvents: [] }],
		['being absent', { ...filters, activeEvents: undefined }]
	])('recalculates when the event list differs only by %s', (_name, changed) => {
		const data = makeData();
		const comp = makeComp();
		const before = rememberedFlightSelection(data, comp, filters);

		expect(rememberedFlightSelection(data, comp, changed)).not.toBe(before);
	});

	it('recalculates when an event list is edited in place', () => {
		const data = makeData();
		const comp = makeComp();
		const editable = { ...filters, activeEvents: ['333', '222'], arrivalBufferMinutes: 180 };
		expect(rememberedFlightSelection(data, comp, editable).missedEvents).toEqual(['333']);

		editable.activeEvents.shift();
		expect(rememberedFlightSelection(data, comp, editable).missedEvents).toEqual([]);
	});

	it('recalculates when the schedule is replaced on the same competition', () => {
		const data = makeData();
		const comp = makeComp();
		expect(rememberedFlightSelection(data, comp, filters).isLate).toBe(false);

		// What a WCIF retry and a card refresh do: write comp.wcif in place.
		comp.wcif = makeWcif({
			scheduleStartTime: '2026-08-15T12:00:00Z',
			eventSchedules: { '333': round1At('333', '2026-08-15T12:00:00Z') } // 05:00
		});
		const moved = rememberedFlightSelection(data, comp, filters);
		expect(moved.isLate).toBe(true);
		expect(moved.missedEvents).toEqual(['333']);

		comp.wcif = null;
		expect(rememberedFlightSelection(data, comp, filters).missedEvents).toEqual([]);
	});

	it('recalculates when the start date changes', () => {
		const data = makeData();
		const comp = { ...makeComp(), wcif: null };
		expect(rememberedFlightSelection(data, comp, filters).isLate).toBe(true);

		comp.start_date = '2026-08-16';
		expect(rememberedFlightSelection(data, comp, filters).isLate).toBe(false);
	});

	it('recalculates when the flight data is replaced', () => {
		const data = makeData();
		const comp = makeComp();
		const before = rememberedFlightSelection(data, comp, filters);

		const cheaper = makeFlight('JFK', 150, 0, '2026-08-14T18:00:00');
		const refreshed = { ...data, itineraries: [cheaper, ...data.itineraries!] };
		expect(rememberedFlightSelection(refreshed, comp, filters).primary).toBe(cheaper);
		expect(rememberedFlightSelection(data, comp, filters)).toBe(before);
	});

	it('stays right even if two competitions share one flight data object', () => {
		const data = makeData();
		const onTime = makeComp();
		const late = makeEnrichedCompetition({ start_date: '2026-08-14', wcif: null });

		expect(rememberedFlightSelection(data, onTime, filters).isLate).toBe(false);
		expect(rememberedFlightSelection(data, late, filters).isLate).toBe(true);
		expect(rememberedFlightSelection(data, onTime, filters).isLate).toBe(false);
	});
});
