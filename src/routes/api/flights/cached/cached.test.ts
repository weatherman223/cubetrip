import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import { rmSync } from 'node:fs';
import { dirname } from 'node:path';
import { makeEvent, makeFlightResult } from '$lib/test-utils/fixtures';

// The real cache in a temporary file. Hoisted because it opens as soon as it's imported.
const dbPath = await vi.hoisted(async () => {
	const { mkdtempSync } = await import('node:fs');
	const { tmpdir } = await import('node:os');
	const { join } = await import('node:path');
	return (process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), 'cached-flights-')), 'cache.db'));
});

vi.mock('$lib/server/flights', () => ({ flightProvider: { searchFlights: vi.fn() } }));

import { POST } from './+server';
import { GET } from '../+server';
import { flightProvider } from '$lib/server/flights';
import { deleteCache, setCache } from '$lib/server/cache';

const HOUR = 60 * 60 * 1000;
const cachedFlights = { flights: [makeFlightResult()], fetchedAt: '2026-12-31T20:00:00.000Z' };
const keys: string[] = [];
function cache(key: string, value: unknown, ttlMs = HOUR) {
	keys.push(key);
	setCache(key, value, ttlMs);
}

const route = (destination: string) => ({
	origin: 'DEN',
	destination,
	departDate: '2027-01-08',
	returnDate: '2027-01-11'
});
const keyOf = (destination: string) => `DEN:${destination}:2027-01-08:2027-01-11`;
const queryOf = (params: Record<string, string>) => new URLSearchParams(params).toString();

function post(body: unknown): Promise<Response> {
	const url = new URL('http://localhost/api/flights/cached');
	const request = new Request(url, { method: 'POST', body: JSON.stringify(body) });
	return Promise.resolve(POST({ request, url } as Parameters<typeof POST>[0]));
}

describe('POST /api/flights/cached', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z'), toFake: ['Date'] });
		vi.mocked(flightProvider.searchFlights).mockReset().mockRejectedValue(new Error('scraped!'));
	});
	afterEach(() => {
		vi.useRealTimers();
		for (const key of keys.splice(0)) deleteCache(key);
	});
	afterAll(() => rmSync(dirname(dbPath), { recursive: true, force: true }));

	it('gives the answers of /api/flights, or null where that would contact Google', async () => {
		cache(`flights:${keyOf('LAX')}`, cachedFlights);
		cache(`flights:empty:${keyOf('SFO')}`, true);
		cache(`flights:fail:${keyOf('SAN')}`, true);
		cache(`flights:${keyOf('LAX')}:EUR`, { ...cachedFlights, fetchedAt: 'in euros' });
		cache(`flights:${keyOf('SEA')}`, cachedFlights, -1);
		const cached: Record<string, string>[] = [
			route('LAX'),
			route('SFO'),
			route('SAN'),
			{ ...route('LAX'), currency: 'EUR' },
			{ ...route('LAX'), maxStops: '0' }
		];
		const notCached = [route('JFK'), route('SEA'), { ...route('LAX'), nocache: '1' }];

		const res = await post([...cached, ...notCached].map(queryOf));
		expect(res.status).toBe(200);
		const answers = await res.json();
		expect(answers.slice(cached.length)).toEqual([null, null, null]);
		for (const [i, params] of cached.entries()) {
			const single = await GET(makeEvent('/api/flights', params));
			expect(answers[i]).toEqual({ status: single.status, body: await single.json() });
		}
		expect(answers.map((a: { status: number } | null) => a?.status)).toEqual([
			...[200, 200, 503, 200, 200],
			...[undefined, undefined, undefined]
		]);
		expect(flightProvider.searchFlights).not.toHaveBeenCalled();
	});

	it('checks every lookup like /api/flights does', async () => {
		const res = await post([queryOf({ ...route('LAX'), origin: 'DENV' }), 'nonsense', 5]);
		const answers = (await res.json()) as Array<{ status: number }>;
		expect(answers.map((a) => a.status)).toEqual([400, 400, 400]);
	});

	it('rejects more than 120 lookups, and anything but a list', async () => {
		const query = queryOf(route('LAX'));
		expect((await post(Array(120).fill(query))).status).toBe(200);
		for (const body of [Array(121).fill(query), {}, null, 'x']) {
			expect((await post(body)).status).toBe(400);
		}
	});

	it('cuts an answer short at 1MB, as valid JSON', async () => {
		const large = { ...cachedFlights, padding: 'x'.repeat(300_000) };
		const airports = ['LAX', 'SFO', 'SAN', 'JFK', 'SEA'];
		for (const airport of airports) cache(`flights:${keyOf(airport)}`, large);
		const text = await (await post(airports.map((a) => queryOf(route(a))))).text();
		expect(text.length).toBeLessThan(1_000_100);
		expect(JSON.parse(text).map((a: unknown) => a !== null)).toEqual([
			...[true, true, true],
			...[false, false]
		]);
	});

	it('stops reading a request that is larger than any valid one', async () => {
		const url = new URL('http://localhost/api/flights/cached');
		const send = (request: unknown) => POST({ request, url } as Parameters<typeof POST>[0]);
		// With a length, as browsers send it, nothing is read at all.
		const unread = { headers: new Headers({ 'content-length': '20001' }) };
		expect((await send(unread)).status).toBe(400);

		// Without one, it stops soon after the limit, however much is still coming.
		let sent = 0;
		const endless = new ReadableStream({
			pull(stream) {
				sent += 5000;
				stream.enqueue(new Uint8Array(5000).fill(32));
			}
		});
		const init = { method: 'POST', body: endless, duplex: 'half' } as RequestInit;
		expect((await send(new Request(url, init))).status).toBe(400);
		expect(sent).toBeLessThan(40_000);
	});

	it('turns requests away while 30 are being answered, then accepts them again', async () => {
		const queries = [queryOf(route('LAX'))];
		const responses = await Promise.all(Array.from({ length: 40 }, () => post(queries)));
		expect(responses.filter((r) => r.status === 200)).toHaveLength(30);
		expect(responses.filter((r) => r.status === 429)).toHaveLength(10);
		expect((await post(queries)).status).toBe(200);
	});

	it('gives other requests a turn in between, however many arrive', async () => {
		let turns = 0;
		let busy = true;
		const others = (async () => {
			for (; busy; turns++) await new Promise((resolve) => setImmediate(resolve));
		})();
		const full = Array(120).fill(queryOf(route('LAX')));
		await Promise.all(Array.from({ length: 5 }, () => post(full)));
		busy = false;
		await others;
		// 5 requests in turns of 25 lookups each.
		expect(turns).toBeGreaterThanOrEqual(25);
	});
});
