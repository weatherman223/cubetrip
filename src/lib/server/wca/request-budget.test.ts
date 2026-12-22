import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RequestBudget, WCA_DETAIL_LIMIT, WCA_LIST_LIMIT, WCA_WINDOW_MS } from './request-budget';

describe('RequestBudget', () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('allows up to the limit, then asks callers to wait for the window to clear', () => {
		const budget = new RequestBudget();
		for (let i = 0; i < WCA_DETAIL_LIMIT; i++) expect(budget.tryClaim(WCA_DETAIL_LIMIT)).toBe(0);
		vi.advanceTimersByTime(10_000);
		expect(budget.tryClaim(WCA_DETAIL_LIMIT)).toBe(WCA_WINDOW_MS - 10_000);

		vi.advanceTimersByTime(WCA_WINDOW_MS - 10_000);
		for (let i = 0; i < WCA_DETAIL_LIMIT; i++) expect(budget.tryClaim(WCA_DETAIL_LIMIT)).toBe(0);
	});

	it('keeps room for list requests when details have used up their share', () => {
		const budget = new RequestBudget();
		while (budget.tryClaim(WCA_DETAIL_LIMIT) === 0);
		for (let i = WCA_DETAIL_LIMIT; i < WCA_LIST_LIMIT; i++) {
			expect(budget.tryClaim(WCA_LIST_LIMIT)).toBe(0);
		}
		expect(budget.tryClaim(WCA_LIST_LIMIT)).toBeGreaterThan(0);
	});

	it('never lets more than 60 requests into any one minute', () => {
		const budget = new RequestBudget();
		const sent: number[] = [];
		for (let t = 0; t < 300_000; t += 200) {
			if (budget.tryClaim(t % 1000 === 0 ? WCA_LIST_LIMIT : WCA_DETAIL_LIMIT) === 0) sent.push(t);
			vi.advanceTimersByTime(200);
		}
		const busiest = Math.max(
			...sent.map((s) => sent.filter((t) => t >= s && t < s + WCA_WINDOW_MS).length)
		);
		expect(busiest).toBeLessThanOrEqual(60);
		expect(sent.length).toBeGreaterThan(WCA_LIST_LIMIT * 3);
	});

	it('block() holds every request until it expires', () => {
		const budget = new RequestBudget();
		budget.block(60_000);
		expect(budget.tryClaim(WCA_LIST_LIMIT)).toBe(60_000);
		vi.advanceTimersByTime(60_000);
		expect(budget.tryClaim(WCA_LIST_LIMIT)).toBe(0);
	});
});
