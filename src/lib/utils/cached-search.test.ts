import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { EnrichedCompetition } from '$lib/server/wca/types';
import { makeEnrichedCompetition, makeFlightResult } from '$lib/test-utils/fixtures';

vi.mock('./airport-lookup', () => ({
	findNearestAirports: () => ['LAX', 'SFO'].map((iata) => ({ airport: { iata }, distanceKm: 50 }))
}));

import { fetchFlightsForCompetitions, shiftDate } from './flight-search';

beforeEach(() => vi.useFakeTimers({ now: new Date('2025-07-01'), toFake: ['Date'] }));
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe('fetchFlightsForCompetitions with flights cached on the server', () => {
	/** Far enough apart that no two share a departure date. */
	const makeComps = (n: number) =>
		Array.from({ length: n }, (_, i) => {
			const start_date = shiftDate('2025-08-10', i * 5);
			const end_date = shiftDate(start_date, 1);
			return makeEnrichedCompetition({ id: `Comp${i}`, start_date, end_date });
		});
	const batchUrl = '/api/flights/cached';

	/**
	 * Serves flights for every route. The batch has those `isCached` picks, or whatever
	 * `respond` makes of its answers.
	 */
	function serve(isCached: (url: URLSearchParams) => boolean, respond = JSON.stringify) {
		const fares: Record<string, number> = { LAX: 200, SFO: 150 };
		const answer = (p: URLSearchParams) => {
			const [origin, destination] = [p.get('origin')!, p.get('destination')!];
			const day = p.get('departDate')!;
			const price = fares[destination] + Number(day.slice(-2));
			const arrivalTime = `${day}T11:30:00`;
			return {
				flights: [makeFlightResult({ origin, destination, price, arrivalTime })],
				fetchedAt: '2025-08-14T00:00:00Z',
				fallbackUrl: `https://google.test/${origin}-${destination}-${day}`
			};
		};
		const answerRequest = async (url: RequestInfo | URL, init?: RequestInit) => {
			if (url !== batchUrl) {
				const p = new URL(String(url), 'http://localhost').searchParams;
				return new Response(JSON.stringify(answer(p)));
			}
			const lookups = (JSON.parse(init!.body as string) as string[]).map(
				(query) => new URLSearchParams(query)
			);
			const answers = lookups.map((p) => (isCached(p) ? { status: 200, body: answer(p) } : null));
			return new Response(respond(answers));
		};
		vi.stubGlobal('fetch', vi.fn(answerRequest));
	}

	/** Runs a search. Returns its result, its route lookups in order and what it reported. */
	async function search(comps: ReturnType<typeof makeComps>) {
		const onUpdate = vi.fn();
		const report = vi.fn();
		const flights = await fetchFlightsForCompetitions(
			comps,
			['DEN'],
			new Map(comps.map((c) => [c.id, 2000])),
			500,
			onUpdate,
			3,
			report,
			false,
			report
		);
		const lookups = vi
			.mocked(fetch)
			.mock.calls.map(([url]) => String(url))
			.filter((url) => url !== batchUrl);
		return { flights, lookups, reported: report.mock.calls, onUpdate };
	}

	it('finds the same flights without a single route lookup', async () => {
		const comps = makeComps(30);
		serve(() => false);
		const normal = await search(comps);
		serve(() => true);
		const cached = await search(comps);

		expect(cached.flights.size).toBe(30);
		for (const [id, result] of normal.flights) expect(cached.flights.get(id)).toEqual(result);
		expect(cached.lookups).toEqual([]);
		// The live feed and day counters only follow lookups that take time.
		expect(cached.reported).toEqual([]);
		// Drawn together, not once per competition.
		expect(cached.onUpdate.mock.calls.length).toBeLessThan(10);
		expect(cached.onUpdate.mock.lastCall![0].size).toBe(30);
	});

	it('searches a competition normally when anything is missing', async () => {
		const comps = makeComps(2);
		serve(() => false);
		const normal = await search([comps[1]]);
		const missing = shiftDate(comps[1].start_date, -3);
		serve((p) => p.get('departDate') !== missing);
		const { flights, lookups, reported } = await search(comps);
		expect(flights.get('Comp1')).toEqual(normal.flights.get('Comp1'));
		expect(lookups).toEqual(normal.lookups);
		expect(reported).toEqual(normal.reported);
	});

	it.each([
		['refuses', () => 'Not found'],
		['leaves some out', (a: unknown[]) => JSON.stringify(a.slice(0, 1))],
		[
			'mixes them with something else',
			(a: unknown[]) => JSON.stringify(a.map((x, i) => (i % 2 ? x : 'x')))
		],
		[
			'sends broken flights',
			() => JSON.stringify(Array(120).fill({ status: 200, body: { flights: [null] } }))
		]
	])('searches exactly as without cached flights when the server %s', async (_, respond) => {
		const comps = makeComps(12);
		serve(() => false);
		const normal = await search(comps);
		serve(() => true, respond as typeof JSON.stringify);
		const failed = await search(comps);
		expect(failed.lookups).toEqual(normal.lookups);
		expect(failed.reported).toEqual(normal.reported);
		expect([...failed.flights]).toEqual([...normal.flights]);
	});

	it('finds every competition once while details arrive bit by bit', async () => {
		vi.useRealTimers();
		vi.useFakeTimers({ now: new Date('2025-07-01') });
		const comps = makeComps(60);
		const isClosed = (i: number) => i % 3 === 0;
		const missing = comps
			.filter((_, i) => i % 10 === 5)
			.map((comp) => shiftDate(comp.start_date, -2));
		serve((p) => !missing.includes(p.get('departDate')!));
		const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
		const answer = vi.mocked(fetch).getMockImplementation()!;
		vi.mocked(fetch).mockImplementation(async (...request) => {
			await wait(request[0] === batchUrl ? 150 : 50);
			return answer(...request);
		});
		void (async () => {
			for (const [i, comp] of comps.entries()) {
				const registrationStatus = isClosed(i) ? 'closed' : 'open';
				comp.wcif = { registrationStatus } as EnrichedCompetition['wcif'];
				await wait(40);
			}
		})();
		const search = fetchFlightsForCompetitions(
			comps,
			['DEN'],
			new Map(comps.map((c) => [c.id, 2000])),
			500,
			vi.fn(),
			3,
			undefined,
			true,
			undefined,
			undefined,
			{ detailsPending: () => comps.some((c) => !c.wcif) }
		);
		await vi.runAllTimersAsync();
		const flights = await search;
		expect(flights.size).toBe(comps.filter((_, i) => !isClosed(i)).length);
		const lookups = vi.mocked(fetch).mock.calls.flatMap(([url]) => (url === batchUrl ? [] : [url]));
		// The day before, the missing day and one earlier, each to two airports.
		expect(lookups).toHaveLength(4 * 3 * 2);
		expect(new Set(lookups).size).toBe(lookups.length);
	});

	it('leaves competitions alone whose details are still loading', async () => {
		const [comp] = makeComps(1);
		serve(() => true);
		let pending = true;
		const done = fetchFlightsForCompetitions(
			[comp],
			['DEN'],
			new Map([[comp.id, 2000]]),
			500,
			vi.fn(),
			1,
			undefined,
			false,
			undefined,
			undefined,
			{ detailsPending: () => pending }
		);
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(fetch).not.toHaveBeenCalled();
		pending = false;
		expect((await done).size).toBe(1);
	});
});
