import { describe, it, expect } from 'vitest';
import { findTopOnScreen, rankByAttention } from './screen-order';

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

describe('rankByAttention', () => {
	const order = (opened: string | null, onScreen: string[], shown?: string[]) => [
		...rankByAttention(comps, opened, new Set(onScreen), shown && new Set(shown)).entries()
	];

	it('keeps list order when nothing is open or on screen', () => {
		expect(order(null, [])).toEqual([
			['A', 0],
			['B', 1],
			['C', 2],
			['D', 3]
		]);
	});

	it('puts the opened one first, then those on screen, then the rest, each in list order', () => {
		expect(order('D', ['C', 'B']).map(([id]) => id)).toEqual(['D', 'B', 'C', 'A']);
	});

	it('leaves out an opened one that the list does not show', () => {
		expect(order('hidden', ['C']).map(([id]) => id)).toEqual(['C', 'A', 'B', 'D']);
	});

	it('keeps hidden ones in their place when all the shown ones are on screen', () => {
		expect(order(null, ['B', 'D'], ['B', 'D']).map(([id]) => id)).toEqual(['A', 'B', 'C', 'D']);
		expect(order(null, ['A'], ['A']).map(([id]) => id)).toEqual(['A', 'B', 'C', 'D']);
	});

	it('moves a hidden one along with the next shown one', () => {
		expect(order(null, ['D'], ['A', 'B', 'D']).map(([id]) => id)).toEqual(['C', 'D', 'A', 'B']);
		expect(order('D', ['B'], ['A', 'B', 'D']).map(([id]) => id)).toEqual(['D', 'B', 'A', 'C']);
	});
});
