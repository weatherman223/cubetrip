<script lang="ts">
	import type { EnrichedCompetition } from '$lib/server/wca/types';
	import type { FlightResult } from '$lib/server/flights/types';
	import type { AirportFlight, CompFlightData, FailedAirportProbe } from '$lib/types';
	import CompetitionCard from './CompetitionCard.svelte';
	import StatusMessage from './StatusMessage.svelte';
	import { isFlightLate } from '$lib/utils/flight-search';

	type ExtendedCompFlightData = CompFlightData & {
		itineraries?: AirportFlight[];
		returnDateUsed?: string;
		returnItineraries?: FlightResult[];
		currency?: string;
	};

	interface FilteredCompFlightSelection {
		primary: AirportFlight | null;
		cheaperAlt: AirportFlight | null;
		cheaperFromAlt: AirportFlight | null;
		isLate: boolean;
		missedEvents: string[];
	}

	let {
		competitions,
		loading,
		error,
		onRetry,
		distances = new Map(),
		driveableRadius = 300,
		unit = 'miles',
		flights = new Map(),
		firstPrices = new Map(),
		flightsLoading = false,
		statusesLoading = false,
		flightDayProgress = new Map(),
		dataFetchedAt = null,
		onRefresh = null,
		onRetryFailedAirports = null,
		refreshStatuses = new Map(),
		emptyMessage = null,
		currency = 'USD',
		activeEventsByComp = new Map(),
		excludedEventsByComp = new Map(),
		leaveEarlyByComp = new Map(),
		dirtyComps = new Set<string>(),
		missedEventsByComp = new Map(),
		conflictsByComp = new Map(),
		bookmarkedIds = new Set<string>(),
		onToggleBookmark = undefined,
		onToggleEvent = undefined,
		onRegenerateFlights = undefined,
		onOpenDrawer = undefined,
		filteredFlights = new Map()
	}: {
		competitions: EnrichedCompetition[];
		loading: boolean;
		error: string | null;
		onRetry: () => void;
		distances?: Map<string, number>;
		driveableRadius?: number;
		unit?: string;
		flights?: Map<string, ExtendedCompFlightData>;
		/** Real fares to show until a competition has a result of its own. */
		firstPrices?: Map<string, FlightResult>;
		flightsLoading?: boolean;
		statusesLoading?: boolean;
		flightDayProgress?: Map<string, { daysCompleted: number; totalDays: number }>;
		dataFetchedAt?: string | null;
		onRefresh?: ((compId: string) => void) | null;
		onRetryFailedAirports?: ((compId: string, probes?: FailedAirportProbe[]) => void) | null;
		refreshStatuses?: Map<string, 'wcif' | 'flights' | 'done' | 'partial' | 'error'>;
		/** Override for the zero-results copy — e.g. when filters (not the date
		 * range) are what emptied the list. */
		emptyMessage?: string | null;
		currency?: string;
		activeEventsByComp?: Map<string, string[]>;
		excludedEventsByComp?: Map<string, string[]>;
		leaveEarlyByComp?: Map<string, string | null>;
		dirtyComps?: Set<string>;
		missedEventsByComp?: Map<string, string[]>;
		conflictsByComp?: Map<string, boolean>;
		bookmarkedIds?: Set<string>;
		onToggleBookmark?: (comp: EnrichedCompetition) => void;
		onToggleEvent?: (compId: string, eventId: string) => void;
		onRegenerateFlights?: (compId: string) => void;
		onOpenDrawer?: (compId: string) => void;
		filteredFlights?: Map<string, FilteredCompFlightSelection>;
	} = $props();

	// Drawing every card of a long search at once freezes the page, on a phone for half a
	// second. So the first screen comes first and the rest follows in steps.
	const STEP = 8;
	let drawnCount = $state(STEP);
	const total = $derived(competitions.length);
	$effect(() => {
		if (loading) {
			drawnCount = STEP;
		} else if (drawnCount < total) {
			const nextStep = setTimeout(() => (drawnCount += STEP));
			return () => clearTimeout(nextStep);
		}
	});
</script>

{#if loading}
	<StatusMessage variant="loading" />
{:else if error}
	<StatusMessage variant="error" message={error} {onRetry} />
{:else if competitions.length === 0}
	<StatusMessage variant="empty" message={emptyMessage ?? undefined} />
{:else}
	<div class="flex flex-col gap-4">
		{#each competitions.slice(0, drawnCount) as competition (competition.id)}
			{@const dist = distances.get(competition.id) ?? null}
			{@const flightData = flights.get(competition.id)}
			{@const filtered = filteredFlights.get(competition.id)}
			{@const isDriveable = dist !== null && dist <= driveableRadius}
			{@const primaryFlight = filtered ? filtered.primary : (flightData?.primary ?? null)}
			{@const flight = primaryFlight?.flight ?? null}
			{@const cheaperAltFlight = filtered
				? (filtered.cheaperAlt?.flight ?? null)
				: (flightData?.cheaperAlt?.flight ?? null)}
			{@const cheaperFromAltFlight = filtered
				? (filtered.cheaperFromAlt?.flight ?? null)
				: (flightData?.cheaperFromAlt?.flight ?? null)}
			{@const missedEvents = filtered
				? filtered.missedEvents
				: (missedEventsByComp.get(competition.id) ?? [])}
			{@const conflict = conflictsByComp.has(competition.id)
				? Boolean(conflictsByComp.get(competition.id))
				: filtered
					? filtered.isLate
					: !!(
							primaryFlight &&
							isFlightLate(primaryFlight.flight, competition, primaryFlight.daysBefore)
						)}
			{@const dayProgress = flightDayProgress.get(competition.id) ?? null}
			{@const activeEvents = activeEventsByComp.get(competition.id) ?? []}
			{@const excludedEvents = excludedEventsByComp.get(competition.id) ?? []}
			{@const leaveEarlyLocal = leaveEarlyByComp.get(competition.id) ?? null}
			{@const dirtySchedule = dirtyComps.has(competition.id)}
			{@const isBookmarked = bookmarkedIds.has(competition.id)}
			<CompetitionCard
				{competition}
				distance={dist}
				{isDriveable}
				{unit}
				cheapestFlight={flight}
				firstPrice={flightData?.primary ? null : (firstPrices.get(competition.id) ?? null)}
				flightFetchedAt={primaryFlight?.fetchedAt ?? null}
				flightDaysBefore={primaryFlight?.daysBefore ?? null}
				{cheaperAltFlight}
				{cheaperFromAltFlight}
				flightFallbackUrl={primaryFlight?.fallbackUrl ?? flightData?.fallbackUrl ?? null}
				flightLoading={flightsLoading && !isDriveable && !flightData}
				statusLoading={statusesLoading}
				flightDayProgress={dayProgress}
				hasConflict={conflict}
				nearestAirportIata={flightData?.nearestAirportIata ?? null}
				failedAirports={flightData?.failedAirports ?? []}
				{dataFetchedAt}
				{onRefresh}
				{onRetryFailedAirports}
				refreshStatus={refreshStatuses.get(competition.id) ?? null}
				{currency}
				{missedEvents}
				{activeEvents}
				{excludedEvents}
				{leaveEarlyLocal}
				{dirtySchedule}
				{isBookmarked}
				onToggleBookmark={onToggleBookmark ? () => onToggleBookmark(competition) : undefined}
				{onToggleEvent}
				{onRegenerateFlights}
				{onOpenDrawer}
			/>
		{/each}
	</div>
{/if}
