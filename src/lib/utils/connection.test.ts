import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connection, untilAnswered } from './connection.svelte';

const LOST = () => Promise.reject(new TypeError('Failed to fetch'));

describe('untilAnswered', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.stubGlobal('window', new EventTarget());
		// Only the check whether the server answers at all uses fetch here.
		vi.stubGlobal('fetch', vi.fn(LOST));
	});

	afterEach(async () => {
		// All requests share one outage clock: an answer ends the outage for the next test.
		await untilAnswered(() => Promise.resolve());
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	/** Track how a promise ended without leaving a rejection unhandled. */
	function track<T>(promise: Promise<T>) {
		const state: { value?: T; error?: unknown; settledAt?: number } = {};
		promise.then(
			(value) => Object.assign(state, { value, settledAt: Date.now() }),
			(error) => Object.assign(state, { error, settledAt: Date.now() })
		);
		return state;
	}

	it('sends one request and never waits while the connection works', async () => {
		const request = vi.fn().mockResolvedValue('answer');
		expect(await untilAnswered(request)).toBe('answer');
		expect(request).toHaveBeenCalledTimes(1);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('repeats the same request after 1, 2, 4 and then 5 seconds until it is answered', async () => {
		const start = Date.now();
		const sentAt: number[] = [];
		const request = vi.fn(() => {
			sentAt.push((Date.now() - start) / 1000);
			return sentAt.length < 6 ? LOST() : Promise.resolve('answer');
		});
		const result = track(untilAnswered(request, { patient: true }));

		await vi.advanceTimersByTimeAsync(60_000);
		expect(sentAt).toEqual([0, 1, 3, 7, 12, 17]);
		expect(result.value).toBe('answer');
	});

	it('resumes every waiting request as soon as the browser is back online', async () => {
		let online = false;
		const request = vi.fn(() => (online ? Promise.resolve('answer') : LOST()));
		const results = [1, 2, 3].map(() => track(untilAnswered(request, { patient: true })));
		await vi.advanceTimersByTimeAsync(8000);
		expect(connection.lost).toBe(true);

		online = true;
		window.dispatchEvent(new Event('online'));
		await vi.advanceTimersByTimeAsync(0);

		expect(results.map((r) => r.value)).toEqual(['answer', 'answer', 'answer']);
		expect(connection.lost).toBe(false);
		expect(vi.getTimerCount()).toBe(0);
	});

	it('is still lost when a request from before the drop is answered late', async () => {
		let answerLate!: (value: string) => void;
		const late = track(untilAnswered(() => new Promise<string>((r) => (answerLate = r))));
		await vi.advanceTimersByTimeAsync(100);
		const controller = new AbortController();
		track(untilAnswered(LOST, { signal: controller.signal, patient: true }));
		await vi.advanceTimersByTimeAsync(100);

		answerLate('answer');
		await vi.advanceTimersByTimeAsync(0);
		expect(late.value).toBe('answer');
		expect(connection.lost).toBe(true);

		controller.abort();
		await vi.advanceTimersByTimeAsync(0);
	});

	it('gives up after 10 seconds by default, and later requests then fail at once', async () => {
		const start = Date.now();
		const first = track(untilAnswered(LOST));
		await vi.advanceTimersByTimeAsync(9999);
		expect(first.settledAt).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(first.error).toBeInstanceOf(TypeError);
		expect(first.settledAt).toBe(start + 10_000);
		expect(connection.lost).toBe(false);

		// A card refresh checks many routes in turn: only the first may hold it up.
		const next = track(untilAnswered(LOST));
		await vi.advanceTimersByTimeAsync(0);
		expect(next.settledAt).toBe(start + 10_000);
	});

	it('keeps a patient request going for 30 minutes', async () => {
		const start = Date.now();
		const result = track(untilAnswered(LOST, { patient: true }));
		await vi.advanceTimersByTimeAsync(30 * 60_000 - 1);
		expect(result.settledAt).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(result.settledAt).toBe(start + 30 * 60_000);
	});

	it('does not count the time a laptop slept', async () => {
		let online = false;
		const request = () => (online ? Promise.resolve('answer') : LOST());
		const result = track(untilAnswered(request, { patient: true }));
		await vi.advanceTimersByTimeAsync(500);

		vi.setSystemTime(Date.now() + 8 * 3600_000);
		await vi.advanceTimersByTimeAsync(10_000); // awake, but Wi-Fi isn't back yet
		expect(result.settledAt).toBeUndefined();

		online = true;
		await vi.advanceTimersByTimeAsync(5000);
		expect(result.value).toBe('answer');
	});

	it('stops at once when cancelled, and the next request gets its full waiting time', async () => {
		const controller = new AbortController();
		const start = Date.now();
		const result = track(untilAnswered(LOST, { signal: controller.signal, patient: true }));
		await vi.advanceTimersByTimeAsync(20_500);
		controller.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(result.settledAt).toBe(start + 20_500);
		expect(connection.lost).toBe(false);
		expect(vi.getTimerCount()).toBe(0);

		const next = track(untilAnswered(LOST));
		await vi.advanceTimersByTimeAsync(9999);
		expect(next.settledAt).toBeUndefined();
		await vi.advanceTimersByTimeAsync(1);
		expect(next.error).toBeInstanceOf(TypeError);
	});

	it('passes on cancellations and unreadable answers without waiting', async () => {
		for (const error of [new DOMException('Aborted', 'AbortError'), new SyntaxError('bad JSON')]) {
			const request = vi.fn(() => Promise.reject(error));
			await expect(untilAnswered(request)).rejects.toBe(error);
			expect(request).toHaveBeenCalledTimes(1);
		}
	});

	describe('one request always fails while the server works', () => {
		const answerAfter = (ms: number) => () => new Promise((r) => setTimeout(() => r('answer'), ms));

		beforeEach(() => vi.stubGlobal('fetch', vi.fn(answerAfter(50))));

		it('gives up on it after 5 tries, and slow answers to others are unaffected', async () => {
			const start = Date.now();
			const bad = vi.fn(LOST);
			const badResult = track(untilAnswered(bad, { patient: true }));
			const requests = Array.from({ length: 5 }, () => vi.fn(answerAfter(8000)));
			const others = requests.map((r) => track(untilAnswered(r, { patient: true })));

			await vi.advanceTimersByTimeAsync(60_000);
			expect(badResult.error).toBeInstanceOf(TypeError);
			expect(badResult.settledAt).toBe(start + 12_000);
			expect(bad).toHaveBeenCalledTimes(5);
			expect(others.map((o) => [o.value, o.settledAt])).toEqual(
				Array(5).fill(['answer', start + 8000])
			);
			for (const r of requests) expect(r).toHaveBeenCalledTimes(1);
		});

		it('gives up when nobody else is being answered, with one shared check per round', async () => {
			const start = Date.now();
			const stuck = [1, 2, 3, 4, 5].map(() => track(untilAnswered(LOST, { patient: true })));
			await vi.advanceTimersByTimeAsync(999);
			expect(fetch).not.toHaveBeenCalled();
			expect(connection.lost).toBe(true);

			await vi.advanceTimersByTimeAsync(100);
			expect(connection.lost).toBe(false);

			await vi.advanceTimersByTimeAsync(60_000);
			expect(stuck.map((r) => r.settledAt)).toEqual(Array(5).fill(start + 12_000));
			expect(fetch).toHaveBeenCalledTimes(3);
		});
	});

	it('does not give up in a real drop, however many late answers still arrive', async () => {
		let online = false;
		const request = () => (online ? Promise.resolve('answer') : LOST());
		for (let s = 1; s <= 20; s++) {
			void untilAnswered(() => new Promise((r) => setTimeout(() => r('late'), s * 1000)));
		}
		await vi.advanceTimersByTimeAsync(100);
		const result = track(untilAnswered(request, { patient: true }));
		await vi.advanceTimersByTimeAsync(15 * 60_000);
		expect(result.settledAt).toBeUndefined();

		online = true;
		await vi.advanceTimersByTimeAsync(5000);
		expect(result.value).toBe('answer');
	});
});
