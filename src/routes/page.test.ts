import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ts from 'typescript';
import { preferences } from '$lib/stores/preferences.svelte';
import { makeCompetition, makeFlightResult, makeWCIF } from '$lib/test-utils/fixtures';

// Required, because importing it makes Vite transform the whole compiler first.
const { compileModule } = createRequire(import.meta.url)('svelte/compiler');

// Tests have no DOM here, and seeing which requests the page sends doesn't take one. So this
// runs the page's real script, without its markup, with Svelte compiled for the browser.
const script = readFileSync(new URL('+page.svelte', import.meta.url), 'utf8')
	.match(/<script lang="ts">(.*?)<\/script>/s)![1]
	.concat('Object.assign(exports, { toggleEvent, openDrawer: (id) => (drawerCompId = id) });');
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

/** Each on its own day, so that the return date of a lookup tells which one it is for. */
const comps = ['333', 'clock', '333mbf'].map((event, i) => {
	const date = `2025-09-0${i + 1}`;
	return makeCompetition({ id: event, event_ids: [event], start_date: date, end_date: date });
});

/** In order: `details 333` when details arrive, `flights 333` when the first lookup goes out. */
let log: string[];
let cancelled: number;
let repeated: number;
let page: { toggleEvent(id: string): void; openDrawer(id: string): void; close(): void };

function openPage(filter = '') {
	const search = `?start=2025-09-01&end=2025-09-30${filter}`;
	const location = { search, pathname: '/' };
	vi.stubGlobal('window', Object.assign(new EventTarget(), { location }));
	page = {} as typeof page;
	runScript($, (id: string) => modules[id], page);
}

beforeEach(() => {
	vi.useFakeTimers({ now: new Date('2025-07-01T00:00:00Z') });
	preferences.update({ homeAirport: 'JFK', homeLatitude: 40.6, homeLongitude: -73.8 });
	log = [];
	cancelled = 0;
	repeated = 0;
	const seen = new Set<string>();

	vi.stubGlobal('history', { replaceState: vi.fn() });
	vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
		const { pathname, searchParams } = new URL(url, 'http://localhost');
		if (pathname === '/api/competitions') {
			return Response.json({ competitions: comps.map((c) => ({ ...c, wcif: null })) });
		}
		const isFlights = pathname === '/api/flights';
		const comp = comps.find((c) =>
			isFlights
				? Date.parse(searchParams.get('returnDate')!) === Date.parse(c.end_date) + 86_400_000
				: pathname === `/api/wcif/${c.id}`
		);
		if (!comp) return new Response(null, { status: 404 });
		if (seen.has(url)) repeated++;
		seen.add(url);
		const { id } = comp;
		// Quick first prices ask about several airports at once, and don't wait for the details.
		const isFirstPrice = searchParams.get('destination')?.includes(',');
		if (isFlights && !isFirstPrice && !log.includes(`flights ${id}`)) log.push(`flights ${id}`);
		await new Promise((resolve) => setTimeout(resolve, 1000));
		if (init?.signal?.aborted) cancelled++;
		if (!isFlights) {
			log.push(`details ${id}`);
			return Response.json({ wcif: makeWCIF({ id }) });
		}
		const origin = searchParams.get('origin')!;
		const destination = searchParams.get('destination')!;
		return Response.json({ flights: [makeFlightResult({ origin, destination })] });
	});
});

afterEach(() => {
	page.close();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	preferences.reset();
});

describe('which flights the page searches', () => {
	const searchEnds = () => vi.advanceTimersByTimeAsync(60_000);

	it('searches every competition without an event filter', async () => {
		openPage();
		await searchEnds();
		expect(log.toSorted()).toEqual([
			'details 333',
			'details 333mbf',
			'details clock',
			'flights 333',
			'flights 333mbf',
			'flights clock'
		]);
	});

	it('searches what a filter change newly shows, once its details are in', async () => {
		openPage('&events=clock');
		await searchEnds();
		expect(log).toEqual(['details clock', 'flights clock']);

		page.toggleEvent('333');
		await searchEnds();
		expect(log.slice(2)).toEqual(['details 333', 'flights 333']);

		page.toggleEvent('333');
		await searchEnds();
		page.toggleEvent('333');
		await searchEnds();
		expect(log).toHaveLength(4);
		expect(repeated).toBe(0);
	});

	it('carries on with a running search when the filter changes', async () => {
		openPage('&events=clock');
		await vi.advanceTimersByTimeAsync(1500);
		expect(log).toEqual(['details clock', 'flights clock']);

		page.toggleEvent('333');
		await searchEnds();
		expect(log.slice(2)).toEqual(['details 333', 'flights 333']);
		expect({ cancelled, repeated }).toEqual({ cancelled: 0, repeated: 0 });
	});

	it('searches a hidden competition once its details panel is open', async () => {
		openPage('&events=clock');
		await searchEnds();
		page.openDrawer('333mbf');
		await searchEnds();
		expect(log).toEqual(['details clock', 'flights clock', 'flights 333mbf']);
	});
});
