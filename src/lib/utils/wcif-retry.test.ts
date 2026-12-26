import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('./enrich-wcif', () => ({
	enrichWCIF: vi.fn((_cancelled: string | null, wcif: any) => ({
		onTheSpotRegistration: false,
		competitorLimit: wcif.competitorLimit ?? null,
		competitorCount: wcif.competitorCount ?? 0,
		registrationStatus: 'open' as const,
		scheduleStartTime: null,
		scheduleEndTime: null,
		venueTimezone: null
	}))
}));

import { retryUnknownComps } from './wcif-retry';
import { makeEnrichedCompetition, makeWCIF } from '$lib/test-utils/fixtures';

function mockFetchOk(wcif: unknown) {
	return Promise.resolve({
		ok: true,
		status: 200,
		json: () => Promise.resolve({ wcif })
	} as unknown as Response);
}

function mockFetchFail(status = 500) {
	return Promise.resolve({
		ok: false,
		status,
		json: () => Promise.resolve({})
	} as unknown as Response);
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal('fetch', vi.fn());
	vi.clearAllMocks();
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const limited = () =>
	({
		ok: false,
		status: 429,
		headers: { get: (h: string) => (h === 'Retry-After' ? '60' : null) },
		json: () => Promise.resolve({})
	}) as unknown as Response;

describe('retryUnknownComps', () => {
	it('no unknown comps: returns immediately without fetching', async () => {
		const comps = [
			makeEnrichedCompetition({
				id: 'HasWcif',
				wcif: {
					onTheSpotRegistration: false,
					competitorLimit: 100,
					competitorCount: 50,
					registrationStatus: 'open',
					scheduleStartTime: null,
					scheduleEndTime: null,
					venueTimezone: null
				}
			})
		];
		const onUpdate = vi.fn();

		await retryUnknownComps(comps, onUpdate);

		expect(fetch).not.toHaveBeenCalled();
		expect(onUpdate).not.toHaveBeenCalled();
	});

	it('all succeed on first attempt: all comps get wcif populated', async () => {
		const comps = [
			makeEnrichedCompetition({ id: 'CompA', wcif: null }),
			makeEnrichedCompetition({ id: 'CompB', wcif: null })
		];
		const onUpdate = vi.fn();
		const wcifData = makeWCIF();

		vi.mocked(fetch).mockImplementation(() => mockFetchOk(wcifData));

		const promise = retryUnknownComps(comps, onUpdate);
		await vi.runAllTimersAsync();
		await promise;

		expect(comps[0].wcif).not.toBeNull();
		expect(comps[1].wcif).not.toBeNull();
		expect(comps[0].wcif!.competitorCount).toBe(wcifData.competitorCount);
		expect(comps[1].wcif!.competitorCount).toBe(wcifData.competitorCount);
	});

	it('some fail then succeed on retry', async () => {
		const comps = [
			makeEnrichedCompetition({ id: 'CompA', wcif: null }),
			makeEnrichedCompetition({ id: 'CompB', wcif: null })
		];
		const onUpdate = vi.fn();
		const wcifData = makeWCIF();

		let compBAttempt = 0;
		vi.mocked(fetch).mockImplementation((url) => {
			if (String(url).includes('CompB')) {
				compBAttempt++;
				if (compBAttempt === 1) return mockFetchFail(500);
			}
			return mockFetchOk(wcifData);
		});

		const promise = retryUnknownComps(comps, onUpdate);
		await vi.runAllTimersAsync();
		await promise;

		// CompA succeeds on first attempt, CompB on second
		expect(comps[0].wcif).not.toBeNull();
		expect(comps[1].wcif).not.toBeNull();
		// CompB was fetched twice (first fail, then success)
		expect(compBAttempt).toBe(2);
	});

	it('stops after MAX_RETRIES', async () => {
		const comps = [makeEnrichedCompetition({ id: 'AlwaysFails', wcif: null })];
		const onUpdate = vi.fn();

		vi.mocked(fetch).mockImplementation(() => mockFetchFail(500));

		const promise = retryUnknownComps(comps, onUpdate);
		await vi.runAllTimersAsync();
		await promise;

		// MAX_RETRIES = 3 (tightened from 5), so fetch is called 3 times
		expect(vi.mocked(fetch).mock.calls.length).toBe(3);
		// wcif should still be null since all attempts failed
		expect(comps[0].wcif).toBeNull();
	});

	it('onUpdate fires periodically as batches resolve and at end of attempt', async () => {
		// 7 comps with MAX_CONCURRENT_WCIF=6 fires once after 6 resolve and once for the 7th.
		const comps = Array.from({ length: 7 }, (_, i) =>
			makeEnrichedCompetition({ id: `Comp${i}`, wcif: null })
		);
		const onUpdate = vi.fn();
		const wcifData = makeWCIF();

		vi.mocked(fetch).mockImplementation(() => mockFetchOk(wcifData));

		const promise = retryUnknownComps(comps, onUpdate);
		await vi.runAllTimersAsync();
		await promise;

		expect(onUpdate.mock.calls.length).toBeGreaterThanOrEqual(1);
		expect(Array.isArray(onUpdate.mock.calls[0][0])).toBe(true);
		for (const c of comps) expect(c.wcif).not.toBeNull();
	});

	it('bounds concurrent WCIF fetches per attempt and retries failures', async () => {
		// 15 comps; attempt 1 fails 3 of them. Concurrency stays <= 6 in-flight at once,
		// and attempt 2 retries only those 3.
		const comps = Array.from({ length: 15 }, (_, i) =>
			makeEnrichedCompetition({ id: `ParComp${i}`, wcif: null })
		);
		const onUpdate = vi.fn();
		const wcifData = makeWCIF();
		const failIds = new Set(['ParComp3', 'ParComp11', 'ParComp14']);
		const seen = new Map<string, number>(); // id -> times requested
		let attempt1Calls = 0;
		let attempt2Calls = 0;
		let inflight = 0;
		let peakInflight = 0;

		vi.mocked(fetch).mockImplementation(async (url) => {
			const id = String(url).split('/').pop()!;
			const seenCount = (seen.get(id) ?? 0) + 1;
			seen.set(id, seenCount);
			inflight++;
			peakInflight = Math.max(peakInflight, inflight);
			if (seenCount === 1) attempt1Calls++;
			else attempt2Calls++;
			// Yield so concurrent workers can increment inflight too
			await Promise.resolve();
			inflight--;
			if (seenCount === 1 && failIds.has(id)) return mockFetchFail(500);
			return mockFetchOk(wcifData);
		});

		const promise = retryUnknownComps(comps, onUpdate);
		await vi.runAllTimersAsync();
		await promise;

		expect(attempt1Calls).toBe(15);
		expect(attempt2Calls).toBe(3);
		expect(peakInflight).toBeLessThanOrEqual(6);
		expect(peakInflight).toBeGreaterThan(1);
		for (const c of comps) expect(c.wcif).not.toBeNull();
	});

	it('mutates competitions array in place', async () => {
		const comps = [
			makeEnrichedCompetition({ id: 'Mutate1', wcif: null }),
			makeEnrichedCompetition({ id: 'Mutate2', wcif: null })
		];
		const originalRef = comps;
		const onUpdate = vi.fn();
		const wcifData = makeWCIF();

		vi.mocked(fetch).mockImplementation(() => mockFetchOk(wcifData));

		const promise = retryUnknownComps(comps, onUpdate);
		await vi.runAllTimersAsync();
		await promise;

		// Same array reference — mutations happen in place
		expect(comps).toBe(originalRef);
		// wcif was populated on the original objects
		expect(comps[0].wcif).not.toBeNull();
		expect(comps[1].wcif).not.toBeNull();
		// onUpdate receives a spread copy, not the same reference
		expect(onUpdate.mock.calls[0][0]).not.toBe(comps);
	});

	it('backoff increases between retries', async () => {
		const comps = [makeEnrichedCompetition({ id: 'BackoffComp', wcif: null })];
		const onUpdate = vi.fn();

		vi.mocked(fetch).mockImplementation(() => mockFetchFail(500));

		const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');

		const promise = retryUnknownComps(comps, onUpdate);
		await vi.runAllTimersAsync();
		await promise;

		// Extract the delay values passed to setTimeout for backoff waits.
		// MAX_RETRIES=3 and backoff base=1000: attempts 1..2 wait 1000, 2000ms.
		// Filter is broad to tolerate future tuning; what we care about is the
		// exponential shape, not the absolute magnitude.
		const delays = setTimeoutSpy.mock.calls
			.map((call) => call[1])
			.filter((d): d is number => typeof d === 'number' && d >= 500);

		expect(delays.length).toBeGreaterThanOrEqual(2);
		// Verify delays are in strictly increasing order (exponential shape).
		for (let i = 1; i < delays.length; i++) {
			expect(delays[i]).toBeGreaterThan(delays[i - 1]);
		}

		setTimeoutSpy.mockRestore();
	});

	it('scopes fetches to targetIds when provided', async () => {
		const comps = [
			makeEnrichedCompetition({ id: 'USComp1', wcif: null }),
			makeEnrichedCompetition({ id: 'EUComp1', wcif: null }),
			makeEnrichedCompetition({ id: 'USComp2', wcif: null })
		];
		const onUpdate = vi.fn();
		const wcifData = makeWCIF();
		vi.mocked(fetch).mockImplementation(() => mockFetchOk(wcifData));

		const promise = retryUnknownComps(comps, onUpdate, {
			targetIds: new Set(['USComp1', 'USComp2'])
		});
		await vi.runAllTimersAsync();
		await promise;

		const requestedUrls = vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
		expect(requestedUrls).toEqual(['/api/wcif/USComp1', '/api/wcif/USComp2']);
		expect(comps[0].wcif).not.toBeNull();
		expect(comps[1].wcif).toBeNull();
		expect(comps[2].wcif).not.toBeNull();
	});

	it('pauses on 429 using Retry-After, toggles onRateLimitChange, and resolves remaining comps', async () => {
		const comps = Array.from({ length: 8 }, (_, i) =>
			makeEnrichedCompetition({ id: `RateComp${i}`, wcif: null })
		);
		const onUpdate = vi.fn();
		const rateLimitEvents: boolean[] = [];
		const wcifData = makeWCIF();
		let rateLimitedOnce = false;

		vi.mocked(fetch).mockImplementation((url) => {
			const id = String(url).split('/').pop()!;
			if (!rateLimitedOnce && id === 'RateComp1') {
				rateLimitedOnce = true;
				return Promise.resolve({
					ok: false,
					status: 429,
					headers: { get: (h: string) => (h === 'Retry-After' ? '20' : null) },
					json: () => Promise.resolve({})
				} as unknown as Response);
			}
			return mockFetchOk(wcifData);
		});

		const promise = retryUnknownComps(comps, onUpdate, {
			onRateLimitChange: (limited) => rateLimitEvents.push(limited)
		});
		await vi.runAllTimersAsync();
		await promise;

		expect(rateLimitEvents).toContain(true);
		expect(rateLimitEvents[rateLimitEvents.length - 1]).toBe(false);
		for (const c of comps) expect(c.wcif).not.toBeNull();
	});

	it('keeps going through many 429 pauses as long as each round loads something', async () => {
		const comps = Array.from({ length: 80 }, (_, i) =>
			makeEnrichedCompetition({ id: `BigComp${i}`, wcif: null })
		);
		const wcifData = makeWCIF();
		let servedThisWindow = 0;
		let pauses = 0;

		vi.mocked(fetch).mockImplementation(() => {
			if (servedThisWindow >= 10) return Promise.resolve(limited());
			servedThisWindow++;
			return mockFetchOk(wcifData);
		});

		const promise = retryUnknownComps(comps, vi.fn(), {
			onRateLimitChange: (paused) => {
				if (paused) pauses++;
				else servedThisWindow = 0;
			}
		});
		await vi.runAllTimersAsync();
		await promise;

		expect(pauses).toBeGreaterThan(4);
		expect(comps.filter((c) => c.wcif === null)).toHaveLength(0);
	});

	it('gives up when repeated 429 pauses load nothing', async () => {
		const comps = [makeEnrichedCompetition({ id: 'StuckComp', wcif: null })];
		vi.mocked(fetch).mockImplementation(() => Promise.resolve(limited()));

		const promise = retryUnknownComps(comps, vi.fn());
		await vi.runAllTimersAsync();
		await promise;

		expect(comps[0].wcif).toBeNull();
		expect(fetch).toHaveBeenCalledTimes(5);
	});

	describe('lost connection', () => {
		const lost = () => Promise.reject(new TypeError('Failed to fetch'));
		const makeComps = (n: number) =>
			Array.from({ length: n }, (_, i) => makeEnrichedCompetition({ id: `Drop${i}`, wcif: null }));

		beforeEach(() => vi.stubGlobal('window', new EventTarget()));

		afterEach(async () => {
			// The outage is shared by all requests: let it end before the next test.
			vi.mocked(fetch).mockImplementation(() => mockFetchOk(makeWCIF()));
			await vi.advanceTimersByTimeAsync(5000);
			await retryUnknownComps(makeComps(1), vi.fn());
		});

		it('waits out a one-minute drop and loads every competition', async () => {
			const comps = makeComps(20);
			const wcifData = makeWCIF();
			const rateLimited = vi.fn();
			let online = true;
			let served = 0;
			vi.mocked(fetch).mockImplementation(() => {
				if (++served === 9) online = false;
				return online ? mockFetchOk(wcifData) : lost();
			});

			const promise = retryUnknownComps(comps, vi.fn(), { onRateLimitChange: rateLimited });
			await vi.advanceTimersByTimeAsync(60_000);
			expect(comps.filter((c) => c.wcif)).toHaveLength(8);

			online = true;
			await vi.advanceTimersByTimeAsync(5000);
			await promise;
			expect(comps.filter((c) => c.wcif === null)).toHaveLength(0);
			// A rate-limit pause lets flights start early; a lost connection must not.
			expect(rateLimited).not.toHaveBeenCalledWith(true);
		});

		it('gives up on a server that stays silent for 5 minutes', async () => {
			const done = vi.fn();
			vi.mocked(fetch).mockImplementation(lost);
			void retryUnknownComps(makeComps(1), vi.fn()).then(done);

			await vi.advanceTimersByTimeAsync(4 * 60_000);
			expect(done).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(2 * 60_000);
			expect(done).toHaveBeenCalled();
		});

		it('cancels at once while waiting', async () => {
			const controller = new AbortController();
			const done = vi.fn();
			vi.mocked(fetch).mockImplementation(lost);
			void retryUnknownComps(makeComps(20), vi.fn(), { signal: controller.signal }).then(done);
			await vi.advanceTimersByTimeAsync(500);

			controller.abort();
			await vi.advanceTimersByTimeAsync(0);
			expect(done).toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(60_000);
			// The 6 that were running and one check whether the server answers.
			expect(fetch).toHaveBeenCalledTimes(7);
		});
	});

	describe('screen order', () => {
		const rankOf = (ids: string[]) => new Map(ids.map((id, i) => [id, i]));
		const requestedIds = () =>
			vi.mocked(fetch).mock.calls.map((c) => String(c[0]).replace('/api/wcif/', ''));

		it('loads from the top card down, then comps hidden by a filter', async () => {
			const comps = ['Hidden1', 'C', 'Hidden2', 'A', 'B'].map((id) =>
				makeEnrichedCompetition({ id, wcif: null })
			);
			vi.mocked(fetch).mockImplementation(() => mockFetchOk(makeWCIF()));

			await retryUnknownComps(comps, vi.fn(), { getRank: () => rankOf(['A', 'B', 'C']) });

			expect(requestedIds()).toEqual(['A', 'B', 'C', 'Hidden1', 'Hidden2']);
			for (const c of comps) expect(c.wcif).not.toBeNull();
		});

		it('follows a new order for comps not requested yet, without repeating any', async () => {
			const ids = Array.from({ length: 12 }, (_, i) => `Comp${i}`);
			const comps = ids.map((id) => makeEnrichedCompetition({ id, wcif: null }));
			let rank = rankOf(ids);
			vi.mocked(fetch).mockImplementation(() => mockFetchOk(makeWCIF()));

			const promise = retryUnknownComps(comps, vi.fn(), { getRank: () => rank });
			rank = rankOf([...ids].reverse()); // the first 6 are already in flight
			await promise;

			expect(requestedIds()).toEqual([...ids.slice(0, 6), ...ids.slice(6).reverse()]);
		});

		it('resumes from the top card after a rate-limit pause', async () => {
			const ids = Array.from({ length: 10 }, (_, i) => `Comp${i}`);
			const comps = ids.map((id) => makeEnrichedCompetition({ id, wcif: null }));
			let paused = false;
			vi.mocked(fetch).mockImplementation(() =>
				paused ? mockFetchOk(makeWCIF()) : Promise.resolve(limited())
			);

			const promise = retryUnknownComps(comps, vi.fn(), {
				getRank: () => rankOf([...ids].reverse()),
				onRateLimitChange: () => (paused = true)
			});
			await vi.runAllTimersAsync();
			await promise;

			expect(requestedIds().slice(-10)).toEqual([...ids].reverse());
		});
	});

	it('halts cleanly when AbortSignal is aborted', async () => {
		const comps = [
			makeEnrichedCompetition({ id: 'AbortComp1', wcif: null }),
			makeEnrichedCompetition({ id: 'AbortComp2', wcif: null })
		];
		const onUpdate = vi.fn();
		const controller = new AbortController();

		vi.mocked(fetch).mockImplementation(() => {
			controller.abort();
			return mockFetchFail(500);
		});

		const promise = retryUnknownComps(comps, onUpdate, { signal: controller.signal });
		await vi.runAllTimersAsync();
		await promise;

		expect(vi.mocked(fetch).mock.calls.length).toBeLessThanOrEqual(2);
		expect(comps[0].wcif).toBeNull();
	});

	describe('expired details', () => {
		const READ_AT = '2025-07-01T10:00:00.000Z';
		const respond = (body: unknown) =>
			Promise.resolve({ ok: true, status: 200, json: async () => body } as unknown as Response);
		const urls = () => vi.mocked(fetch).mock.calls.map((c) => String(c[0]));
		const run = async (promise: Promise<void>) => {
			await vi.runAllTimersAsync();
			await promise;
		};
		const oldComp = (id: string) =>
			makeEnrichedCompetition({
				id,
				wcif: {
					onTheSpotRegistration: false,
					competitorLimit: 100,
					competitorCount: 10,
					registrationStatus: 'open',
					scheduleStartTime: null,
					scheduleEndTime: null,
					venueTimezone: null,
					staleFrom: READ_AT
				}
			});

		it('are accepted with the time they were read, then replaced by a recheck', async () => {
			const comps = [makeEnrichedCompetition({ id: 'CompA', wcif: null })];
			vi.mocked(fetch).mockImplementation((url) =>
				respond(
					String(url).includes('stale=1')
						? { wcif: makeWCIF({ competitorCount: 40 }), staleFrom: READ_AT }
						: { wcif: makeWCIF({ competitorCount: 41 }) }
				)
			);

			await run(retryUnknownComps(comps, vi.fn(), { expired: 'accept' }));
			expect(comps[0].wcif).toMatchObject({ competitorCount: 40, staleFrom: READ_AT });

			await run(retryUnknownComps(comps, vi.fn(), { expired: 'recheck' }));
			expect(comps[0].wcif?.competitorCount).toBe(41);
			expect(comps[0].wcif?.staleFrom).toBeUndefined();
			expect(urls()).toEqual(['/api/wcif/CompA?stale=1', '/api/wcif/CompA']);
		});

		it('stay, with their age, when the recheck fails', async () => {
			const comps = [oldComp('CompA')];
			vi.mocked(fetch).mockImplementation(() => mockFetchFail(502));
			await run(retryUnknownComps(comps, vi.fn(), { expired: 'recheck' }));
			expect(comps[0].wcif).toMatchObject({ competitorCount: 10, staleFrom: READ_AT });
		});
	});
});
