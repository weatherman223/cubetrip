import { describe, expect, it } from 'vitest';
import { compareCosts, countChangedCosts } from './cost-order';

const comps = ['a', 'b', 'c', 'd'].map((id) => ({ id }));
const costs = (values: Record<string, number>) => (c: { id: string }) => values[c.id] ?? Infinity;

describe('compareCosts', () => {
	it('puts the cheapest first and leaves unpriced ones in their order at the end', () => {
		const cost = costs({ b: 300, d: 90 });
		const sorted = [...comps].sort((x, y) => compareCosts(cost(x), cost(y)));
		expect(sorted.map((c) => c.id)).toEqual(['d', 'b', 'a', 'c']);
	});
});

describe('countChangedCosts', () => {
	const known = new Map([
		['a', 100],
		['b', Infinity]
	]);

	it('counts prices that arrived, changed or went away since they were recorded', () => {
		expect(countChangedCosts(known, comps, costs({ a: 100 }))).toBe(0);
		expect(countChangedCosts(known, comps, costs({ a: 100, b: 250 }))).toBe(1);
		expect(countChangedCosts(known, comps, costs({ a: 80, b: 250 }))).toBe(2);
		expect(countChangedCosts(known, comps, costs({}))).toBe(1);
	});

	it('counts a priced competition that was not on the list yet', () => {
		expect(countChangedCosts(known, comps, costs({ a: 100, c: 50 }))).toBe(1);
	});

	it('ignores competitions the filters hide', () => {
		expect(countChangedCosts(known, [comps[0]], costs({ a: 100, b: 250 }))).toBe(0);
	});
});
