import type { EnrichedCompetition } from '$lib/server/wca/types';
import type { UserPreferences } from '$lib/stores/preferences.svelte';
import type { CompFlightData } from '$lib/types';
import type { FlightSearchOptions } from './flight-search';

/** How long after a search its fares may be reused. The server keeps "no flights" for 2 hours. */
export const REUSE_MS = 30 * 60 * 1000;

/**
 * Preferences that only choose which competitions or loaded fares are shown. Every
 * other one counts as changing the fares, so a new preference causes a full search
 * unless someone adds it here. The type rejects anything the search takes as an option.
 */
const DISPLAY_ONLY: readonly Exclude<keyof UserPreferences, keyof FlightSearchOptions>[] = [
	'allowedCountries',
	'maxDistanceKm',
	'maxPrice',
	'hideWaitlist'
];

type GetCompOptions = NonNullable<FlightSearchOptions['getCompOptions']>;

/** What a competition's fares were searched with, and when (browser clock). */
interface FareSearch {
	settings: string;
	compOptions: string;
	wcif: EnrichedCompetition['wcif'];
	at: number;
}

// Tied to the exact result object, so fares that anything else replaces or merges
// into (a refresh, a retry, return flights) are searched again.
const searches = new WeakMap<CompFlightData, FareSearch>();

function fareSettings(prefs: UserPreferences): string {
	const displayOnly: readonly string[] = DISPLAY_ONLY;
	return JSON.stringify(Object.entries(prefs).filter(([name]) => !displayOnly.includes(name)));
}

/**
 * Follows one run of the flight search, so that the next run can skip competitions
 * for which it would only repeat this one.
 */
export function trackFareSearches(prefs: UserPreferences, getCompOptions: GetCompOptions) {
	const settings = fareSettings(prefs);
	const started = new Map<string, FareSearch>();
	const describe = (comp: EnrichedCompetition, compOptions: unknown): FareSearch => ({
		settings,
		compOptions: JSON.stringify(compOptions),
		wcif: comp.wcif,
		at: Date.now()
	});

	return {
		/** Whether `fares` came from a recent, complete search with the same inputs. */
		canReuse(comp: EnrichedCompetition, fares: CompFlightData | undefined): boolean {
			const made = fares && searches.get(fares);
			if (!made || (fares.failedAirports?.length ?? 0) > 0) return false;
			// Chosen without the schedule, which can still arrive during the next search
			if (made.wcif === null) return false;
			const wanted = describe(comp, getCompOptions(comp));
			const age = wanted.at - made.at;
			return (
				made.settings === wanted.settings &&
				made.compOptions === wanted.compOptions &&
				made.wcif === wanted.wcif &&
				age >= 0 &&
				age < REUSE_MS
			);
		},

		/**
		 * Returns the options to search a competition with, and notes them: events and
		 * schedule can change while its search runs.
		 */
		start(comp: EnrichedCompetition) {
			const compOptions = getCompOptions(comp);
			started.set(comp.id, describe(comp, compOptions));
			return compOptions;
		},

		finish(compId: string, fares: CompFlightData): void {
			const search = started.get(compId);
			if (search) searches.set(fares, search);
		}
	};
}
