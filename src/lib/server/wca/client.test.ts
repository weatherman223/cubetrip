import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('$lib/server/cache', () => ({
	getCache: vi.fn(() => null),
	setCache: vi.fn(),
	TTL: { COMPETITIONS: 3600000, WCIF: 7200000, REGISTRATION_STATUS: 300000, FLIGHTS: 43200000 }
}));
vi.mock('$lib/server/cache/coalesce', () => ({
	withCoalesce: vi.fn((_key: string, fn: () => Promise<unknown>) => fn())
}));
import {
	parseLinkHeader,
	WCAApiError,
	fetchCompetitions,
	fetchRegistrationStatuses,
	fetchWCIF
} from './client';
import { wcaBudget, WCA_LIST_LIMIT } from './request-budget';
import { getCache, setCache } from '$lib/server/cache';
import { makeCompetition, makeWCIF } from '$lib/test-utils/fixtures';

const WCA_API_BASE = 'https://www.worldcubeassociation.org/api/v0';

function mockFetchResponse(body: unknown, status = 200, headers: Record<string, string> = {}) {
	return Promise.resolve({
		ok: status >= 200 && status < 300,
		status,
		statusText: status === 200 ? 'OK' : 'Error',
		json: () => Promise.resolve(body),
		headers: {
			get: (name: string) => headers[name] ?? null
		}
	} as unknown as Response);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('fetch', vi.fn());
	// The budget is a singleton; without this, requests would add up across tests.
	vi.spyOn(wcaBudget, 'tryClaim').mockReturnValue(0);
	vi.spyOn(wcaBudget, 'block').mockReturnValue(undefined);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

// ────────────────────────────────────────────────────────────────
// parseLinkHeader — 7 existing tests
// ────────────────────────────────────────────────────────────────
describe('parseLinkHeader', () => {
	it('returns empty object for null', () => {
		expect(parseLinkHeader(null)).toEqual({});
	});

	it('returns empty object for empty string', () => {
		expect(parseLinkHeader('')).toEqual({});
	});

	it('parses single rel="next"', () => {
		const header = '<https://www.worldcubeassociation.org/api/v0/competitions?page=2>; rel="next"';
		expect(parseLinkHeader(header)).toEqual({
			next: 'https://www.worldcubeassociation.org/api/v0/competitions?page=2'
		});
	});

	it('parses multiple rels', () => {
		const header =
			'<https://example.com?page=3>; rel="next", <https://example.com?page=1>; rel="prev"';
		expect(parseLinkHeader(header)).toEqual({
			next: 'https://example.com?page=3',
			prev: 'https://example.com?page=1'
		});
	});

	it('returns empty for malformed (no angle brackets)', () => {
		expect(parseLinkHeader('https://example.com?page=2; rel="next"')).toEqual({});
	});

	it('returns empty for malformed (no rel)', () => {
		expect(parseLinkHeader('<https://example.com?page=2>')).toEqual({});
	});

	it('handles extra whitespace', () => {
		const header = '<https://example.com?page=2>;   rel="next"';
		expect(parseLinkHeader(header)).toEqual({
			next: 'https://example.com?page=2'
		});
	});
});

// ────────────────────────────────────────────────────────────────
// wcaFetch via fetchCompetitions — test the internal fetch wrapper
// ────────────────────────────────────────────────────────────────
describe('wcaFetch via fetchCompetitions', () => {
	it('success: returns competitions', async () => {
		const comps = [makeCompetition()];
		vi.mocked(fetch).mockReturnValue(mockFetchResponse(comps));

		const { competitions: result } = await fetchCompetitions({
			start: '2025-08-01',
			end: '2025-08-31'
		});
		expect(result).toEqual(comps);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('500 then 200: retries and succeeds', async () => {
		vi.useFakeTimers();
		const comps = [makeCompetition()];

		vi.mocked(fetch)
			.mockReturnValueOnce(mockFetchResponse(null, 500))
			.mockReturnValueOnce(mockFetchResponse(comps));

		const promise = fetchCompetitions({ start: '2025-08-01', end: '2025-08-31' });
		await vi.runAllTimersAsync();
		const { competitions: result } = await promise;

		expect(result).toEqual(comps);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('404: throws WCAApiError immediately', async () => {
		vi.mocked(fetch).mockReturnValue(mockFetchResponse(null, 404));

		await expect(fetchCompetitions({ start: '2025-08-01', end: '2025-08-31' })).rejects.toThrow(
			WCAApiError
		);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('429: retries with backoff and throws WCAApiError(429) if exhausted', async () => {
		vi.useFakeTimers();
		vi.mocked(fetch).mockImplementation(() => mockFetchResponse(null, 429, { 'Retry-After': '1' }));

		const promise = fetchCompetitions({ start: '2025-08-01', end: '2025-08-31' });
		const caught = promise.catch((e) => e);
		await vi.runAllTimersAsync();
		const err = await caught;

		expect(err).toBeInstanceOf(WCAApiError);
		expect((err as WCAApiError).status).toBe(429);
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it('429 then 200: retries and succeeds using Retry-After', async () => {
		vi.useFakeTimers();
		const comps = [makeCompetition()];

		vi.mocked(fetch)
			.mockReturnValueOnce(mockFetchResponse(null, 429, { 'Retry-After': '1' }))
			.mockReturnValueOnce(mockFetchResponse(comps));

		const promise = fetchCompetitions({ start: '2025-08-01', end: '2025-08-31' });
		await vi.runAllTimersAsync();
		const { competitions: result } = await promise;

		expect(result).toEqual(comps);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('429 without Retry-After (what WCA sends) throws immediately and pauses all requests', async () => {
		vi.mocked(fetch).mockReturnValue(mockFetchResponse(null, 429));

		const err = await fetchCompetitions({ start: '2025-08-01', end: '2025-08-31' }).catch((e) => e);
		expect(err).toBeInstanceOf(WCAApiError);
		expect(err.status).toBe(429);
		expect(err.retryAfterSeconds).toBe(60);
		expect(fetch).toHaveBeenCalledTimes(1);
		expect(wcaBudget.block).toHaveBeenCalledWith(60_000);
	});

	it('used-up budget throws 429 without contacting WCA', async () => {
		vi.mocked(wcaBudget.tryClaim).mockReturnValue(41_200);

		const err = await fetchCompetitions({ start: '2025-08-01', end: '2025-08-31' }).catch((e) => e);
		expect(err).toBeInstanceOf(WCAApiError);
		expect(err.status).toBe(429);
		expect(err.retryAfterSeconds).toBe(42);
		expect(fetch).not.toHaveBeenCalled();
	});

	it('429 with long Retry-After > 5s throws immediately with retryAfterSeconds', async () => {
		vi.mocked(fetch).mockReturnValueOnce(mockFetchResponse(null, 429, { 'Retry-After': '45' }));

		try {
			await fetchCompetitions({ start: '2025-08-01', end: '2025-08-31' });
			expect.unreachable('should have thrown');
		} catch (err) {
			expect(err).toBeInstanceOf(WCAApiError);
			expect((err as WCAApiError).status).toBe(429);
			expect((err as WCAApiError).retryAfterSeconds).toBe(45);
			expect(fetch).toHaveBeenCalledTimes(1);
		}
	});
});

// ────────────────────────────────────────────────────────────────
// fetchCompetitions — pagination and caching
// ────────────────────────────────────────────────────────────────
describe('fetchCompetitions', () => {
	it('follows pagination across 3 pages', async () => {
		const page1 = [makeCompetition({ id: 'Comp1' })];
		const page2 = [makeCompetition({ id: 'Comp2' })];
		const page3 = [makeCompetition({ id: 'Comp3' })];

		vi.mocked(fetch)
			.mockReturnValueOnce(
				mockFetchResponse(page1, 200, {
					Link: `<${WCA_API_BASE}/competitions?page=2>; rel="next"`
				})
			)
			.mockReturnValueOnce(
				mockFetchResponse(page2, 200, {
					Link: `<${WCA_API_BASE}/competitions?page=3>; rel="next"`
				})
			)
			.mockReturnValueOnce(mockFetchResponse(page3));

		const { competitions: result } = await fetchCompetitions({
			start: '2025-08-01',
			end: '2025-08-31'
		});
		expect(result).toHaveLength(3);
		expect(result.map((c) => c.id)).toEqual(['Comp1', 'Comp2', 'Comp3']);
		expect(fetch).toHaveBeenCalledTimes(3);
	});

	it('drops delegate and organizer profiles before caching', async () => {
		const comp = makeCompetition({ id: 'Comp1' });
		const people = [{ id: 1, name: 'Someone', avatar: { url: 'https://example.com/a.jpg' } }];
		vi.mocked(fetch).mockReturnValueOnce(
			mockFetchResponse([{ ...comp, delegates: people, organizers: people }])
		);

		const { competitions: result } = await fetchCompetitions({
			start: '2025-08-01',
			end: '2025-08-31'
		});
		expect(result).toEqual([comp]);
		expect(setCache).toHaveBeenCalledWith(
			'complist:2025-08-01:2025-08-31',
			{ competitions: [comp], fetchedAt: expect.any(String), complete: true },
			3600000
		);
	});

	it('stops at MAX_PAGES=20', async () => {
		// Every page returns a next link, so pagination would go forever
		vi.mocked(fetch).mockImplementation((_url) => {
			return mockFetchResponse([makeCompetition()], 200, {
				Link: `<${WCA_API_BASE}/competitions?page=999>; rel="next"`
			});
		});

		const { competitions: result } = await fetchCompetitions({
			start: '2025-08-01',
			end: '2025-08-31'
		});
		// MAX_PAGES is 20, so we get 20 pages of 1 competition each
		expect(result).toHaveLength(20);
		expect(fetch).toHaveBeenCalledTimes(20);
	});

	it('rejects non-WCA pagination URLs', async () => {
		const page1 = [makeCompetition({ id: 'Comp1' })];

		vi.mocked(fetch).mockReturnValueOnce(
			mockFetchResponse(page1, 200, {
				Link: '<https://evil.com/api?page=2>; rel="next"'
			})
		);

		const { competitions: result } = await fetchCompetitions({
			start: '2025-08-01',
			end: '2025-08-31'
		});
		// Should stop after page 1 because the next URL is not WCA
		expect(result).toEqual(page1);
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it('asks for 100 competitions per page to save request budget', async () => {
		vi.mocked(fetch).mockReturnValueOnce(mockFetchResponse([makeCompetition()]));

		await fetchCompetitions({ start: '2025-08-01', end: '2025-08-31' });
		expect(vi.mocked(fetch).mock.calls[0][0]).toBe(
			`${WCA_API_BASE}/competitions?start=2025-08-01&end=2025-08-31&per_page=100`
		);
	});

	it('returns cached result on second call', async () => {
		const cached = {
			competitions: [makeCompetition({ id: 'CachedComp' })],
			fetchedAt: '2025-07-01T00:00:00.000Z',
			complete: true
		};
		vi.mocked(getCache).mockReturnValueOnce(cached);

		const result = await fetchCompetitions({ start: '2025-08-01', end: '2025-08-31' });
		expect(result).toEqual(cached);
		expect(fetch).not.toHaveBeenCalled();
	});
});

// ────────────────────────────────────────────────────────────────
// fetchCompetitions — reusing a saved list with wider dates
// ────────────────────────────────────────────────────────────────
describe('fetchCompetitions reusing a wider list', () => {
	const HOUR = 3600000;
	let now = Date.parse('2027-01-01T12:00:00Z');
	const MONTH = { start: '2027-01-01', end: '2027-01-31' };
	const WEEKEND = { start: '2027-01-08', end: '2027-01-10' };
	const comp = (id: string, start_date: string, end_date = start_date) =>
		makeCompetition({ id, start_date, end_date });
	const month = [
		comp('Later', '2027-01-20'),
		comp('Sunday', '2027-01-10'),
		comp('SaturdayB', '2027-01-09', '2027-01-10'),
		comp('SaturdayA', '2027-01-09'),
		comp('Friday', '2027-01-08', '2027-01-10'),
		comp('StartedThursday', '2027-01-07', '2027-01-08'),
		comp('Earlier', '2027-01-02')
	];
	const inWeekend = ['Sunday', 'SaturdayB', 'SaturdayA', 'Friday'];
	const ids = (list: { competitions: Array<{ id: string }> }) => list.competitions.map((c) => c.id);
	/** The date ranges WCA was asked for, in order. */
	const asked = () =>
		vi.mocked(fetch).mock.calls.map(([url]) => {
			const params = new URL(String(url)).searchParams;
			return `${params.get('start')}..${params.get('end')}`;
		});

	beforeEach(() => {
		// Far enough apart that no test can reuse a list from the one before.
		now += 3 * HOUR;
		vi.useFakeTimers({ now });
		const rows = new Map<string, { json: string; expiresAt: number }>();
		vi.mocked(setCache).mockImplementation((key, value, ttlMs) => {
			rows.set(key, { json: JSON.stringify(value), expiresAt: Date.now() + ttlMs });
		});
		vi.mocked(getCache).mockImplementation((key) => {
			const row = rows.get(key);
			return row && Date.now() <= row.expiresAt ? JSON.parse(row.json) : null;
		});
		vi.mocked(fetch).mockImplementation(() => mockFetchResponse(month));
	});

	afterEach(() => {
		vi.mocked(setCache).mockReset();
		vi.mocked(getCache).mockReset();
	});

	it('answers a narrower search without asking WCA, in the same order', async () => {
		await fetchCompetitions(MONTH);
		const list = await fetchCompetitions(WEEKEND);

		expect(ids(list)).toEqual(inWeekend);
		expect(list.competitions[0]).toEqual(month[1]);
		expect(asked()).toEqual(['2027-01-01..2027-01-31']);
	});

	it('leaves out competitions that run past the end date, as WCA does', async () => {
		await fetchCompetitions(MONTH);
		const list = await fetchCompetitions({ start: '2027-01-08', end: '2027-01-09' });

		expect(ids(list)).toEqual(['SaturdayA']);
		expect(asked()).toEqual(['2027-01-01..2027-01-31']);
	});

	it('keeps the age of the wider list, and stops using it after its hour', async () => {
		await fetchCompetitions(MONTH);
		vi.setSystemTime(now + HOUR);
		const list = await fetchCompetitions(WEEKEND);

		expect(list.fetchedAt).toBe(new Date(now).toISOString());
		expect(setCache).toHaveBeenCalledTimes(1);

		vi.setSystemTime(now + HOUR + 1);
		const fresh = await fetchCompetitions(WEEKEND);
		expect(fresh.fetchedAt).toBe(new Date(now + HOUR + 1).toISOString());
		expect(asked()).toEqual(['2027-01-01..2027-01-31', '2027-01-08..2027-01-10']);
	});

	it('uses the newest of several wider lists', async () => {
		await fetchCompetitions(MONTH);
		vi.setSystemTime(now + 1000);
		await fetchCompetitions({ start: '2026-12-31', end: '2027-01-15' });

		const list = await fetchCompetitions(WEEKEND);
		expect(list.fetchedAt).toBe(new Date(now + 1000).toISOString());
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it.each([
		['the page limit', `${WCA_API_BASE}/competitions?page=999`],
		['an unexpected page link', 'https://evil.com/api?page=2']
	])('never reuses a list cut off by %s', async (_reason, next) => {
		vi.mocked(fetch).mockImplementation(() =>
			mockFetchResponse(month, 200, { Link: `<${next}>; rel="next"` })
		);
		await fetchCompetitions(MONTH);
		vi.mocked(fetch).mockClear();

		// The same dates still use it, as before.
		await fetchCompetitions(MONTH);
		expect(fetch).not.toHaveBeenCalled();
		await fetchCompetitions(WEEKEND);
		expect(asked()[0]).toBe('2027-01-08..2027-01-10');
	});

	it.each([
		['one day later', '2027-01-02', '2027-02-01'],
		['one day earlier', '2026-12-31', '2027-01-30'],
		['wider', '2026-12-31', '2027-02-01']
	])('asks WCA for dates the saved list does not cover: %s', async (_name, start, end) => {
		await fetchCompetitions(MONTH);
		await fetchCompetitions({ start, end });

		expect(asked()).toEqual(['2027-01-01..2027-01-31', `${start}..${end}`]);
	});

	it.each([
		['wide first', MONTH, WEEKEND],
		['narrow first', WEEKEND, MONTH]
	])('two searches at the same moment each ask WCA: %s', async (_name, first, second) => {
		await Promise.all([fetchCompetitions(first), fetchCompetitions(second)]);

		expect(asked()).toEqual([first, second].map(({ start, end }) => `${start}..${end}`));
	});
});

// ────────────────────────────────────────────────────────────────
// fetchWCIF — registration counting and edge cases
// ────────────────────────────────────────────────────────────────
describe('fetchWCIF', () => {
	it('counts only accepted registrations', async () => {
		const rawWcif = {
			id: 'TestComp2025',
			name: 'Test Competition 2025',
			competitorLimit: 100,
			persons: [
				{ registration: { status: 'accepted' } },
				{ registration: { status: 'accepted' } },
				{ registration: { status: 'pending' } },
				{ registration: { status: 'deleted' } }
			],
			registrationInfo: makeWCIF().registrationInfo,
			schedule: makeWCIF().schedule
		};

		vi.mocked(fetch).mockReturnValue(mockFetchResponse(rawWcif));

		const result = await fetchWCIF('TestComp2025');
		expect(result.competitorCount).toBe(2);
	});

	it('handles undefined persons array', async () => {
		const rawWcif = {
			id: 'TestComp2025',
			name: 'Test Competition 2025',
			competitorLimit: 100,
			// persons is undefined
			registrationInfo: makeWCIF().registrationInfo,
			schedule: makeWCIF().schedule
		};

		vi.mocked(fetch).mockReturnValue(mockFetchResponse(rawWcif));

		const result = await fetchWCIF('TestComp2025');
		expect(result.competitorCount).toBe(0);
	});
});

describe('fetchRegistrationStatuses', () => {
	const range = { start: '2025-08-01', end: '2025-08-31' };

	/** WCA with `count` competitions, answering each batch with `answer(ids)`. */
	function mockWca(count: number, answer: (ids: string[]) => Promise<Response>) {
		const list = Array.from({ length: count }, (_, i) => makeCompetition({ id: `Comp${i}` }));
		const batches: string[][] = [];
		vi.mocked(fetch).mockImplementation((url, init) => {
			if (!String(url).endsWith('/registration-data')) return mockFetchResponse(list);
			expect(init).toMatchObject({
				method: 'POST',
				headers: { 'Content-Type': 'application/json' }
			});
			const { ids } = JSON.parse(String(init?.body));
			batches.push(ids);
			return answer(ids);
		});
		return batches;
	}
	const allAre = (registration_status: string) => (ids: string[]) =>
		mockFetchResponse(ids.map((id) => ({ id, registration_status })));

	beforeEach(() => {
		vi.useFakeTimers({ now: new Date('2025-07-01T00:00:00Z') });
	});

	async function run() {
		const result = fetchRegistrationStatuses(range);
		await vi.runAllTimersAsync();
		return result;
	}

	it.each([
		['open', 'open'],
		['full', 'waitlist'],
		['not_yet_opened', 'not-open-yet'],
		['past', 'closed']
	])('reads %s as %s', async (fromWca, status) => {
		mockWca(1, allAre(fromWca));
		expect(await run()).toEqual({ Comp0: { status, fetchedAt: Date.now() } });
	});

	it('asks for 100 at a time, within the shared budget', async () => {
		const batches = mockWca(250, allAre('open'));
		expect(Object.keys(await run())).toHaveLength(250);
		expect(batches.map((ids) => ids.length)).toEqual([100, 100, 50]);
		// One for the list, three for the batches
		expect(wcaBudget.tryClaim).toHaveBeenCalledTimes(4);
		expect(wcaBudget.tryClaim).toHaveBeenLastCalledWith(WCA_LIST_LIMIT);
	});

	it('gives up on a batch after 5 seconds, because details wait behind it', async () => {
		const timeout = vi.spyOn(AbortSignal, 'timeout');
		mockWca(1, allAre('open'));
		await run();
		expect(timeout).toHaveBeenLastCalledWith(5_000);
		const [, init] = vi.mocked(fetch).mock.lastCall!;
		expect(init?.signal).toBe(timeout.mock.results.at(-1)!.value);
	});

	it('leaves out only the batch WCA refuses, without asking again', async () => {
		const batches = mockWca(150, (ids) =>
			ids.includes('Comp0') ? mockFetchResponse({ error: 'not found' }, 404) : allAre('full')(ids)
		);
		const statuses = await run();
		expect(Object.keys(statuses)).toHaveLength(50);
		expect(statuses.Comp100.status).toBe('waitlist');
		expect(batches).toHaveLength(2);
	});

	it.each([
		['no list', { message: 'moved' }],
		['a status it has never sent', [{ id: 'Comp0', registration_status: 'paused' }]],
		['nothing', []]
	])('has no statuses when WCA answers with %s', async (_what, body) => {
		mockWca(1, () => mockFetchResponse(body));
		expect(await run()).toEqual({});
	});

	it('does not ask about an empty list, which WCA would refuse', async () => {
		const batches = mockWca(0, allAre('open'));
		expect(await run()).toEqual({});
		expect(batches).toHaveLength(0);
	});

	it('keeps answers for 5 minutes', async () => {
		const batches = mockWca(1, allAre('open'));
		const statuses = await run();
		expect(setCache).toHaveBeenLastCalledWith(expect.any(String), statuses, 300000);

		const [key] = vi.mocked(setCache).mock.lastCall!;
		vi.mocked(getCache).mockImplementation((k) => (k === key ? statuses : null));
		expect(await run()).toEqual(statuses);
		expect(batches).toHaveLength(1);
	});
});
