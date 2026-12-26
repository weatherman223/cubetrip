<script lang="ts">
	import type { EnrichedCompetition } from '$lib/server/wca/types';
	import type { FlightResult } from '$lib/server/flights/types';
	import type { FailedAirportProbe } from '$lib/types';
	import { formatMoney, formatMinorCurrency } from '$lib/utils/currency';
	import { EVENT_NAMES } from '$lib/utils/events';
	import { getRegistrationStatus } from '$lib/utils/enrich-wcif';
	import { getStatusTailwind } from '$lib/utils/status-display';
	import { trackOnScreen } from '$lib/utils/on-screen';
	import EventIcon from './EventIcon.svelte';

	let {
		competition,
		distance = null,
		isDriveable = false,
		unit = 'miles',
		cheapestFlight = null,
		firstPrice = null,
		flightFetchedAt = null,
		flightDaysBefore = null,
		cheaperAltFlight = null,
		cheaperFromAltFlight = null,
		flightFallbackUrl = null,
		flightLoading = false,
		statusLoading = false,
		flightDayProgress = null,
		hasConflict = false,
		nearestAirportIata = null,
		failedAirports = [],
		dataFetchedAt = null,
		onRefresh = null,
		onRetryFailedAirports = null,
		refreshStatus = null,
		currency = 'USD',
		missedEvents = [],
		activeEvents = [],
		excludedEvents = [],
		leaveEarlyLocal = null,
		dirtySchedule = false,
		isBookmarked = false,
		onToggleBookmark = undefined,
		onToggleEvent = undefined,
		onRegenerateFlights = undefined,
		onOpenDrawer = undefined
	}: {
		competition: EnrichedCompetition;
		distance?: number | null;
		isDriveable?: boolean;
		unit?: string;
		cheapestFlight?: FlightResult | null;
		/** A real fare, but not the final answer. Shown only while there is no cheapestFlight. */
		firstPrice?: FlightResult | null;
		flightFetchedAt?: string | null;
		flightDaysBefore?: number | null;
		cheaperAltFlight?: FlightResult | null;
		cheaperFromAltFlight?: FlightResult | null;
		flightFallbackUrl?: string | null;
		flightLoading?: boolean;
		statusLoading?: boolean;
		flightDayProgress?: { daysCompleted: number; totalDays: number } | null;
		hasConflict?: boolean;
		nearestAirportIata?: string | null;
		failedAirports?: FailedAirportProbe[];
		dataFetchedAt?: string | null;
		onRefresh?: ((compId: string) => void) | null;
		onRetryFailedAirports?: ((compId: string, probes?: FailedAirportProbe[]) => void) | null;
		refreshStatus?: 'wcif' | 'flights' | 'done' | 'partial' | 'error' | null;
		currency?: string;
		missedEvents?: string[];
		activeEvents?: string[];
		excludedEvents?: string[];
		leaveEarlyLocal?: string | null;
		dirtySchedule?: boolean;
		isBookmarked?: boolean;
		onToggleBookmark?: () => void;
		onToggleEvent?: (compId: string, eventId: string) => void;
		onRegenerateFlights?: (compId: string) => void;
		onOpenDrawer?: (compId: string) => void;
	} = $props();

	function timeAgo(isoDate: string): string {
		const diffMs = Date.now() - new Date(isoDate).getTime();
		const mins = Math.floor(diffMs / 60000);
		if (mins < 1) return 'just now';
		if (mins < 60) return `${mins}m ago`;
		const hrs = Math.floor(mins / 60);
		return `${hrs}h ago`;
	}

	// Convert ISO 3166-1 alpha-2 to regional indicator emoji (0x1F1E6 = Regional Indicator 'A', 65 = ASCII 'A')
	function countryFlag(iso2: string): string {
		return [...iso2.toUpperCase()]
			.map((c) => String.fromCodePoint(0x1f1e6 - 65 + c.charCodeAt(0)))
			.join('');
	}

	const isCancelled = $derived(competition.cancelled_at !== null);

	/** Strip markdown links: "[text](url)" → "text" */
	function stripLinks(str: string): string {
		return str.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
	}

	const statusConfig = $derived(
		getStatusTailwind(
			getRegistrationStatus(competition),
			isCancelled,
			competition.registrationAnswer ? undefined : competition.wcif?.staleFrom
		)
	);

	const competitorLimit = $derived(
		competition.wcif?.competitorLimit ?? competition.competitor_limit
	);

	const distanceLabel = $derived(
		distance !== null
			? `${Math.round(distance).toLocaleString()} ${unit === 'km' ? 'km' : 'mi'}`
			: null
	);

	const formattedEntryFee = $derived(
		competition.wcif?.baseEntryFee != null
			? formatMinorCurrency(competition.wcif.baseEntryFee, competition.wcif.currencyCode ?? 'USD')
			: null
	);

	const failedDestinations = $derived(
		Array.from(new Set(failedAirports.map((p) => p.destination)))
	);
	const nearestFailed = $derived(
		Boolean(nearestAirportIata && failedDestinations.includes(nearestAirportIata))
	);
	const isRefreshing = $derived(refreshStatus === 'wcif' || refreshStatus === 'flights');
	// Pulse only while a missing status is really on its way: one endless animation
	// is enough to keep an idle tab drawing every frame.
	const isStatusPending = $derived(
		competition.wcif === null && !isCancelled && (statusLoading || refreshStatus === 'wcif')
	);

	function isEventExcluded(eventId: string): boolean {
		if (excludedEvents.includes(eventId)) return true;
		if (activeEvents.length > 0 && !activeEvents.includes(eventId)) return true;
		return false;
	}
