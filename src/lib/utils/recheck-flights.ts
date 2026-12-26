import type { CompFlightData } from '$lib/types';
import { fetchFlightsForCompetitions } from './flight-search';

/** Whether a route has flights now that had none, without losing an old fare to a failed lookup. */
export function hasNewFlights(old: CompFlightData, next: CompFlightData): boolean {
	const before = new Set(old.servedRoutes);
	const hasFailed = (route: string) =>
		next.failedAirports?.some((p) => route.startsWith(`${p.origin}:${p.destination}:`));
	return (next.servedRoutes ?? []).some((r) => !before.has(r)) && ![...before].some(hasFailed);
}

/**
 * Runs fetchFlightsForCompetitions twice. The first time, expired "no flights" answers will
 * do. Then it calls `onRecheck` and searches the competitions that used one again, without
 * them. A card only changes if one of its routes has flights now that had none before.
 */
export async function searchFlightsTwice(
	onRecheck: () => void,
	...args: Parameters<typeof fetchFlightsForCompetitions>
): Promise<void> {
	const [comps, homes, distances, radius, onUpdate, maxDays, onDayProgress, ...rest] = args;
	const [skipClosed, onRouteEvent, signal, options] = rest;

	const stale = new Set<string>();
	const shown = await fetchFlightsForCompetitions(
		comps,
		homes,
		distances,
		radius,
		onUpdate,
		maxDays,
		onDayProgress,
		skipClosed,
		onRouteEvent,
		signal,
		{
			...options,
			onStale: (id) => stale.add(id),
			// Leave competitions that old details call closed to the second search. It waits
			// for their fresh details, in case they reopened.
			detailsPending: (c) => c.wcif === null && Boolean(options?.detailsPending?.(c))
		}
	);
	if (signal?.aborted) return;
	onRecheck();

	const seen = new Set<CompFlightData>();
	const isWanted = options?.isWanted ?? (() => true);
	await fetchFlightsForCompetitions(
		comps
			.filter((c) => stale.has(c.id) || (!shown.has(c.id) && isWanted(c)))
			// Soonest first, like the page.
			.sort((a, b) => a.start_date.localeCompare(b.start_date)),
		homes,
		distances,
		radius,
		(found) => {
			for (const [id, next] of found) {
				if (seen.has(next)) continue;
				seen.add(next);
				const old = shown.get(id);
				// One at a time: other cards may have return flights or retries added since.
				if (!old || hasNewFlights(old, next)) onUpdate(new Map([[id, next]]));
			}
		},
		maxDays,
		undefined,
		skipClosed,
		undefined,
		signal,
		// These have a price already, and are checked whatever the filter shows by then. The page
		// itself searches cards again that need other flights after a filter change.
		{ ...options, onFirstPrice: undefined, isWanted: undefined, shouldChooseAgain: undefined }
	);
}
