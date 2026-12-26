import { describe, it, expect } from 'vitest';
import { trackFlightRuns } from './flight-runs';

const A = { id: 'a' };
const B = { id: 'b' };
const C = { id: 'c' };
const ids = (...comps: { id: string }[]) => new Set(comps.map((c) => c.id));
const noFlights = new Map();
const failedFor = (...comps: { id: string }[]) => {
	const failedAirports = [{ origin: 'DEN', destination: 'LAX', fallbackUrl: null }];
	return new Map(comps.map((c) => [c.id, { failedAirports }]));
};

describe('trackFlightRuns', () => {
	it('starts with a run over everything', () => {
		expect(trackFlightRuns([A, B]).unsearched).toEqual([A, B]);
	});

	it('starts nothing new during a run, which can still pick up what is newly shown', () => {
		const runs = trackFlightRuns([A, B]);
		expect(runs.startNext(ids(A, B), noFlights)).toBe(false);
		expect(runs.unsearched).toEqual([A, B]);

		runs.finish(ids(A), ids(A));
		expect(runs.startNext(ids(A, B), noFlights)).toBe(true);
		expect(runs.startNext(ids(A, B, C), noFlights)).toBe(false);
	});

	it('starts a run without what was searched when the filter shows more', () => {
		const runs = trackFlightRuns([A, B, C]);
		runs.finish(ids(A), ids(A));
		expect(runs.startNext(ids(A, B), noFlights)).toBe(true);
		expect(runs.unsearched).toEqual([B, C]);
	});

	it('starts no run when nothing is newly shown', () => {
		const runs = trackFlightRuns([A, B, C]);
		runs.finish(ids(A, B), ids(A, B));
		expect(runs.startNext(ids(A, B), noFlights)).toBe(false);
		expect(runs.startNext(ids(A), noFlights)).toBe(false);
		expect(runs.startNext(ids(), noFlights)).toBe(false);
	});

	it('does not count skipped closed competitions as unsearched', () => {
		const [open, closed, other] = [A, B, C];
		const runs = trackFlightRuns([open, closed, other]);
		runs.finish(ids(open), ids(open, closed));
		expect(runs.startNext(ids(open, closed), noFlights)).toBe(false);
		expect(runs.startNext(ids(open, closed, other), noFlights)).toBe(true);
		expect(runs.unsearched).toEqual([other]);
	});

	it('retries failed lookups, in list order, but never starts a run just for them', () => {
		const runs = trackFlightRuns([A, B, C]);
		runs.finish(ids(A, B), ids(A, B));
		expect(runs.startNext(ids(A, B), failedFor(B))).toBe(false);
		expect(runs.startNext(ids(A, B, C), failedFor(B))).toBe(true);
		expect(runs.unsearched).toEqual([B, C]);
	});

	it('searches a hidden competition once it is opened in the drawer', () => {
		const runs = trackFlightRuns([A, B, C]);
		const filter = ids(A);
		runs.finish(ids(A), filter);
		expect(runs.startNext(new Set([...filter, B.id]), noFlights)).toBe(true);
		expect(runs.unsearched).toContain(B);

		runs.finish(ids(B), new Set([...filter, B.id]));
		expect(runs.startNext(new Set([...filter, B.id]), noFlights)).toBe(false);
	});

	it('searches nothing twice when an event is shown, hidden and shown again', () => {
		const runs = trackFlightRuns([A, B, C]);
		const searched: string[] = [];
		const run = (shown: Set<string>) => {
			const found = runs.unsearched.filter((c) => shown.has(c.id));
			searched.push(...found.map((c) => c.id));
			runs.finish(ids(...found), shown);
		};
		run(ids(A));
		for (const shown of [ids(A, B), ids(A), ids(A, B), ids(B), ids(A, B, C), ids(A), ids(C)]) {
			if (runs.startNext(shown, noFlights)) run(shown);
		}
		expect(searched).toEqual(['a', 'b', 'c']);
	});

	it('keeps the result of a competition that was hidden before its search ended', () => {
		const runs = trackFlightRuns([A, B]);
		runs.finish(ids(A, B), ids(A));
		expect(runs.startNext(ids(A, B), noFlights)).toBe(false);
	});
});