</script>

{#snippet firstPriceLines(flight: FlightResult)}
	<p class="font-mono text-[9px] font-semibold tracking-wider text-slate-600">FIRST PRICE</p>
	<p class="font-mono text-lg font-bold text-slate-500">{formatMoney(flight.price, currency)}</p>
	<p class="font-mono text-[9px] font-semibold text-slate-500">
		{flight.origin} → {flight.destination}
	</p>
	{#if flightLoading}<p class="text-[9px] text-slate-600">May go up or down</p>{/if}
{/snippet}

<article
	use:trackOnScreen={competition.id}
	class="group relative overflow-hidden rounded-xl shadow-lg transition-all duration-300 hover:shadow-xl {isDriveable
		? 'ring-2 ring-airline-open/40'
		: ''}"
>
	{#if isDriveable}
		<div class="absolute top-0 left-0 z-10 h-full w-1 bg-airline-open"></div>
	{/if}

	{#if isCancelled}
		<div class="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
			<span
				class="-rotate-12 rounded border-4 border-airline-cancelled px-6 py-2 font-mono text-3xl font-bold tracking-widest text-airline-cancelled opacity-60"
			>
				CANCELLED
			</span>
		</div>
	{/if}

	<div class="flex flex-col md:flex-row" class:opacity-40={isCancelled}>
		<!-- Main section -->
		<div class="flex-1 bg-airline-paper p-5">
			<!-- FLIGHT name -->
			<div class="mb-4 flex items-start justify-between gap-4">
				<div class="min-w-0 flex-1">
					<p class="mb-1 font-mono text-[10px] tracking-widest text-slate-400 uppercase">FLIGHT</p>
					<h3 class="truncate text-lg leading-tight font-bold text-slate-800">
						{competition.name}
					</h3>
				</div>
				<!-- Status + bookmark + refresh -->
				<div class="mt-1 flex items-center gap-2">
					<span
						class="status-dot inline-block h-2 w-2 rounded-full {statusConfig.dot}"
						class:pending={isStatusPending}
					></span>
					<span class="font-mono text-[9px] tracking-wider text-slate-400"
						>{statusConfig.label}</span
					>
					{#if onToggleBookmark}
						<button
							type="button"
							onclick={onToggleBookmark}
							aria-pressed={isBookmarked}
							aria-label={isBookmarked
								? `Remove ${competition.name} from saved trips`
								: `Save ${competition.name} to saved trips`}
							title={isBookmarked ? 'Saved trip' : 'Save trip'}
							class="cursor-pointer rounded px-1 py-0.5 text-sm leading-none transition-colors {isBookmarked
								? 'text-airline-amber'
								: 'text-slate-300 hover:text-airline-amber'}"
						>
							<span aria-hidden="true">{isBookmarked ? '★' : '☆'}</span>
						</button>
					{/if}
					{#if onRefresh}
						{#if refreshStatus === 'wcif'}
							<span class="font-mono text-[9px] text-airline-amber">
								<span class="inline-block animate-spin">↻</span> UPDATING REG
							</span>
						{:else if refreshStatus === 'flights'}
							<span class="font-mono text-[9px] text-airline-amber">
								<span class="inline-block animate-spin">↻</span> CHECKING FARES
							</span>
						{:else if refreshStatus === 'done'}
							<span class="refresh-done font-mono text-[9px] text-airline-open">✓ UPDATED</span>
						{:else if refreshStatus === 'partial'}
							<span class="refresh-done font-mono text-[9px] text-airline-amber"
								>⚠ PARTIALLY UPDATED</span
							>
						{:else if refreshStatus === 'error'}
							<span class="refresh-done font-mono text-[9px] text-airline-cancelled"
								>✗ UPDATE FAILED</span
							>
						{:else}
							<button
								onclick={() => onRefresh?.(competition.id)}
								class="cursor-pointer font-mono text-[9px] text-slate-400 transition-colors hover:text-airline-amber"
								aria-label="Refresh {competition.name}"
							>
								↻
							</button>
						{/if}
					{/if}
				</div>
			</div>

			<!-- Location row -->
			<div class="mb-4 flex flex-wrap items-center gap-x-6 gap-y-2">
				<div>
					<p class="font-mono text-[10px] tracking-widest text-slate-400 uppercase">FROM</p>
					<p class="text-sm font-semibold text-slate-700">
						{countryFlag(competition.country_iso2)}
						{competition.city}
					</p>
				</div>
				<div>
					<p class="font-mono text-[10px] tracking-widest text-slate-400 uppercase">VENUE</p>
					<p class="truncate text-sm text-slate-600">{stripLinks(competition.venue)}</p>
				</div>
				<div>
					<p class="font-mono text-[10px] tracking-widest text-slate-400 uppercase">GATE</p>
					<p class="font-mono text-sm font-semibold text-slate-700">
						{#if competition.wcif}
							{competition.wcif.competitorCount}/{competitorLimit} registered
						{:else}
							{competitorLimit}
						{/if}
					</p>
					{#if dataFetchedAt}
						<p class="text-[8px] text-slate-400">
							Updated {timeAgo(competition.wcif?.staleFrom ?? dataFetchedAt)}
						</p>
					{/if}
				</div>
				<div>
					<p class="font-mono text-[10px] tracking-widest text-slate-400 uppercase">DISTANCE</p>
					<p
						class="font-mono text-sm font-semibold {isDriveable
							? 'text-airline-open'
							: 'text-slate-700'}"
					>
						{#if distanceLabel}
							{#if isDriveable}🚗 {distanceLabel}
								<span class="text-[9px] font-normal text-slate-500"
									>~{Math.max(1, Math.round((distance ?? 0) / (unit === 'km' ? 80 : 50)))}h drive</span
								>
							{:else}✈ {distanceLabel}{/if}
						{:else}
							<span class="text-slate-400">—</span>
						{/if}
					</p>
				</div>
				{#if formattedEntryFee}
					<div>
						<p class="font-mono text-[10px] tracking-widest text-slate-400 uppercase">ENTRY</p>
						<p
							class="inline-block rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs font-semibold text-slate-700"
						>
							{formattedEntryFee}
						</p>
					</div>
				{/if}
			</div>

			<!-- Events row -->
			<div>
				<div class="mb-1.5 flex flex-wrap items-center gap-2">
					<p class="font-mono text-[10px] tracking-widest text-slate-400 uppercase">EVENTS</p>
					{#if leaveEarlyLocal}
						<span
							class="rounded-full bg-airline-sky/15 px-2 py-0.5 font-mono text-[8px] font-semibold tracking-wider text-airline-sky"
						>
							LEAVE EARLY {leaveEarlyLocal.slice(11, 16)}
						</span>
					{/if}
					{#if dirtySchedule}
						<button
							type="button"
							onclick={() => onRegenerateFlights?.(competition.id)}
							disabled={!onRegenerateFlights}
							class="inline-flex cursor-pointer items-center gap-1 rounded-full bg-airline-amber px-2.5 py-0.5 font-mono text-[9px] font-bold tracking-wider text-airline-midnight uppercase shadow-sm transition-colors hover:bg-airline-amber-light disabled:cursor-default"
						>
							↻ RE-SEARCH FLIGHTS
						</button>
					{/if}
				</div>
				<div class="flex flex-wrap gap-1.5 text-lg text-slate-600">
					{#each competition.event_ids as eventId (eventId)}
						{@const excluded = isEventExcluded(eventId)}
						{@const label = EVENT_NAMES[eventId] ?? eventId}
						{#if onToggleEvent}
							<button
								type="button"
								onclick={() => onToggleEvent?.(competition.id, eventId)}
								aria-pressed={!excluded}
								aria-label="{label} ({excluded ? 'skipped' : 'attending'})"
								title="{label} — {excluded ? 'click to include' : 'click to skip'}"
								class="inline-flex cursor-pointer items-center rounded-md border px-1.5 py-0.5 text-base transition-all {excluded
									? 'border-slate-200 bg-slate-100/60 text-slate-400 line-through opacity-40 hover:opacity-70'
									: 'border-slate-300/80 bg-white text-slate-700 hover:border-airline-amber hover:text-slate-900'}"
							>
								<EventIcon {eventId} />
							</button>
						{:else}
							<EventIcon {eventId} />
						{/if}
					{/each}
				</div>
			</div>
		</div>

		<!-- Tear line -->
		<div class="relative hidden w-0 md:block">
			<div class="tear-line absolute inset-0 w-px"></div>
			<div class="tear-notch-top"></div>
			<div class="tear-notch-bottom"></div>
		</div>
		<div class="tear-line-horizontal relative h-px md:hidden"></div>

		<!-- Right stub -->
		<div
			class="flex w-full flex-row items-center justify-between gap-3 bg-airline-paper-warm p-5 md:w-48 md:flex-col md:items-center md:justify-center"
		>
			<div class="text-center">
				<p class="font-mono text-[10px] tracking-widest text-slate-400 uppercase">DATE</p>
				<p class="font-mono text-base leading-tight font-bold text-slate-800">
					{competition.date_range}
				</p>
			</div>

			<div class="flex flex-col items-center gap-2">
				<span
					class="inline-flex items-center gap-1.5 rounded-full px-3 py-0.5 font-mono text-[10px] font-semibold tracking-wider {statusConfig.text} {statusConfig.color}"
				>
					{statusConfig.label}
				</span>

				{#if cheapestFlight && !isDriveable}
					<div class="text-center">
						{#if hasConflict || missedEvents.length > 0}
							<span
								class="mb-1 inline-block rounded-full bg-airline-amber-dark px-2 py-0.5 font-mono text-[8px] font-semibold tracking-wider text-white"
							>
								{#if missedEvents.length > 0}
									⚠ MISSES {missedEvents.map((id) => EVENT_NAMES[id] ?? id).join(', ')}
								{:else}
									⚠ ARRIVES LATE
								{/if}
							</span>
						{:else if flightDaysBefore === 0}
							<span
								class="mb-1 inline-block rounded-full bg-airline-open-deep px-2 py-0.5 font-mono text-[8px] font-semibold tracking-wider text-white"
								title="Outbound departs the morning of day 1 and arrives before your first event"
							>
								SAME-DAY ARRIVAL
							</span>
						{:else if flightDaysBefore && flightDaysBefore > 1}
							<span
								class="mb-1 inline-block rounded-full bg-airline-sky/80 px-2 py-0.5 font-mono text-[8px] font-semibold tracking-wider text-white"
								title="Outbound departs {flightDaysBefore} days before the competition so you arrive in time"
							>
								LEAVES {flightDaysBefore} DAYS BEFORE
							</span>
						{/if}
						<p class="font-mono text-lg font-bold text-airline-amber">
							{formatMoney(cheapestFlight.price, currency)}
						</p>
						<p class="font-mono text-[9px] font-semibold text-slate-500">
							{cheapestFlight.origin} → {cheapestFlight.destination}
						</p>
						{#if nearestAirportIata}
							{#if nearestFailed}
								<p
									class="font-mono text-[8px] font-semibold text-airline-amber-dark"
									title="{nearestAirportIata} errored during search — manually refresh to retry"
								>
									⚠ {nearestAirportIata} FAILED TO LOAD
								</p>
							{:else}
								<p
									class="font-mono text-[8px] text-airline-amber-dark/70"
									title="Nearest airport {nearestAirportIata} had no flights"
								>
									↗ REROUTED FROM {nearestAirportIata}
								</p>
							{/if}
						{/if}
						{#if failedDestinations.length > 0}
							<div
								class="mt-1 rounded border border-airline-amber-dark/40 bg-airline-amber/10 px-1.5 py-1 text-center"
							>
								{#if !nearestFailed}
									<p class="font-mono text-[8px] font-semibold text-airline-amber-dark">
										⚠ {failedDestinations.slice(0, 3).join(', ')}{failedDestinations.length > 3
											? ` +${failedDestinations.length - 3}`
											: ''} failed
									</p>
								{/if}
								{#if onRetryFailedAirports || onRefresh}
									<button
										type="button"
										disabled={isRefreshing}
										onclick={() =>
											onRetryFailedAirports
												? onRetryFailedAirports(competition.id)
												: onRefresh?.(competition.id)}
										class="cursor-pointer font-mono text-[8px] font-bold tracking-wider text-airline-amber-dark underline underline-offset-2 hover:text-airline-midnight disabled:cursor-not-allowed disabled:opacity-50"
									>
										{#if isRefreshing}
											↻ RETRYING...
										{:else}
											↻ RETRY {failedDestinations.length === 1 ? failedDestinations[0] : 'FAILED'}
										{/if}
									</button>
								{:else}
									<p class="text-[8px] text-slate-600">Manually refresh to retry</p>
								{/if}
							</div>
						{/if}
						<p class="text-[9px] text-slate-500">
							{cheapestFlight.airline} · {cheapestFlight.stops === 0
								? 'nonstop'
								: `${cheapestFlight.stops} stop`}
						</p>
						{#if flightFetchedAt}
							<p class="text-[8px] text-slate-400">
								Prices as of {timeAgo(flightFetchedAt)}
							</p>
						{/if}
						{#if cheaperFromAltFlight}
							<div
								class="mt-1.5 rounded border border-airline-sky/30 bg-airline-sky/5 px-2 py-1"
								title="Same destination, cheaper if you depart from {cheaperFromAltFlight.origin}"
							>
								<p class="font-mono text-[9px] font-bold text-airline-sky">
									{formatMoney(cheaperFromAltFlight.price, currency)} via {cheaperFromAltFlight.origin}
									→ {cheaperFromAltFlight.destination}
								</p>
								<p class="text-[8px] text-slate-400">
									Cheaper from {cheaperFromAltFlight.origin}
								</p>
							</div>
						{/if}
						{#if cheaperAltFlight}
							<div
								class="mt-1.5 rounded border border-airline-open/20 bg-airline-open/5 px-2 py-1"
								title="Cheaper if you fly into {cheaperAltFlight.destination} instead"
							>
								<p class="font-mono text-[9px] font-bold text-airline-open">
									{formatMoney(cheaperAltFlight.price, currency)} via {cheaperAltFlight.origin} →
									{cheaperAltFlight.destination}
								</p>
								<p class="text-[8px] text-slate-400">Cheaper but farther</p>
							</div>
						{/if}
						{#if flightFallbackUrl}
							<a
								href={flightFallbackUrl}
								target="_blank"
								rel="noopener noreferrer external"
								class="mt-1 inline-block font-mono text-[8px] tracking-wider text-airline-sky/60 underline-offset-2 transition-colors hover:text-airline-sky hover:underline"
							>
								VIEW ON GOOGLE FLIGHTS
							</a>
						{/if}
					</div>
				{:else if flightLoading && !isDriveable}
					<div class="text-center">
						{#if firstPrice}{@render firstPriceLines(firstPrice)}{/if}
						<span class="fare-dot mr-1 inline-block h-1.5 w-1.5 rounded-full bg-airline-amber"
						></span>
						<p
							class="font-mono text-[9px] tracking-wider {firstPrice
								? 'text-airline-amber-dark'
								: 'text-airline-amber/70'}"
						>
							{firstPrice ? 'STILL CHECKING' : 'SEARCHING FARES'}
						</p>
						{#if flightDayProgress && flightDayProgress.totalDays > 1}
							<p class="mt-0.5 font-mono text-[8px] tracking-wider text-slate-400">
								DAY {flightDayProgress.daysCompleted} OF {flightDayProgress.totalDays}
							</p>
						{/if}
					</div>
				{:else if !isDriveable && !cheapestFlight && (flightFallbackUrl || failedDestinations.length > 0)}
					<div class="text-center">
						{#if firstPrice}
							{@render firstPriceLines(firstPrice)}
							<p class="mb-1 font-mono text-[9px] tracking-wider text-airline-amber-dark">
								NOT CONFIRMED
							</p>
						{/if}
						{#if failedDestinations.length > 0}
							<p class="font-mono text-[8px] font-semibold text-airline-amber-dark">
								⚠ {failedDestinations.slice(0, 3).join(', ')}{failedDestinations.length > 3
									? ` +${failedDestinations.length - 3}`
									: ''} failed to load
							</p>
							{#if onRetryFailedAirports || onRefresh}
								<button
									type="button"
									disabled={isRefreshing}
									onclick={() =>
										onRetryFailedAirports
											? onRetryFailedAirports(competition.id)
											: onRefresh?.(competition.id)}
									class="mt-0.5 mb-1 cursor-pointer font-mono text-[8px] font-bold tracking-wider text-airline-amber-dark underline underline-offset-2 hover:text-airline-midnight disabled:cursor-not-allowed disabled:opacity-50"
								>
									{#if isRefreshing}
										↻ RETRYING...
									{:else}
										↻ RETRY {failedDestinations.length === 1 ? failedDestinations[0] : 'FAILED'}
									{/if}
								</button>
							{:else}
								<p class="mb-1 text-[8px] text-slate-500">Manually refresh to retry</p>
							{/if}
						{:else if !firstPrice}
							<p class="mb-1 text-[9px] text-slate-400">Prices unavailable</p>
						{/if}
						{#if flightFallbackUrl}
							<a
								href={flightFallbackUrl}
								target="_blank"
								rel="noopener noreferrer external"
								class="block font-mono text-[9px] tracking-wider text-airline-sky underline-offset-2 transition-colors hover:text-airline-sky-light hover:underline"
							>
								CHECK GOOGLE FLIGHTS →
							</a>
						{/if}
					</div>
				{/if}

				{#if onOpenDrawer}
					<button
						type="button"
						onclick={() => onOpenDrawer?.(competition.id)}
						class="cursor-pointer rounded-lg bg-airline-midnight px-3 py-1.5 font-mono text-[10px] font-semibold tracking-wider text-airline-amber uppercase transition-colors hover:bg-airline-navy"
					>
						FLIGHTS &amp; SCHEDULE
					</button>
				{/if}

				<a
					href={competition.url?.startsWith('https://') ? competition.url : '#'}
					target="_blank"
					rel="noopener noreferrer external"
					class="font-mono text-[10px] tracking-wider text-airline-sky underline-offset-2 transition-colors hover:text-airline-sky-light hover:underline"
				>
					WCA PAGE ↗
				</a>
			</div>
		</div>
	</div>
</article>

<style>
	.tear-line {
		background-image: repeating-linear-gradient(
			to bottom,
			#cbd5e1 0px,
			#cbd5e1 5px,
			transparent 5px,
			transparent 10px
		);
	}
	.tear-line-horizontal {
		background-image: repeating-linear-gradient(
			to right,
			#cbd5e1 0px,
			#cbd5e1 5px,
			transparent 5px,
			transparent 10px
		);
	}
	.tear-notch-top,
	.tear-notch-bottom {
		position: absolute;
		width: 16px;
		height: 16px;
		background: var(--color-airline-midnight);
		border-radius: 50%;
		left: -8px;
		z-index: 1;
	}
	.tear-notch-top {
		top: -8px;
	}
	.tear-notch-bottom {
		bottom: -8px;
	}

	@keyframes pulse-dot {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.4;
		}
	}
	.status-dot.pending {
		animation: pulse-dot 2s ease-in-out infinite;
	}
	.fare-dot {
		animation: pulse-dot 1s ease-in-out infinite;
	}

	@keyframes fade-done {
		0% {
			opacity: 1;
		}
		70% {
			opacity: 1;
		}
		100% {
			opacity: 0;
		}
	}
	.refresh-done {
		animation: fade-done 2.5s ease-out forwards;
	}
</style>
