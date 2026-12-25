import { describe, it, expect } from 'vitest';
import { findTopOnScreen } from './screen-order';

const comps = ['A', 'B', 'C', 'D'].map((id) => ({ id }));
const rank = new Map([
	['D', 0],
	['B', 1]
]);

describe('findTopOnScreen', () => {
	it('returns the comp with the lowest rank', () => {
		expect(findTopOnScreen(comps, rank)).toBe(3);
	});

	it('puts comps without a rank last, in list order', () => {
		expect(findTopOnScreen([comps[2], comps[0], comps[1]], rank)).toBe(2);
		expect(findTopOnScreen([comps[2], comps[0]], rank)).toBe(0);
	});

	it('keeps list order when there is no rank at all', () => {
		expect(findTopOnScreen(comps)).toBe(0);
	});

	it('skips comps that are not eligible and returns -1 when none are', () => {
		expect(findTopOnScreen(comps, rank, (c) => c.id !== 'D')).toBe(1);
		expect(findTopOnScreen(comps, rank, () => false)).toBe(-1);
		expect(findTopOnScreen([], rank)).toBe(-1);
	});
});
