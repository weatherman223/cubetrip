/** Cheapest first. Without a price (Infinity) cards keep their order, after all others. */
export function compareCosts(a: number, b: number): number {
	return a === b ? 0 : a - b;
}

/** How many competitions cost something else now than when `known` was recorded. */
export function countChangedCosts<Comp extends { id: string }>(
	known: ReadonlyMap<string, number>,
	comps: Comp[],
	getCost: (comp: Comp) => number
): number {
	return comps.filter((c) => getCost(c) !== (known.get(c.id) ?? Infinity)).length;
}
