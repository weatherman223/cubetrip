import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { preferences } from '$lib/stores/preferences.svelte';
import { makeCompetition, makeFlightResult, makeWCIF } from '$lib/test-utils/fixtures';
import type { CompFlightData } from '$lib/types';
import { findNearestAirports } from '$lib/utils/airport-lookup';
import { shiftDate } from '$lib/utils/flight-search';

// Required, because importing it makes Vite transform the whole compiler first.
const { compileModule } = createRequire(import.meta.url)('svelte/compiler');

// Runs the page's real script, without its markup, with Svelte compiled for the browser.
const script = readFileSync(new URL('+page.svelte', import.meta.url), 'utf8')
	.match(/<script lang="ts">(.*?)<\/script>/s)![1]
	.concat('Object.assign(exports, { toggleEvent, flights });');
const commonjs = ts.transpileModule(script, {
	compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ESNext }
}).outputText;
const [, runtime, code] = compileModule(`exports.close = $effect.root(() => {${commonjs}});`, {
	generate: 'client'
}).js.code.match(/import \* as \$ from '(.+?)';(.*)/s)!;
const runScript = new Function('$', 'require', 'exports', code);

const load = (id: string) => import(/* @vite-ignore */ id);
const modules: Record<string, unknown> = {
	svelte: await load('../../node_modules/svelte/src/index-client.js'),
	'svelte/reactivity': await load('../../node_modules/svelte/src/reactivity/index-client.js')
};
for (const [, id] of commonjs.matchAll(/require\("(.+?)"\)/g)) modules[id] ??= await load(id);
const $ = await load(runtime);

// All have 3x3x3 at 9:00 and clock at 16:00, each on its own day, so that the return date of
// a lookup tells which one it is for.
const comps = ['A', 'B', 'C'].map((id, i) => {
	const date = `2025-09-0${i + 1}`;
	return makeCompetition({ id, event_ids: ['333', 'clock'], start_date: date, end_date: date });
});
const details = ({ id, start_date }: (typeof comps)[number]) => {
	const activities = [
		['333', '09'],
		['clock', '16']
	].map(([event, hour], i) => ({
		id: i,
		name: event,
		activityCode: `${event}-r1`,
		startTime: `${start_date}T${hour}:00:00Z`,
		endTime: `${start_date}T${hour}:30:00Z`,
		childActivities: []
	}));
	const venue = { id: 1, name: 'V', timezone: 'UTC', rooms: [{ id: 1, name: 'R', activities }] };
	const schedule = { startDate: start_date, numberOfDays: 1, venues: [venue] };
	return makeWCIF({ id, schedule } as unknown as Parameters<typeof makeWCIF>[0]);
};

const [nearest] = findNearestAirports(comps[0].latitude_degrees, comps[0].longitude_degrees, 1);

let page: {
	toggleEvent(id: string): void;
	flights: ReadonlyMap<string, CompFlightData>;
	close(): void;
};
/** How often each competition was searched since the first search. */
let searches: Record<string, number>;
/** What the server answers for flights to one competition instead of the usual fares. */
let broken: Record<string, () => Response>;

const prices = () => comps.map(({ id }) => page.flights.get(id)?.primary?.flight.price);
const wait = (seconds: number) => vi.advanceTimersByTimeAsync(seconds * 1000);
const home = { homeAirport: 'JFK', homeLatitude: 40.6, homeLongitude: -73.8 };

beforeEach(async () => {
	vi.useFakeTimers({ now: new Date('2025-07-01T00:00:00Z') });
	preferences.update({ ...home, maxDaysBeforeComp: 2 });
	broken = {};

	vi.stubGlobal('history', { replaceState: vi.fn() });
	vi.stubGlobal('fetch', async (url: string) => {
		const { pathname, searchParams } = new URL(url, 'http://localhost');
		if (pathname === '/api/competitions') {
			return Response.json({ competitions: comps.map((c) => ({ ...c, wcif: null })) });
		}
		await new Promise((resolve) => setTimeout(resolve, 1000));
		const comp = comps.find(({ id }) => pathname === `/api/wcif/${id}`);
		if (comp) return Response.json({ wcif: details(comp) });

		const { origin, destination, departDate, returnDate } = Object.fromEntries(searchParams);
		const to = comps.find((c) => shiftDate(c.end_date, 1) === returnDate);
		if (pathname !== '/api/flights' || !to) return new Response(null, { status: 404 });
		if (destination.includes(',')) return Response.json({ flights: [] });
		// Leaving the day before lands at noon: too late for 3x3x3, in time for clock.
		const isDayBefore = shiftDate(to.start_date, -1) === departDate;
		if (isDayBefore && destination === nearest.airport.iata) searches[to.id]++;
		const arrivalTime = `${isDayBefore ? to.start_date : departDate}T12:00:00`;
		const price = isDayBefore ? 100 : 300;
		const flight = makeFlightResult({ origin, destination, arrivalTime, price });
		return broken[to.id]?.() ?? Response.json({ flights: [flight] });
	});

	const location = { search: '?start=2025-09-01&end=2025-09-30', pathname: '/' };
	vi.stubGlobal('window', Object.assign(new EventTarget(), { location }));
	page = {} as typeof page;
	searches = { A: 0, B: 0, C: 0 };
	runScript($, (id: string) => modules[id], page);
	await wait(60);
	expect(prices()).toEqual([300, 300, 300]);
	searches = { A: 0, B: 0, C: 0 };
});

afterEach(() => {
	page.close();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	preferences.reset();
});

describe('choosing flights again after the event filter changed', () => {
	it('searches each card once more', async () => {
		page.toggleEvent('clock');
		await wait(60);
		expect(prices()).toEqual([100, 100, 100]);
		expect(searches).toEqual({ A: 1, B: 1, C: 1 });
	});

	it('goes on if the filter changes while a card is searched', async () => {
		page.toggleEvent('clock');
		await wait(1.5);
		page.toggleEvent('clock');
		await wait(60);
		// A came back with flights for clock only. B and C were never outdated again.
		expect(prices()).toEqual([300, 300, 300]);
		expect(searches).toEqual({ A: 2, B: 0, C: 0 });
	});

	it('stops by itself if no search is possible, and works again afterwards', async () => {
		page.toggleEvent('clock');
		preferences.update({ homeAirport: null });
		await wait(60);
		expect(prices()).toEqual([300, 300, 300]);
		expect(searches).toEqual({ A: 0, B: 0, C: 0 });

		// The page doesn't see preferences change here, only what they are when it wakes up.
		preferences.update(home);
		page.toggleEvent('clock');
		await wait(60);
		page.toggleEvent('clock');
		await wait(60);
		expect(prices()).toEqual([100, 100, 100]);
	});

	it.each([
		['is refused', () => new Response(null, { status: 503 })],
		['breaks', () => Response.json({ flights: [null] })]
	])(
		'tries a card once if its search %s, keeps its fare and does the others',
		async (_, answer) => {
			broken = { B: answer };
			page.toggleEvent('clock');
			await wait(300);
			expect(prices()).toEqual([100, 300, 100]);
			expect(searches).toEqual({ A: 1, B: 1, C: 1 });
		}
	);

	it('tries a card whose search broke again after the next change', async () => {
		broken = { B: () => Response.json({ flights: [null] }) };
		page.toggleEvent('clock');
		await wait(60);
		broken = {};
		page.toggleEvent('clock');
		await wait(60);
		page.toggleEvent('clock');
		await wait(60);
		expect(prices()).toEqual([100, 100, 100]);
	});
});
