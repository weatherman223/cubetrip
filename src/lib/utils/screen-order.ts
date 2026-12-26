/** Order in which competitions should load, first one lowest. Hidden ones are left out. */
export type ScreenRank = ReadonlyMap<string, number>;

/**
 * Rank competitions by what the visitor is looking at: the one they opened, then the ones on
 * screen, then the rest. Each group keeps the order of `comps`. Any that `shown` leaves out
 * can't be on screen, so they go along with the next shown one to keep their place in the list.
 */
export function rankByAttention(
	comps: readonly { id: string }[],
	openedId: string | null,
	onScreen: ReadonlySet<string>,
	shown?: { has(id: string): boolean }
): ScreenRank {
	const opened: string[] = [];
	const seen: string[] = [];
	const rest: string[] = [];
	let hidden: string[] = [];
	for (const { id } of comps) {
		if (id === openedId) opened.push(id);
		else if (shown && !shown.has(id)) hidden.push(id);
		else {
			(onScreen.has(id) ? seen : rest).push(...hidden, id);
			hidden = [];
		}
	}
	return new Map([...opened, ...seen, ...rest, ...hidden].map((id, i) => [id, i]));
}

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
