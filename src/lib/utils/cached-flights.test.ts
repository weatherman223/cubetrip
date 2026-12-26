import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
	flightRouteKey,
	loadCachedFlights,
	noteRouteRefreshed,
	type CachedFlightsRequest
} from './cached-flights';

const search = { origins: ['DEN'], firstDay: 1, lastDay: 3 };
const makeComps = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `C${i}` }));
// The start date carries the comp's number so tests can tell who a batch is for.
const describeTrip = ({ id }: { id: string }) => ({
	startDate: id,
	returnDate: '2027-01-11',
	airports: ['LAX']
});
const routeOf = (id: string) => flightRouteKey('DEN', 'LAX', id, '2027-01-11');

const requests = () =>
	vi
		.mocked(fetch)
		.mock.calls.filter(([url]) => url === '/api/flights/cached')
		.map(([, init]) => JSON.parse(init!.body as string) as CachedFlightsRequest);
const requestedIds = () => requests().map((r) => r.trips.map((t) => t.startDate));

/** Answers every trip in the batch with its own id as the body. */
function answerAll(expiresInMs = 60_000) {
	return async (_url: unknown, init?: RequestInit) => {
		const { trips } = JSON.parse(init!.body as string) as CachedFlightsRequest;
		const answers = trips.map((t) => ({
			route: routeOf(t.startDate),
			status: 200,
			body: t.startDate,
			expiresInMs
		}));
		return new Response(JSON.stringify({ answers }));
	};
}

const hangUntilAborted = (_url: unknown, init?: RequestInit) =>
	new Promise<Response>((_, reject) =>
		init!.signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))
	);

