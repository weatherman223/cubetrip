/** Position of each competition on screen, top card first. Hidden ones are left out. */
export type ScreenRank = ReadonlyMap<string, number>;

/**
 * Index of the competition highest on screen among those passing `eligible`, or
 * -1 if none does. Competitions without a rank come last, in list order.
 */
export function findTopOnScreen<T extends { id: string }>(
	comps: readonly T[],
	rank?: ScreenRank,
	eligible?: (comp: T) => boolean
): number {
	let top = -1;
	let topRank = Infinity;
	comps.forEach((comp, i) => {
		if (eligible && !eligible(comp)) return;
		const at = rank?.get(comp.id) ?? Infinity;
		if (top === -1 || at < topRank) {
			top = i;
			topRank = at;
		}
	});
	return top;
}
