import { selectFilteredFlight } from './flight-search';

type Args = Parameters<typeof selectFilteredFlight>;
type Selection = ReturnType<typeof selectFilteredFlight>;
type PlainValue = string | number | boolean | null | undefined | readonly string[];

const remembered = new WeakMap<
	Args[0],
	{ wcif: Args[1]['wcif']; rest: string; selection: Selection }
>();

/**
 * `selectFilteredFlight` that returns its last answer until one of its arguments changes,
 * so one new fare or status costs one calculation instead of one per competition.
 *
 * All the arguments are compared, and the calculation sees nothing else:
 *   - `data` by identity. Every fare update replaces it. Dropping it (new search, going
 *     home) also frees the remembered answer, so there is nothing to clear.
 *   - `wcif` by identity. It is only ever replaced whole: a write inside it, such as
 *     `comp.wcif.venueTimezone = …`, would go unnoticed.
 *   - The start date and every filter by content, because the page rebuilds the event
 *     lists far more often than they change.
 */
export function rememberedFlightSelection(
	data: Args[0],
	{ start_date, wcif }: Args[1],
	filters: Args[2]
): Selection {
	// `satisfies` rejects a new filter whose content JSON would lose, such as a Set.
	const rest = JSON.stringify([start_date, filters satisfies Record<string, PlainValue>]);
	const last = remembered.get(data);
	if (last && last.wcif === wcif && last.rest === rest) return last.selection;

	const selection = selectFilteredFlight(data, { start_date, wcif }, filters);
	remembered.set(data, { wcif, rest, selection });
	return selection;
}