describe('loadCachedFlights', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date('2027-01-01T00:00:00Z') });
		vi.stubGlobal('fetch', vi.fn(answerAll()));
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('asks for many competitions per request and stays two batches ahead', async () => {
		const comps = makeComps(200);
		const cached = loadCachedFlights(comps, search, { describeTrip });
		expect(fetch).not.toHaveBeenCalled();

		await cached.ready(comps[0]);
		expect(requestedIds().map((ids) => ids.length)).toEqual([40, 40, 40]);
		expect(cached.get(routeOf('C0'))?.body).toBe('C0');

		for (const comp of comps) await cached.ready(comp);
		expect(requestedIds().flat()).toEqual(comps.map((c) => c.id));
		expect(cached.get(routeOf('C199'))?.body).toBe('C199');
	});

	it('works in any search order without asking for a competition twice', async () => {
		const comps = makeComps(200);
		const cached = loadCachedFlights(comps, search, { describeTrip });
		for (const comp of [...comps].reverse()) {
			await cached.ready(comp);
			expect(cached.get(routeOf(comp.id))?.body).toBe(comp.id);
		}
		const asked = requestedIds().flat();
		expect(new Set(asked).size).toBe(asked.length);
		expect(asked).toHaveLength(200);
	});

	it('asks for the top of the screen first, in the order it has at each batch', async () => {
		const comps = makeComps(160);
		const ids = comps.map((c) => c.id);
		const rankOf = (order: string[]) => new Map(order.map((id, i) => [id, i]));
		let rank = rankOf([...ids].reverse());
		const cached = loadCachedFlights(comps, search, { describeTrip, getRank: () => rank });

		await cached.ready(comps[159]);
		expect(requestedIds().flat()).toEqual([...ids].reverse().slice(0, 120));
		// Re-sorted since: C39 is on top now, and C5 is filtered out so it goes last.
		rank = rankOf(ids.slice(0, 40).reverse());
		rank.delete('C5');
		await cached.ready(comps[39]);
		expect(requestedIds()).toHaveLength(4);
		expect(requestedIds()[3].slice(0, 2)).toEqual(['C39', 'C38']);
		expect(requestedIds()[3].at(-1)).toBe('C5');
	});

	it('makes batches smaller for more homes and days, and asks for at most 10 homes', async () => {
		const comps = makeComps(50);
		await loadCachedFlights(comps, { ...search, origins: ['DEN', 'COS'] }, { describeTrip }).ready(
			comps[0]
		);
		expect(requests()[0].trips).toHaveLength(20);

		vi.mocked(fetch).mockClear();
		const homes = Array.from({ length: 12 }, (_, i) => `AA${String.fromCharCode(65 + i)}`);
		await loadCachedFlights(comps, { ...search, origins: homes }, { describeTrip }).ready(comps[0]);
		expect(requests()[0].origins).toEqual(homes.slice(0, 10));
		expect(requests()[0].trips).toHaveLength(4);

		vi.mocked(fetch).mockClear();
		const week = { origins: ['DEN'], firstDay: 1, lastDay: 7 };
		await loadCachedFlights(comps, week, { describeTrip }).ready(comps[0]);
		expect(requests()[0].trips).toHaveLength(17);
	});

	it('leaves out competitions that will be skipped', async () => {
		const comps = makeComps(4);
		const isSkipped = (c: { id: string }) => c.id === 'C1';
		await loadCachedFlights(comps, search, { describeTrip, isSkipped }).ready(comps[0]);
		expect(requestedIds()).toEqual([['C0', 'C2', 'C3']]);
	});

	it('keeps competitions that a filter hides in line, and asks for them once it shows them', async () => {
		const comps = makeComps(100);
		let hidden = (n: number) => n >= 10;
		const isWanted = (c: { id: string }) => !hidden(Number(c.id.slice(1)));
		const cached = loadCachedFlights(comps, search, { describeTrip, isWanted });
		for (const comp of comps.slice(0, 10)) await cached.ready(comp);
		expect(requestedIds().map((ids) => ids.length)).toEqual([10]);

		hidden = (n) => n < 10;
		for (const comp of comps.slice(10)) {
			await cached.ready(comp);
			expect(cached.get(routeOf(comp.id))?.body).toBe(comp.id);
		}
		expect(requestedIds().map((ids) => ids.length)).toEqual([10, 40, 40, 10]);
		expect(requestedIds().flat()).toEqual(comps.map((c) => c.id));
	});

	it.each([
		['an error response', async () => new Response('{}', { status: 500 })],
		['something that is not JSON', async () => new Response('<html>')],
		['JSON of another shape', async () => new Response('{"flights":[]}')]
	])('has no answers, and does not throw, after %s', async (_, respond) => {
		vi.mocked(fetch).mockImplementation(respond);
		const comps = makeComps(3);
		const cached = loadCachedFlights(comps, search, { describeTrip });
		await cached.ready(comps[0]);
		expect(cached.get(routeOf('C0'))).toBeUndefined();
	});

	describe('after losing a batch', () => {
		const lose = async () => Promise.reject(new TypeError('Failed to fetch'));
		const cutOff = async () => {
			const lostHalfway = new ReadableStream({
				start: (stream) => stream.error(new TypeError('network error'))
			});
			return new Response(lostHalfway);
		};
		const busy = async () => new Response('{}', { status: 429 });

		/** How long a search waits for its first competition, in ms. */
		async function waitForFirst(cached: ReturnType<typeof loadCachedFlights<{ id: string }>>) {
			const start = Date.now();
			let waited: number | undefined;
			void cached.ready({ id: 'C0' }).then(() => (waited = Date.now() - start));
			for (let i = 0; i < 30 && waited === undefined; i++) await vi.advanceTimersByTimeAsync(500);
			return waited;
		}

		it.each([
			['never arrived', lose],
			['was cut off', cutOff],
			['was refused by a busy server', busy]
		])('waits a second and asks again when it %s', async (_, respond) => {
			vi.mocked(fetch).mockImplementationOnce(respond);
			const cached = loadCachedFlights(makeComps(40), search, { describeTrip });
			expect(await waitForFirst(cached)).toBe(1000);
			expect(cached.get(routeOf('C39'))).toBeDefined();
			expect(fetch).toHaveBeenCalledTimes(2);
		});

		it.each([
			['cut off every time', cutOff, true, 1000],
			['refused every time', busy, true, 1000],
			['the only thing that fails', lose, true, 1000],
			['lost because nothing answers', lose, false, 10_000]
		])('lets the search go on without it when %s', async (_, respond, isServerUp, wait) => {
			vi.mocked(fetch).mockImplementation(async (url) =>
				url === '/api/health' && isServerUp ? new Response('{}') : respond()
			);
			const cached = loadCachedFlights(makeComps(40), search, { describeTrip });
			expect(await waitForFirst(cached)).toBe(wait);
			expect(cached.get(routeOf('C0'))).toBeUndefined();

			// It keeps asking for about a minute, for what the search has not reached yet.
			await cached.ready({ id: 'C1' });
			await vi.advanceTimersByTimeAsync(10 * 60_000);
			expect(requestedIds()).toHaveLength(14);
			expect(requestedIds().at(-1)).toHaveLength(38);
			expect(requestedIds().at(-1)?.[0]).toBe('C2');
		});

		it.each([
			['an error', async () => new Response('{}', { status: 500 })],
			['something that is not JSON', async () => new Response('<html>')]
		])('does not ask again after %s', async (_, respond) => {
			vi.mocked(fetch).mockImplementation(respond);
			const cached = loadCachedFlights(makeComps(40), search, { describeTrip });
			expect(await waitForFirst(cached)).toBe(0);
			await vi.advanceTimersByTimeAsync(60_000);
			expect(fetch).toHaveBeenCalledTimes(1);
		});

		it('asks again as soon as the browser is back online', async () => {
			const browser = Object.assign(new EventTarget(), { navigator: { onLine: false } });
			vi.stubGlobal('window', browser);
			vi.mocked(fetch).mockImplementationOnce(lose);
			const cached = loadCachedFlights(makeComps(40), search, { describeTrip });
			const ready = cached.ready({ id: 'C0' });
			await vi.advanceTimersByTimeAsync(7000);
			expect(fetch).toHaveBeenCalledTimes(1);

			browser.dispatchEvent(new Event('online'));
			await ready;
			expect(cached.get(routeOf('C0'))).toBeDefined();
		});

		it('stops asking once everything in it was searched, or the search is cancelled', async () => {
			vi.mocked(fetch).mockImplementation(async (url) =>
				url === '/api/health' ? new Response('{}') : cutOff()
			);
			const comps = makeComps(3);
			const controller = new AbortController();
			const { signal } = controller;
			const cached = loadCachedFlights(comps, search, { describeTrip, signal });
			const all = Promise.all(comps.map((c) => cached.ready(c)));
			await vi.advanceTimersByTimeAsync(1000);
			await all;
			await vi.advanceTimersByTimeAsync(60_000);
			expect(requests()).toHaveLength(2);

			const next = loadCachedFlights(comps, search, { describeTrip, signal });
			const ready = next.ready(comps[0]);
			await vi.advanceTimersByTimeAsync(500);
			controller.abort();
			await ready;
			await vi.advanceTimersByTimeAsync(60_000);
			expect(requests()).toHaveLength(3);
		});
	});

	it('stops waiting for a server that never answers after 3 seconds', async () => {
		vi.mocked(fetch).mockImplementation(hangUntilAborted);
		const comps = makeComps(100);
		const cached = loadCachedFlights(comps, search, { describeTrip });
		const done = vi.fn();
		// The later batches were requested at the same time, so they add no further wait.
		void Promise.all(comps.map((c) => cached.ready(c))).then(done);
		await vi.advanceTimersByTimeAsync(2999);
		expect(done).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(done).toHaveBeenCalled();
	});

	it('gives a slow download more time than a silent server', async () => {
		vi.mocked(fetch).mockImplementation(async (url, init) => {
			const answered = await answerAll()(url, init);
			return {
				ok: true,
				json: () => new Promise((resolve) => setTimeout(() => resolve(answered.json()), 10_000))
			} as Response;
		});
		const comps = makeComps(1);
		const cached = loadCachedFlights(comps, search, { describeTrip });
		const ready = cached.ready(comps[0]);
		await vi.advanceTimersByTimeAsync(10_000);
		await ready;
		expect(cached.get(routeOf('C0'))?.body).toBe('C0');
	});

	it('cancels its request when the search is cancelled', async () => {
		vi.mocked(fetch).mockImplementation(hangUntilAborted);
		const controller = new AbortController();
		const comps = makeComps(100);
		const cached = loadCachedFlights(comps, search, { describeTrip, signal: controller.signal });
		const ready = cached.ready(comps[0]);
		controller.abort();
		await ready;
		const before = vi.mocked(fetch).mock.calls.length;
		await cached.ready(comps[99]);
		expect(fetch).toHaveBeenCalledTimes(before);
	});

	it('stops using an answer once it expires', async () => {
		vi.mocked(fetch).mockImplementation(answerAll(5000));
		const comps = makeComps(1);
		const cached = loadCachedFlights(comps, search, { describeTrip });
		await cached.ready(comps[0]);
		vi.advanceTimersByTime(5000);
		expect(cached.get(routeOf('C0'))).toBeDefined();
		vi.advanceTimersByTime(1);
		expect(cached.get(routeOf('C0'))).toBeUndefined();
	});

	it('never brings back flights from before a refresh', async () => {
		const comps = makeComps(2);
		const cached = loadCachedFlights(comps, search, { describeTrip });
		await cached.ready(comps[0]);
		vi.advanceTimersByTime(1000);
		noteRouteRefreshed(routeOf('C0'));
		expect(cached.get(routeOf('C0'))).toBeUndefined();
		expect(cached.get(routeOf('C1'))).toBeDefined();

		// A search started later reads the refreshed flights from the server again.
		vi.advanceTimersByTime(1000);
		const next = loadCachedFlights(comps, search, { describeTrip });
		await next.ready(comps[0]);
		expect(next.get(routeOf('C0'))).toBeDefined();
	});
});
