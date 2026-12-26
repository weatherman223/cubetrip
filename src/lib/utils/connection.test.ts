import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connection, untilAnswered } from './connection.svelte';

const LOST = () => Promise.reject(new TypeError('Failed to fetch'));
const MINUTE = 60_000;

describe('untilAnswered', () => {
	let online: boolean;
	let start: number;
	/** Seconds after the start at which `/api/health` was asked. */
	let checks: number[];
	const seconds = () => (Date.now() - start) / 1000;
	const request = () => (online ? Promise.resolve('answer') : LOST());

	beforeEach(() => {
		vi.useFakeTimers();
		online = false;
		start = Date.now();
		checks = [];
		vi.stubGlobal('window', new EventTarget());
		vi.stubGlobal('navigator', { onLine: true });
		vi.stubGlobal(
			'fetch',
			vi.fn(() => {
				checks.push(seconds());
				return online ? Promise.resolve({ ok: true }) : LOST();
			})
		);
	});

	afterEach(async () => {
		// The outage is shared by all requests: let it end before the next test.
		online = true;
		await vi.advanceTimersByTimeAsync(5000);
		await untilAnswered(request);
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	/** Track how a promise ended without leaving a rejection unhandled. */
	function track<T>(promise: Promise<T>) {
		const state: { value?: T; error?: unknown; at?: number } = {};
		promise.then(
			(value) => Object.assign(state, { value, at: seconds() }),
			(error) => Object.assign(state, { error, at: seconds() })
		);
		return state;
	}

	it('sends one request and no checks while the connection works', async () => {
		online = true;
		const healthy = vi.fn(request);
		expect(await untilAnswered(healthy)).toBe('answer');
		expect(healthy).toHaveBeenCalledTimes(1);
		expect(checks).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('shares one check between all waiting requests and resumes them when it is answered', async () => {
		const requests = [1, 2, 3, 4, 5].map(() => vi.fn(request));
		const results = requests.map((r) => track(untilAnswered(r)));
		await vi.advanceTimersByTimeAsync(14_000);
		online = true;
		await vi.advanceTimersByTimeAsync(10_000);

		expect(checks).toEqual([0, 1, 3, 7, 12, 17]);
		for (const r of requests) expect(r).toHaveBeenCalledTimes(2);
		expect(results.map((r) => [r.value, r.at])).toEqual(Array(5).fill(['answer', 17]));
	});

	it('resumes as soon as the browser is back online', async () => {
		const result = track(untilAnswered(request));
		await vi.advanceTimersByTimeAsync(8000);
		online = true;
		window.dispatchEvent(new Event('online'));
		await vi.advanceTimersByTimeAsync(0);
		expect(result).toEqual({ value: 'answer', at: 8 });
	});

	it('reports the loss after two missed checks and clears it when the connection is back', async () => {
		track(untilAnswered(request));
		await vi.advanceTimersByTimeAsync(2999);
		expect(connection.lost).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(connection.lost).toBe(true);
		online = true;
		await vi.advanceTimersByTimeAsync(5000);
		expect(connection.lost).toBe(false);
	});

	it('gives up on a silent server after 5 minutes, and later requests then fail at once', async () => {
		const first = track(untilAnswered(request));
		await vi.advanceTimersByTimeAsync(5 * MINUTE + 5000);
		expect(first.error).toBeInstanceOf(TypeError);
		expect(first.at).toBeGreaterThanOrEqual(300);
		expect(connection.lost).toBe(false);

		const sent = checks.length;
		await expect(untilAnswered(request)).rejects.toBeInstanceOf(TypeError);
		expect(checks).toHaveLength(sent);

		// One answer is enough to wait again next time.
		online = true;
		await untilAnswered(request);
		online = false;
		const next = track(untilAnswered(request));
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(next.at).toBeUndefined();
	});

	it('waits as long as it takes while the browser itself is offline', async () => {
		vi.stubGlobal('navigator', { onLine: false });
		const result = track(untilAnswered(request));
		await vi.advanceTimersByTimeAsync(60 * MINUTE);
		expect(result.at).toBeUndefined();
		online = true;
		await vi.advanceTimersByTimeAsync(5000);
		expect(result.value).toBe('answer');
	});

	it('stops at once when cancelled, sends nothing more, and leaves others waiting', async () => {
		const controller = new AbortController();
		const cancelled = track(untilAnswered(request, controller.signal));
		const other = new AbortController();
		const kept = track(untilAnswered(request, other.signal));
		await vi.advanceTimersByTimeAsync(4500);
		controller.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(cancelled.at).toBe(4.5);
		expect(kept.at).toBeUndefined();
		expect(connection.lost).toBe(true);

		other.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(kept.at).toBe(4.5);
		const sent = checks.length;
		await vi.advanceTimersByTimeAsync(MINUTE);
		expect(checks).toHaveLength(sent);
		expect(connection.lost).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('still reports the loss when a changed filter restarts the search while offline', async () => {
		const controller = new AbortController();
		track(untilAnswered(request, controller.signal));
		await vi.advanceTimersByTimeAsync(4500);
		controller.abort();
		const restarted = track(untilAnswered(request));
		await vi.advanceTimersByTimeAsync(0);
		expect(connection.lost).toBe(true);
		online = true;
		await vi.advanceTimersByTimeAsync(5000);
		expect(restarted.value).toBe('answer');
		expect(connection.lost).toBe(false);
	});

	it('passes on cancellations and unreadable answers without waiting', async () => {
		for (const error of [new DOMException('Aborted', 'AbortError'), new SyntaxError('bad JSON')]) {
			const failing = vi.fn(() => Promise.reject(error));
			await expect(untilAnswered(failing)).rejects.toBe(error);
			expect(failing).toHaveBeenCalledTimes(1);
		}
		expect(checks).toEqual([]);
	});

	it('gives up within moments on a request that always fails while the server works', async () => {
		online = true;
		const bad = vi.fn(LOST);
		const slow = vi.fn(() => new Promise((r) => setTimeout(() => r('answer'), 8000)));
		const badResult = track(untilAnswered(bad));
		const others = [1, 2, 3].map(() => track(untilAnswered(slow)));

		await vi.advanceTimersByTimeAsync(0);
		expect(badResult.error).toBeInstanceOf(TypeError);
		expect(bad).toHaveBeenCalledTimes(10);
		expect(connection.lost).toBe(false);

		await vi.advanceTimersByTimeAsync(8000);
		expect(others.map((o) => [o.value, o.at])).toEqual(Array(3).fill(['answer', 8]));
		expect(slow).toHaveBeenCalledTimes(3);
	});

	it('replaces a check that hangs, and does not take an error page for an answer', async () => {
		const hang = (_url: string, init: RequestInit) =>
			new Promise<Response>((_, reject) =>
				init.signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError')))
			);
		vi.mocked(fetch)
			.mockImplementationOnce(hang as typeof fetch)
			.mockResolvedValueOnce({ ok: false, status: 502 } as Response);
		const result = track(untilAnswered(request));
		await vi.advanceTimersByTimeAsync(2999);
		expect(result.at).toBeUndefined();
		online = true;
		await vi.advanceTimersByTimeAsync(1);
		expect(result).toEqual({ value: 'answer', at: 3 });
	});
});
