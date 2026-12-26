import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { preferences, type UserPreferences } from '$lib/stores/preferences.svelte';
import { makeEnrichedCompetition } from '$lib/test-utils/fixtures';
import type { CompFlightData } from '$lib/types';
import type { EnrichedWCIF } from '$lib/server/wca/types';
import { REUSE_MS, trackFareSearches } from './fare-reuse';

const wcif = { registrationStatus: 'open' } as EnrichedWCIF;
const comp = makeEnrichedCompetition({ id: 'Comp', wcif });
const noFlights = (): CompFlightData => ({
	primary: null,
	cheaperAlt: null,
	cheaperFromAlt: null,
	fallbackUrl: null
});
const options = () => ({ activeEvents: ['333', '222'], leaveEarlyLocal: null });
const prefs = (changes: Partial<Record<string, unknown>> = {}) =>
	({ ...preferences.current, homeAirport: 'DEN', ...changes }) as UserPreferences;

/** Fares as a finished search with the default inputs leaves them. */
function search(fares = noFlights()) {
	const tracker = trackFareSearches(prefs(), options);
	tracker.start(comp);
	tracker.finish(comp.id, fares);
	return fares;
}
const canReuse = (fares: CompFlightData, changes = {}, getOptions: () => object = options) =>
	trackFareSearches(prefs(changes), getOptions).canReuse(comp, fares);

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('trackFareSearches', () => {
	it('reuses fares when nothing changed', () => {
		expect(canReuse(search())).toBe(true);
	});

	// A new preference lands in the second list by itself: it causes a full search.
	// Move one here only if it cannot change which flights are requested or picked.
	const DISPLAY_ONLY = ['allowedCountries', 'maxDistanceKm', 'maxPrice', 'hideWaitlist'];

	it.each(DISPLAY_ONLY)('reuses fares when only %s changed', (name) => {
		expect(canReuse(search(), { [name]: 'changed' })).toBe(true);
	});

	it.each(Object.keys(prefs()).filter((name) => !DISPLAY_ONLY.includes(name)))(
		'searches again when %s changed',
		(name) => {
			expect(canReuse(search(), { [name]: 'changed' })).toBe(false);
		}
	);

	it('searches again when a preference it has never heard of changed', () => {
		expect(canReuse(search(), { cabinClass: 'business' })).toBe(false);
	});

	it('searches again when any per-competition option changed', () => {
		const fares = search();
		const changed = (change: object) => canReuse(fares, {}, () => ({ ...options(), ...change }));
		expect(changed({})).toBe(true);
		expect(changed({ activeEvents: ['333'] })).toBe(false);
		expect(changed({ leaveEarlyLocal: '2026-08-16T12:00' })).toBe(false);
		expect(changed({ somethingNew: 1 })).toBe(false);
	});

	it('searches again when competition details arrived or were refreshed', () => {
		const fares = search();
		for (const other of [null, { ...wcif }]) {
			const tracker = trackFareSearches(prefs(), options);
			expect(tracker.canReuse({ ...comp, wcif: other }, fares)).toBe(false);
		}
	});

	it('searches again while the details are still missing, since they can arrive meanwhile', () => {
		const unknown = { ...comp, wcif: null };
		const fares = noFlights();
		const tracker = trackFareSearches(prefs(), options);
		tracker.start(unknown);
		tracker.finish(comp.id, fares);
		expect(trackFareSearches(prefs(), options).canReuse(unknown, fares)).toBe(false);
	});

	it('goes by the inputs a search started with, not those at its end', () => {
		let activeEvents = ['333'];
		const tracker = trackFareSearches(prefs(), () => ({ activeEvents }));
		const fares = noFlights();
		expect(tracker.start(comp)).toEqual({ activeEvents: ['333'] });
		activeEvents = ['222'];
		tracker.finish(comp.id, fares);
		expect(tracker.canReuse(comp, fares)).toBe(false);
		activeEvents = ['333'];
		expect(tracker.canReuse(comp, fares)).toBe(true);
	});

	it('searches again when fares are missing, incomplete, replaced or merged', () => {
		expect(trackFareSearches(prefs(), options).canReuse(comp, undefined)).toBe(false);
		const failedAirports = [{ origin: 'DEN', destination: 'ORD', fallbackUrl: null }];
		expect(canReuse(search({ ...noFlights(), failedAirports }))).toBe(false);
		expect(canReuse(noFlights())).toBe(false);
		expect(canReuse({ ...search(), returnItineraries: [] })).toBe(false);
	});

	it('searches again after the reuse time, or when the clock was set back', () => {
		const start = Date.now();
		const fares = search();
		vi.setSystemTime(start + REUSE_MS - 1);
		expect(canReuse(fares)).toBe(true);
		vi.setSystemTime(start + REUSE_MS);
		expect(canReuse(fares)).toBe(false);
		vi.setSystemTime(start - 1);
		expect(canReuse(fares)).toBe(false);
	});
});
