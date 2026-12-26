import type { CompFlightData } from '$lib/types';

type Ids = { has(id: string): boolean };
type Flights = ReadonlyMap<string, Pick<CompFlightData, 'failedAirports'>>;

/**
 * Tracks what a flight search still has to cover while the event filter changes. Each run
 * searches only what is shown: what the filter shows, plus the competition in the drawer.
 */
export function trackFlightRuns<Comp extends { id: string }>(comps: Comp[]) {
	let unsearched = comps;
	let isRunning = true;
	return {
		get unsearched() {
			return unsearched;
		},
		/** Whatever is shown when a run ends was searched, or skipped because it's closed. */
		finish(found: Ids, shown: Ids) {
			isRunning = false;
			unsearched = unsearched.filter((c) => !found.has(c.id) && !shown.has(c.id));
		},
		/**
		 * Starts another run if one is needed, and says so. A run that is still going picks up
		 * newly shown competitions itself. Like every new search, a run retries failed lookups.
		 */
		startNext(shown: Ids, flights: Flights): boolean {
			if (isRunning || !unsearched.some((c) => shown.has(c.id))) return false;
			isRunning = true;
			unsearched = comps.filter(
				(c) => unsearched.includes(c) || flights.get(c.id)?.failedAirports?.length
			);
			return true;
		}
	};
}
