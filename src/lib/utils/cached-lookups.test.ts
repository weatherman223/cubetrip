import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createCachedFetch } from './cached-lookups';

const url = (i: number) => `/api/flights?origin=DEN&destination=${i}`;
const flights = (query: string) => ({ status: 200, body: { flights: [], query } });
const batches = () =>
	vi.mocked(fetch).mock.calls.map(([, init]) => JSON.parse(init!.body as string) as string[]);

/** Looks up `count` routes at the same moment. Each settles as its answer's body, or null. */
async function lookUp(cachedFetch: ReturnType<typeof createCachedFetch>, count: number) {
	const lookups = Array.from({ length: count }, (_, i) =>
		cachedFetch(url(i)).then(
			(res) => res.json(),
			() => null
		)
	);
	await vi.runAllTimersAsync();
	return Promise.all(lookups);
}

describe('createCachedFetch', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		const answerAll = async (_url: unknown, init?: RequestInit) =>
			new Response(JSON.stringify(JSON.parse(init!.body as string).map(flights)));
		vi.stubGlobal('fetch', vi.fn(answerAll));
	});
	afterEach(() => {
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('sends lookups made at the same moment together, up to 120 per request', async () => {
		const answers = await lookUp(createCachedFetch(), 250);
		expect(batches().map((b) => b.length)).toEqual([120, 120, 10]);
		expect(answers).toMatchObject(
			Array.from({ length: 250 }, (_, i) => ({ query: `origin=DEN&destination=${i}` }))
		);
	});

	it('has at most 6 requests open, and sends none of the rest once one failed', async () => {
		const answer = vi.mocked(fetch).getMockImplementation()!;
		let open = 0;
		let most = 0;
		let failing = false;
		vi.mocked(fetch).mockImplementation(async (...request) => {
			most = Math.max(most, ++open);
			await new Promise((resolve) => setTimeout(resolve, 100));
			open--;
			return failing ? new Response('', { status: 500 }) : answer(...request);
		});
		expect(await lookUp(createCachedFetch(), 1000)).not.toContain(null);
		expect(fetch).toHaveBeenCalledTimes(9);
		expect(most).toBe(6);

		failing = true;
		expect(await lookUp(createCachedFetch(), 1000)).toEqual(Array(1000).fill(null));
		expect(fetch).toHaveBeenCalledTimes(9 + 6);
	});

	it('answers like fetch does, also for a cached failure', async () => {
		const failure = { status: 503, body: { fallbackUrl: 'https://google.test' } };
		vi.mocked(fetch).mockResolvedValue(new Response(JSON.stringify([flights('x'), failure, null])));
		const cachedFetch = createCachedFetch();
		const lookups = Promise.allSettled([0, 1, 2].map((i) => cachedFetch(url(i))));
		await vi.runAllTimersAsync();
		const [found, failed, missing] = await lookups;
		expect(found).toMatchObject({ value: { ok: true, status: 200 } });
		expect(failed).toMatchObject({ value: { ok: false, status: 503 } });
		expect(missing.status).toBe('rejected');
	});

	const reply =
		(body: unknown, status = 200) =>
		async () =>
			new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
	it.each([
		['an old server without this route', reply('<h1>404</h1>', 404)],
		['a server error', reply({}, 500)],
		['a login page', reply('<html>')],
		['JSON that is not a list', reply({ answers: [] })],
		['a list that is too short', reply([])],
		['a list of something else', reply(['x', 'x'])],
		[
			'flights in another shape',
			reply([flights('x'), flights('x')].map((a) => ({ ...a, body: 5 })))
		],
		['an unexpected status', reply([400, 500].map((status) => ({ status, body: {} })))],
		['a server that never answers', () => new Promise<Response>(() => {})]
	])('finds nothing cached after %s', async (_, respond) => {
		// Real fetches reject when aborted.
		vi.mocked(fetch).mockImplementation((_url, init) => {
			const aborted = new Promise<never>((_, reject) =>
				init!.signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))
			);
			return Promise.race([respond(), aborted]);
		});
		const cachedFetch = createCachedFetch();
		expect(await lookUp(cachedFetch, 2)).toEqual([null, null]);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('does not ask again once a request failed', async () => {
		vi.mocked(fetch).mockImplementation(reply({}, 500));
		const cachedFetch = createCachedFetch();
		await lookUp(cachedFetch, 2);
		expect(await lookUp(cachedFetch, 2)).toEqual([null, null]);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('waits out a busy server, and gives up after 7 seconds', async () => {
		const busy = reply({}, 429);
		vi.mocked(fetch).mockImplementationOnce(busy).mockImplementationOnce(busy);
		const start = Date.now();
		expect(await lookUp(createCachedFetch(), 1)).not.toEqual([null]);
		expect(Math.round((Date.now() - start) / 1000)).toBe(3);

		vi.mocked(fetch).mockClear().mockImplementation(busy);
		expect(await lookUp(createCachedFetch(), 1)).toEqual([null]);
		expect(fetch).toHaveBeenCalledTimes(4);
	});

	it('waits out a lost connection', async () => {
		vi.stubGlobal('window', new EventTarget());
		const answer = vi.mocked(fetch).getMockImplementation()!;
		const isBackAt = Date.now() + 20_000;
		vi.mocked(fetch).mockImplementation(async (url, init) => {
			if (Date.now() < isBackAt) throw new TypeError('Failed to fetch');
			return url === '/api/health' ? new Response('{}') : answer(url, init);
		});
		expect(await lookUp(createCachedFetch(), 1)).not.toEqual([null]);
	});

	it('stops when the search is cancelled', async () => {
		const controller = new AbortController();
		vi.mocked(fetch).mockImplementation(async () => {
			controller.abort();
			throw new TypeError('Failed to fetch');
		});
		expect(await lookUp(createCachedFetch(controller.signal), 1)).toEqual([null]);
		expect(fetch).toHaveBeenCalledTimes(1);
	});
});
