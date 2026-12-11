<script lang="ts">
	import type { EnrichedCompetition, EventScheduleRound } from '$lib/server/wca/types';
	import type { FlightResult } from '$lib/server/flights/types';
	import type { AirportFlight, CompFlightData } from '$lib/types';
	import { computeEffectiveWindow, addMinutesToLocal } from '$lib/utils/enrich-wcif';
	import { formatMoney, formatMinorCurrency } from '$lib/utils/currency';
	import { utcToVenueLocal } from '$lib/utils/dates';
	import { EVENT_NAMES } from '$lib/utils/events';
	import { getStatusTailwind } from '$lib/utils/status-display';
	import EventIcon from './EventIcon.svelte';

	type ExtendedCompFlightData = CompFlightData & {
		itineraries?: AirportFlight[];
		returnDateUsed?: string;
		returnItineraries?: FlightResult[];
		currency?: string;
	};

	let {
		open = false,
		competition = null,
		onClose,
		distance = null,
		isDriveable = false,
		unit = 'miles',
		flightData = null,
		primaryFlight = null,
		cheaperAltFlight = null,
		cheaperFromAltFlight = null,
		hasConflict = false,
		missedEvents = [],
		activeEvents = [],
		leaveEarlyLocal = null,
		dirtySchedule = false,
		arrivalBufferMinutes = 90,
		departureBufferMinutes = 120,
		currency = 'USD',
		isBookmarked = false,
		onToggleBookmark = undefined,
		onToggleEvent = undefined,
		onLeaveEarlyChange = undefined,
		onRegenerateFlights = undefined,
		onFetchReturnFlights = undefined,
		returnFlightsLoading = false,
		onRefresh = null,
		refreshStatus = null
	}: {
		open?: boolean;
		competition?: EnrichedCompetition | null;
		onClose: () => void;
		distance?: number | null;
		isDriveable?: boolean;
		unit?: string;
		flightData?: ExtendedCompFlightData | null;
		primaryFlight?: AirportFlight | null;
		cheaperAltFlight?: AirportFlight | null;
		cheaperFromAltFlight?: AirportFlight | null;
		hasConflict?: boolean;
		missedEvents?: string[];
		activeEvents?: string[];
		leaveEarlyLocal?: string | null;
		dirtySchedule?: boolean;
		arrivalBufferMinutes?: number;
		departureBufferMinutes?: number;
		currency?: string;
		isBookmarked?: boolean;
		onToggleBookmark?: () => void;
		onToggleEvent?: (compId: string, eventId: string) => void;
		onLeaveEarlyChange?: (compId: string, leaveEarlyLocal: string | null) => void;
		onRegenerateFlights?: (compId: string) => void;
		onFetchReturnFlights?: (compId: string, returnDate: string) => Promise<void>;
		returnFlightsLoading?: boolean;
		onRefresh?: ((compId: string) => void) | null;
		refreshStatus?: 'wcif' | 'flights' | 'done' | 'partial' | 'error' | null;
	} = $props();

	let activeTab = $state<'flights' | 'schedule'>('flights');
	let lastOpenedCompId = $state<string | null>(null);
	let panelEl = $state<HTMLDivElement | undefined>(undefined);
	let lastTrigger: HTMLElement | null = null;

	$effect(() => {
		if (open && competition) {
			if (lastOpenedCompId !== competition.id) {
				activeTab = 'flights';
				lastOpenedCompId = competition.id;
			}
			if (panelEl && !lastTrigger && document.activeElement instanceof HTMLElement) {
				lastTrigger = document.activeElement;
				panelEl.focus();
			}
		} else if (!open) {
			lastOpenedCompId = null;
			if (lastTrigger) {
				lastTrigger.focus();
				lastTrigger = null;
			}
		}
	});

	const FOCUSABLE = 'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])';

	function handleBackdrop(e: MouseEvent) {
		if (e.target === e.currentTarget) onClose();
	}

	function handleKeydown(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			onClose();
			return;
		}
		if (e.key === 'Tab' && panelEl) {
			const focusable = [...panelEl.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
				(el) => !el.hasAttribute('disabled') && el.offsetParent !== null
			);
			if (focusable.length === 0) return;

			const first = focusable[0];
			const last = focusable[focusable.length - 1];

			if (e.shiftKey && document.activeElement === first) {
				e.preventDefault();
				last.focus();
			} else if (!e.shiftKey && document.activeElement === last) {
				e.preventDefault();
				first.focus();
			}
		}
	}

	const MONTHS = [
		'Jan',
		'Feb',
		'Mar',
		'Apr',
		'May',
		'Jun',
		'Jul',
		'Aug',
		'Sep',
		'Oct',
		'Nov',
		'Dec'
	];

	function countryFlag(iso2: string): string {
		if (!iso2 || iso2.length !== 2) return '';
		return [...iso2.toUpperCase()]
			.map((c) => String.fromCodePoint(0x1f1e6 - 65 + c.charCodeAt(0)))
			.join('');
	}

	function stripLinks(str: string): string {
		return str.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
	}

	function formatDuration(minutes: number): string {
		if (!Number.isFinite(minutes) || minutes <= 0) return '—';
		const hrs = Math.floor(minutes / 60);
		const mins = Math.round(minutes % 60);
		if (hrs === 0) return `${mins}m`;
		if (mins === 0) return `${hrs}h`;
		return `${hrs}h ${mins}m`;
	}

	function formatLocalDateTime(iso: string | null | undefined): string {
		if (!iso) return 'Time N/A';
		const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(iso);
		if (!m) return iso;
		const month = MONTHS[Number(m[2]) - 1] ?? m[2];
		return `${month} ${Number(m[3])}, ${m[4]}:${m[5]}`;
	}

	function formatLocalTime(iso: string | null | undefined): string {
		if (!iso) return '—';
		const m = /T(\d{2}):(\d{2})/.exec(iso);
		return m ? `${m[1]}:${m[2]}` : iso;
	}

	function formatDayHeader(ymd: string): string {
		const dt = new Date(`${ymd}T12:00:00Z`);
		if (Number.isNaN(dt.getTime())) return ymd;
		return new Intl.DateTimeFormat('en-US', {
			timeZone: 'UTC',
			weekday: 'short',
			month: 'short',
			day: 'numeric'
		}).format(dt);
	}

	function shiftYmd(ymd: string, days: number): string {
		return addMinutesToLocal(`${ymd}T12:00:00`, days * 1440).slice(0, 10);
	}

	const isCancelled = $derived(competition?.cancelled_at !== null);
	const statusConfig = $derived(
		getStatusTailwind(competition?.wcif?.registrationStatus, isCancelled)
	);
	const competitorLimit = $derived(
		competition ? (competition.wcif?.competitorLimit ?? competition.competitor_limit) : null
	);
	const distanceLabel = $derived(
		distance !== null
			? `${Math.round(distance).toLocaleString()} ${unit === 'km' ? 'km' : 'mi'}`
			: null
	);
	const formattedEntryFee = $derived(
		competition?.wcif?.baseEntryFee != null
			? formatMinorCurrency(competition.wcif.baseEntryFee, competition.wcif.currencyCode ?? 'USD')
			: null
	);

	const effectiveActiveEvents = $derived(activeEvents.length > 0 ? activeEvents : undefined);
	const effectiveWindow = $derived(
		competition
			? computeEffectiveWindow(competition, effectiveActiveEvents, leaveEarlyLocal)
			: { startUtc: null, endUtc: null, startLocal: null, endLocal: null, activeEventIds: [] }
	);
	const lastActiveEventWindow = $derived(
		competition
			? computeEffectiveWindow(competition, effectiveActiveEvents, null)
			: { startUtc: null, endUtc: null, startLocal: null, endLocal: null, activeEventIds: [] }
	);

	const effectivePrimary = $derived(primaryFlight ?? flightData?.primary ?? null);
	const effectiveCheaperAlt = $derived(cheaperAltFlight ?? flightData?.cheaperAlt ?? null);
	const effectiveCheaperFromAlt = $derived(
		cheaperFromAltFlight ?? flightData?.cheaperFromAlt ?? null
	);

	const outboundArrivalLocal = $derived(effectivePrimary?.flight.arrivalTime || null);
	const readyAtVenueLocal = $derived(
		outboundArrivalLocal ? addMinutesToLocal(outboundArrivalLocal, arrivalBufferMinutes) : null
	);
	const isLateOrConflicted = $derived(hasConflict || missedEvents.length > 0);
	const missedEventNames = $derived(missedEvents.map((id) => EVENT_NAMES[id] ?? id));

	function itineraryKey(item: AirportFlight): string {
		const f = item.flight;
		return `${f.origin}-${f.destination}-${f.departureTime}-${f.arrivalTime}-${f.price}-${item.daysBefore}`;
	}

	const outboundItineraries = $derived.by(() => {
		const raw =
			flightData?.itineraries && flightData.itineraries.length > 0
				? flightData.itineraries
				: [effectivePrimary, effectiveCheaperAlt, effectiveCheaperFromAlt].filter(
						(x): x is AirportFlight => Boolean(x)
					);

		const seen: Record<string, true> = Object.create(null);
		const deduped: AirportFlight[] = [];
		for (const item of raw) {
			const key = itineraryKey(item);
			if (seen[key]) continue;
			seen[key] = true;
			deduped.push(item);
		}
		return deduped;
	});

	const targetReturnDate = $derived.by(() => {
		if (flightData?.returnDateUsed) return flightData.returnDateUsed;
		if (leaveEarlyLocal && /^\d{4}-\d{2}-\d{2}/.test(leaveEarlyLocal)) {
			return leaveEarlyLocal.slice(0, 10);
		}
		if (competition) return shiftYmd(competition.end_date, 1);
		return '';
	});

	const returnCutoffLocal = $derived(leaveEarlyLocal || effectiveWindow.endLocal);
	const earliestCatchableReturn = $derived(
		returnCutoffLocal ? addMinutesToLocal(returnCutoffLocal, departureBufferMinutes) : null
	);

	interface ScheduleEntry {
		eventId: string;
		round: EventScheduleRound;
		startLocal: string;
		endLocal: string;
	}

	const scheduleByDay = $derived.by(() => {
		const schedules = competition?.wcif?.eventSchedules;
		if (!schedules) return [] as { day: string; entries: ScheduleEntry[] }[];

		const tz = competition?.wcif?.venueTimezone;
		const byDay: Record<string, ScheduleEntry[]> = Object.create(null);

		for (const [eventId, win] of Object.entries(schedules)) {
			for (const round of win.rounds) {
				const startLocal = tz ? utcToVenueLocal(round.startTime, tz) : round.startTime;
				const endLocal = tz ? utcToVenueLocal(round.endTime, tz) : round.endTime;
				const day = startLocal.slice(0, 10);
				if (!byDay[day]) {
					byDay[day] = [];
				}
				byDay[day].push({ eventId, round, startLocal, endLocal });
			}
		}

		return Object.entries(byDay)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
			.map(([day, entries]) => ({
				day,
				entries: entries.sort((a, b) =>
					a.startLocal < b.startLocal ? -1 : a.startLocal > b.startLocal ? 1 : 0
				)
			}));
	});

	function isEventActive(eventId: string): boolean {
		return activeEvents.length === 0 || activeEvents.includes(eventId);
	}

	function toggleLeaveEarly() {
		if (!competition || !onLeaveEarlyChange) return;
		if (leaveEarlyLocal !== null) {
			onLeaveEarlyChange(competition.id, null);
		} else {
			const fallback = lastActiveEventWindow.endLocal ?? `${competition.end_date}T17:00:00`;
			onLeaveEarlyChange(competition.id, fallback);
		}
	}

	function setAfterLastEventPreset() {
		if (!competition || !onLeaveEarlyChange) return;
		const preset = lastActiveEventWindow.endLocal ?? `${competition.end_date}T17:00:00`;
		onLeaveEarlyChange(competition.id, preset);
	}

	const leaveEarlyDate = $derived(
		leaveEarlyLocal && /^\d{4}-\d{2}-\d{2}/.test(leaveEarlyLocal)
			? leaveEarlyLocal.slice(0, 10)
			: (competition?.end_date ?? '')
	);
	const leaveEarlyTime = $derived(
		leaveEarlyLocal && /T(\d{2}:\d{2})/.test(leaveEarlyLocal)
			? leaveEarlyLocal.slice(11, 16)
			: '17:00'
	);

	function handleLeaveEarlyDateInput(e: Event) {
		if (!competition || !onLeaveEarlyChange) return;
		const nextDate = (e.currentTarget as HTMLInputElement).value;
		if (!nextDate) return;
		onLeaveEarlyChange(competition.id, `${nextDate}T${leaveEarlyTime}:00`);
	}

	function handleLeaveEarlyTimeInput(e: Event) {
		if (!competition || !onLeaveEarlyChange) return;
		const nextTime = (e.currentTarget as HTMLInputElement).value;
		if (!nextTime || !leaveEarlyDate) return;
		onLeaveEarlyChange(competition.id, `${leaveEarlyDate}T${nextTime}:00`);
	}
</script>

{#if open && competition}
	<!-- svelte-ignore a11y_no_static_element_interactions -->
	<div
		class="fixed inset-0 z-[1000] flex items-end justify-center md:items-stretch md:justify-end"
		onmousedown={handleBackdrop}
		onkeydown={handleKeydown}
	>
		<div class="pointer-events-none absolute inset-0 bg-black/60 backdrop-blur-sm"></div>

		<div
			bind:this={panelEl}
			role="dialog"
			aria-modal="true"
			aria-labelledby="drawer-comp-title"
			tabindex="-1"
			class="drawer-enter relative flex h-[92vh] w-full flex-col overflow-hidden rounded-t-2xl border border-airline-slate/40 bg-airline-navy text-slate-100 shadow-2xl shadow-black/50 focus:outline-none md:h-full md:max-w-xl md:rounded-t-none md:rounded-l-2xl md:border-y-0 md:border-r-0"
		>
			<!-- Header -->
			<div class="border-b border-airline-slate/30 bg-airline-midnight px-5 py-4">
				<div class="flex items-start justify-between gap-3">
					<div class="min-w-0 flex-1">
						<div class="mb-1 flex flex-wrap items-center gap-2">
							<span
								class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 font-mono text-[9px] font-semibold tracking-wider {statusConfig.text} {statusConfig.color}"
							>
								<span class="inline-block h-1.5 w-1.5 rounded-full bg-white/90"></span>
								{statusConfig.label}
							</span>
							<span class="font-mono text-[10px] tracking-wider text-slate-400">
								{competition.date_range}
							</span>
							{#if formattedEntryFee}
								<span
									class="rounded-full border border-airline-amber/40 bg-airline-amber/10 px-2 py-0.5 font-mono text-[9px] font-semibold text-airline-amber"
								>
									ENTRY {formattedEntryFee}
								</span>
							{/if}
						</div>
						<h2 id="drawer-comp-title" class="truncate text-lg font-bold text-white">
							{competition.name}
						</h2>
						<p class="mt-0.5 truncate text-xs text-slate-300">
							{countryFlag(competition.country_iso2)}
							{competition.city} · {stripLinks(competition.venue)}
						</p>
						<div class="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-[10px]">
							<span class="text-slate-400">
								{#if competition.wcif}
									{competition.wcif.competitorCount}/{competitorLimit ?? '—'} registered
								{:else}
									Limit {competitorLimit ?? '—'}
								{/if}
							</span>
							{#if distanceLabel}
								<span class={isDriveable ? 'text-airline-open' : 'text-slate-400'}>
									{isDriveable ? '🚗' : '✈'}
									{distanceLabel}
								</span>
							{/if}
						</div>
					</div>

					<div class="flex shrink-0 items-center gap-1.5">
						{#if onToggleBookmark}
							<button
								type="button"
								onclick={onToggleBookmark}
								aria-pressed={isBookmarked}
								aria-label={isBookmarked
									? `Remove ${competition.name} from saved trips`
									: `Save ${competition.name} to saved trips`}
								title={isBookmarked ? 'Saved trip' : 'Save trip'}
								class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition-colors {isBookmarked
									? 'border-airline-amber bg-airline-amber/15 text-airline-amber'
									: 'border-airline-slate/40 text-slate-400 hover:border-airline-amber/50 hover:text-airline-amber'}"
							>
								<span aria-hidden="true">{isBookmarked ? '★' : '☆'}</span>
							</button>
						{/if}

						{#if onRefresh}
							{#if refreshStatus === 'wcif' || refreshStatus === 'flights'}
								<span
									class="rounded-lg border border-airline-amber/30 bg-airline-amber/10 px-2 py-1 font-mono text-[9px] text-airline-amber"
								>
									<span class="inline-block animate-spin">↻</span>
									{refreshStatus === 'wcif' ? 'REG' : 'FARES'}
								</span>
							{:else if refreshStatus === 'done'}
								<span
									class="rounded-lg border border-airline-open/30 bg-airline-open/10 px-2 py-1 font-mono text-[9px] text-airline-open"
								>
									✓ UPDATED
								</span>
							{:else if refreshStatus === 'partial'}
								<span
									class="rounded-lg border border-airline-amber/30 bg-airline-amber/10 px-2 py-1 font-mono text-[9px] text-airline-amber"
								>
									⚠ PARTIAL
								</span>
							{:else if refreshStatus === 'error'}
								<span
									class="rounded-lg border border-airline-cancelled/30 bg-airline-cancelled/10 px-2 py-1 font-mono text-[9px] text-airline-cancelled"
								>
									✗ FAILED
								</span>
							{:else}
								<button
									type="button"
									onclick={() => onRefresh?.(competition.id)}
									aria-label="Refresh {competition.name}"
									title="Refresh registration and fares"
									class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-airline-slate/40 font-mono text-xs text-slate-400 transition-colors hover:border-airline-amber/50 hover:text-airline-amber"
								>
									↻
								</button>
							{/if}
						{/if}

						{#if competition.url?.startsWith('https://')}
							<a
								href={competition.url}
								target="_blank"
								rel="noopener noreferrer external"
								class="rounded-lg border border-airline-slate/40 px-2.5 py-1.5 font-mono text-[10px] tracking-wider text-airline-sky transition-colors hover:border-airline-sky/60 hover:text-airline-sky-light"
							>
								WCA ↗
							</a>
						{/if}

						<button
							type="button"
							onclick={onClose}
							aria-label="Close competition details"
							class="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-slate-400 transition-colors hover:bg-airline-slate/30 hover:text-white"
						>
							<span aria-hidden="true">✕</span>
						</button>
					</div>
				</div>

				<!-- Tabs -->
				<div role="tablist" aria-label="Competition detail sections" class="mt-4 flex gap-2">
					<button
						type="button"
						role="tab"
						id="drawer-tab-flights"
						aria-selected={activeTab === 'flights'}
						aria-controls="drawer-panel-flights"
						onclick={() => (activeTab = 'flights')}
						class="cursor-pointer rounded-lg px-3 py-1.5 font-mono text-[10px] font-semibold tracking-wider uppercase transition-colors {activeTab ===
						'flights'
							? 'bg-airline-amber text-airline-midnight'
							: 'bg-airline-navy text-slate-300 hover:text-white'}"
					>
						FLIGHTS
					</button>
					<button
						type="button"
						role="tab"
						id="drawer-tab-schedule"
						aria-selected={activeTab === 'schedule'}
						aria-controls="drawer-panel-schedule"
						onclick={() => (activeTab = 'schedule')}
						class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 font-mono text-[10px] font-semibold tracking-wider uppercase transition-colors {activeTab ===
						'schedule'
							? 'bg-airline-amber text-airline-midnight'
							: 'bg-airline-navy text-slate-300 hover:text-white'}"
					>
						SCHEDULE & MY EVENTS
						{#if dirtySchedule}
							<span
								class="inline-block h-1.5 w-1.5 rounded-full {activeTab === 'schedule'
									? 'bg-airline-midnight'
									: 'bg-airline-amber'}"
								title="Schedule changed — re-search flights"
							></span>
						{/if}
					</button>
				</div>
			</div>

			<!-- Scrollable Body -->
			<div class="flex-1 overflow-y-auto px-5 py-4">
				{#if activeTab === 'flights'}
					<div
						id="drawer-panel-flights"
						role="tabpanel"
						aria-labelledby="drawer-tab-flights"
						class="space-y-5"
					>
						<!-- Arrival timeline banner -->
						{#if isDriveable}
							<div
								class="rounded-xl border border-airline-open/30 bg-airline-open/10 px-4 py-3 text-xs text-slate-200"
							>
								<p class="font-mono text-[10px] font-semibold tracking-wider text-airline-open">
									🚗 WITHIN DRIVEABLE RANGE ({distanceLabel})
								</p>
								<p class="mt-1 text-slate-300">
									No flight required — drive time is estimated from your home base.
								</p>
							</div>
						{:else}
							<div
								class="rounded-xl border px-4 py-3 {isLateOrConflicted
									? 'border-airline-amber-dark/60 bg-airline-amber-dark/15'
									: effectivePrimary
										? 'border-airline-open/30 bg-airline-open/10'
										: 'border-airline-slate/40 bg-airline-midnight/60'}"
							>
								<div class="flex flex-wrap items-center justify-between gap-2">
									<p
										class="font-mono text-[10px] font-semibold tracking-wider uppercase {isLateOrConflicted
											? 'text-airline-amber-light'
											: effectivePrimary
												? 'text-airline-open'
												: 'text-slate-400'}"
									>
										{#if isLateOrConflicted}
											⚠ ARRIVAL CONFLICT
										{:else if effectivePrimary}
											✓ ARRIVES IN TIME
										{:else}
											ARRIVAL TIMELINE
										{/if}
									</p>
									<span class="font-mono text-[10px] text-slate-400">
										+{arrivalBufferMinutes}m buffer
									</span>
								</div>

								{#if effectivePrimary}
									<div class="mt-2 grid grid-cols-1 gap-2 text-xs sm:grid-cols-3">
										<div>
											<p class="font-mono text-[9px] text-slate-400 uppercase">FLIGHT LANDS</p>
											<p class="font-mono font-semibold text-white">
												{formatLocalDateTime(outboundArrivalLocal)}
											</p>
										</div>
										<div>
											<p class="font-mono text-[9px] text-slate-400 uppercase">
												READY (+{arrivalBufferMinutes}M)
											</p>
											<p class="font-mono font-semibold text-white">
												{formatLocalDateTime(readyAtVenueLocal)}
											</p>
										</div>
										<div>
											<p class="font-mono text-[9px] text-slate-400 uppercase">
												FIRST ACTIVE EVENT
											</p>
											<p class="font-mono font-semibold text-white">
												{effectiveWindow.startLocal
													? formatLocalDateTime(effectiveWindow.startLocal)
													: competition.start_date}
											</p>
										</div>
									</div>

									{#if isLateOrConflicted}
										<p class="mt-2 text-xs text-airline-amber-light">
											{#if missedEventNames.length > 0}
												Misses: <span class="font-semibold">{missedEventNames.join(', ')}</span>
											{:else}
												Outbound flight arrives too late for the first active event with a
												{arrivalBufferMinutes}m buffer.
											{/if}
										</p>
									{/if}
								{:else}
									<p class="mt-1 text-xs text-slate-400">
										No outbound flight itinerary loaded yet.
										{#if effectiveWindow.startLocal}
											First active event starts {formatLocalDateTime(effectiveWindow.startLocal)}.
										{/if}
									</p>
								{/if}
							</div>
						{/if}

						{#if dirtySchedule && onRegenerateFlights}
							<div
								class="flex items-center justify-between gap-3 rounded-xl border border-airline-amber/50 bg-airline-amber/10 px-4 py-2.5"
							>
								<p class="text-xs text-airline-amber-light">
									Your event picks or Leave Early cutoff changed.
								</p>
								<button
									type="button"
									onclick={() => onRegenerateFlights?.(competition.id)}
									class="shrink-0 cursor-pointer rounded-lg bg-airline-amber px-3 py-1.5 font-mono text-[10px] font-bold tracking-wider text-airline-midnight uppercase transition-colors hover:bg-airline-amber-light"
								>
									↻ RE-SEARCH FLIGHTS
								</button>
							</div>
						{/if}

						<!-- Outbound Itineraries -->
						<div>
							<div class="mb-2 flex items-center justify-between">
								<h3 class="font-mono text-[10px] tracking-widest text-airline-amber uppercase">
									OUTBOUND ITINERARIES
								</h3>
								{#if outboundItineraries.length > 0}
									<span class="font-mono text-[10px] text-slate-400">
										{outboundItineraries.length} option{outboundItineraries.length === 1 ? '' : 's'}
									</span>
								{/if}
							</div>

							{#if outboundItineraries.length > 0}
								<div class="space-y-2.5">
									{#each outboundItineraries as item (itineraryKey(item))}
										{@const isPrimary =
											effectivePrimary !== null &&
											itineraryKey(item) === itineraryKey(effectivePrimary)}
										{@const isAltDest =
											effectiveCheaperAlt !== null &&
											itineraryKey(item) === itineraryKey(effectiveCheaperAlt)}
										{@const isAltOrigin =
											effectiveCheaperFromAlt !== null &&
											itineraryKey(item) === itineraryKey(effectiveCheaperFromAlt)}
										{@const linkUrl = item.fallbackUrl ?? flightData?.fallbackUrl}
										<div
											class="rounded-xl border px-3.5 py-3 {isPrimary
												? 'border-airline-amber/50 bg-airline-midnight'
												: 'border-airline-slate/40 bg-airline-midnight/60'}"
										>
											<div class="flex items-start justify-between gap-3">
												<div class="min-w-0 flex-1">
													<div class="flex flex-wrap items-center gap-1.5">
														<span class="font-mono text-sm font-bold text-white">
															{item.flight.origin} → {item.flight.destination}
														</span>
														<span
															class="rounded bg-airline-sky/15 px-1.5 py-0.5 font-mono text-[9px] text-airline-sky"
														>
															{item.daysBefore}d before
														</span>
														{#if isPrimary}
															<span
																class="rounded bg-airline-amber/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-airline-amber"
															>
																SELECTED
															</span>
														{:else if isAltDest}
															<span
																class="rounded bg-airline-open/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-airline-open"
															>
																CHEAPER DEST
															</span>
														{:else if isAltOrigin}
															<span
																class="rounded bg-airline-sky/20 px-1.5 py-0.5 font-mono text-[9px] font-semibold text-airline-sky"
															>
																ALT ORIGIN
															</span>
														{/if}
													</div>
													<p class="mt-1 text-xs text-slate-300">
														{item.flight.airline} ·
														{item.flight.stops === 0
															? 'Nonstop'
															: `${item.flight.stops} stop${item.flight.stops > 1 ? 's' : ''}`}
														· {formatDuration(item.flight.duration)}
													</p>
													<p class="mt-0.5 font-mono text-[11px] text-slate-400">
														{formatLocalDateTime(item.flight.departureTime)} →
														{formatLocalDateTime(item.flight.arrivalTime)}
													</p>
												</div>
												<div class="shrink-0 text-right">
													<p class="font-mono text-base font-bold text-airline-amber">
														{formatMoney(
															item.flight.price,
															item.flight.currency || flightData?.currency || currency
														)}
													</p>
													{#if linkUrl}
														<a
															href={linkUrl}
															target="_blank"
															rel="noopener noreferrer external"
															class="mt-1 inline-block font-mono text-[9px] text-airline-sky underline-offset-2 hover:underline"
														>
															GOOGLE FLIGHTS ↗
														</a>
													{/if}
												</div>
											</div>
										</div>
									{/each}
								</div>
							{:else}
								<div
									class="rounded-xl border border-airline-slate/30 bg-airline-midnight/50 px-4 py-4 text-center text-xs text-slate-400"
								>
									<p>No outbound fares available for this competition.</p>
									{#if flightData?.fallbackUrl}
										<a
											href={flightData.fallbackUrl}
											target="_blank"
											rel="noopener noreferrer external"
											class="mt-2 inline-block font-mono text-[10px] tracking-wider text-airline-sky hover:underline"
										>
											CHECK GOOGLE FLIGHTS →
										</a>
									{/if}
								</div>
							{/if}
						</div>

						<!-- Return Flights -->
						<div class="border-t border-airline-slate/30 pt-4">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<div>
									<h3 class="font-mono text-[10px] tracking-widest text-airline-amber uppercase">
										RETURN FLIGHTS
									</h3>
									<p class="mt-0.5 font-mono text-xs text-slate-300">
										Target date: <span class="font-semibold text-white">{targetReturnDate}</span>
									</p>
								</div>
								<button
									type="button"
									disabled={returnFlightsLoading || !onFetchReturnFlights || !targetReturnDate}
									onclick={() => onFetchReturnFlights?.(competition.id, targetReturnDate)}
									class="cursor-pointer rounded-lg border border-airline-sky/50 bg-airline-sky/10 px-3 py-1.5 font-mono text-[10px] font-semibold tracking-wider text-airline-sky uppercase transition-colors hover:bg-airline-sky/20 disabled:cursor-not-allowed disabled:opacity-50"
								>
									{#if returnFlightsLoading}
										<span class="inline-block animate-spin">↻</span> CHECKING RETURN FARES...
									{:else}
										CHECK RETURN FLIGHT TIMES
									{/if}
								</button>
							</div>

							{#if leaveEarlyLocal}
								<div
									class="mt-2.5 rounded-lg border border-airline-amber/40 bg-airline-amber/10 px-3 py-2 text-xs text-airline-amber-light"
								>
									Leave Early cutoff: <span class="font-mono font-semibold"
										>{formatLocalDateTime(leaveEarlyLocal)}</span
									>
									{#if earliestCatchableReturn}
										· Catchable flights from <span class="font-mono font-semibold"
											>{formatLocalDateTime(earliestCatchableReturn)}</span
										>
										(+{departureBufferMinutes}m buffer)
									{/if}
								</div>
							{:else if earliestCatchableReturn}
								<p class="mt-2 font-mono text-[10px] text-slate-400">
									Venue finish {formatLocalDateTime(returnCutoffLocal)} + {departureBufferMinutes}m
									buffer → catchable from {formatLocalDateTime(earliestCatchableReturn)}
								</p>
							{/if}

							{#if flightData?.returnItineraries}
								{#if flightData.returnItineraries.length === 0}
									<p class="mt-3 text-xs text-slate-400">
										No return flights found for {targetReturnDate}.
									</p>
								{:else}
									<div class="mt-3 space-y-2">
										{#each flightData.returnItineraries as ret, idx (`${ret.origin}-${ret.destination}-${ret.departureTime}-${ret.price}-${idx}`)}
											{@const hasDep = Boolean(ret.departureTime)}
											{@const catchable =
												hasDep &&
												(!earliestCatchableReturn || ret.departureTime >= earliestCatchableReturn)}
											<div
												class="flex items-center justify-between gap-3 rounded-xl border px-3.5 py-2.5 {catchable
													? 'border-airline-open/30 bg-airline-midnight'
													: hasDep
														? 'border-airline-slate/30 bg-airline-midnight/40 opacity-60'
														: 'border-airline-slate/30 bg-airline-midnight/60'}"
											>
												<div class="min-w-0 flex-1">
													<div class="flex flex-wrap items-center gap-2">
														<span class="font-mono text-xs font-bold text-white">
															{ret.origin} → {ret.destination}
														</span>
														{#if catchable}
															<span
																class="rounded bg-airline-open-deep px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white"
															>
																CATCHABLE
															</span>
														{:else if hasDep}
															<span
																class="rounded bg-airline-amber-dark px-1.5 py-0.5 font-mono text-[9px] font-semibold text-white"
															>
																TOO EARLY
															</span>
														{:else}
															<span
																class="rounded bg-airline-slate px-1.5 py-0.5 font-mono text-[9px] text-slate-200"
															>
																TIME N/A
															</span>
														{/if}
													</div>
													<p class="mt-0.5 text-xs text-slate-300">
														{ret.airline} ·
														{ret.stops === 0
															? 'Nonstop'
															: `${ret.stops} stop${ret.stops > 1 ? 's' : ''}`}
														· {formatDuration(ret.duration)}
													</p>
													<p class="mt-0.5 font-mono text-[10px] text-slate-400">
														{formatLocalDateTime(ret.departureTime)} →
														{formatLocalDateTime(ret.arrivalTime)}
													</p>
												</div>
												<p class="shrink-0 font-mono text-sm font-bold text-airline-amber">
													{formatMoney(ret.price, ret.currency || currency)}
												</p>
											</div>
										{/each}
									</div>
								{/if}
							{/if}
						</div>
					</div>
				{:else}
					<div
						id="drawer-panel-schedule"
						role="tabpanel"
						aria-labelledby="drawer-tab-schedule"
						class="space-y-5"
					>
						<!-- Timezone + Interactive Event Toggles -->
						<div>
							<div class="mb-2 flex flex-wrap items-center justify-between gap-2">
								<h3 class="font-mono text-[10px] tracking-widest text-airline-amber uppercase">
									MY EVENTS FOR THIS COMP
								</h3>
								<span
									class="rounded-full border border-airline-slate/50 bg-airline-midnight px-2.5 py-0.5 font-mono text-[10px] text-slate-300"
								>
									TZ: {competition.wcif?.venueTimezone ?? 'Unknown'}
								</span>
							</div>
							<p class="mb-2.5 text-xs text-slate-400">
								Toggle events on or off to narrow your arrival window and check what you might miss.
							</p>
							<div class="flex flex-wrap gap-1.5">
								{#each competition.event_ids as eventId (eventId)}
									{@const active = isEventActive(eventId)}
									{@const label = EVENT_NAMES[eventId] ?? eventId}
									<button
										type="button"
										disabled={!onToggleEvent}
										aria-pressed={active}
										onclick={() => onToggleEvent?.(competition.id, eventId)}
										class="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 font-mono text-xs transition-all disabled:cursor-default {active
											? 'border-airline-amber/60 bg-airline-amber/15 text-white hover:bg-airline-amber/25'
											: 'border-airline-slate/30 bg-airline-midnight/40 text-slate-500 line-through opacity-60 hover:opacity-85'}"
									>
										<EventIcon {eventId} class="text-sm" />
										<span>{label}</span>
									</button>
								{/each}
							</div>
						</div>

						<!-- Leave Early Controls -->
						<div class="rounded-xl border border-airline-slate/40 bg-airline-midnight/70 p-4">
							<div class="flex flex-wrap items-center justify-between gap-2">
								<div>
									<h3 class="font-mono text-[10px] tracking-widest text-airline-amber uppercase">
										LEAVE EARLY
									</h3>
									<p class="mt-0.5 text-xs text-slate-400">
										Cap your departure cutoff to check same-day or early return flights.
									</p>
								</div>
								<label class="inline-flex cursor-pointer items-center gap-2">
									<input
										type="checkbox"
										checked={leaveEarlyLocal !== null}
										disabled={!onLeaveEarlyChange}
										onchange={toggleLeaveEarly}
										class="peer sr-only"
									/>
									<span
										class="relative h-5 w-9 rounded-full bg-airline-slate transition-colors peer-checked:bg-airline-amber"
									>
										<span
											class="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform {leaveEarlyLocal !==
											null
												? 'translate-x-4'
												: ''}"
										></span>
									</span>
									<span class="font-mono text-[10px] text-slate-300 uppercase">
										{leaveEarlyLocal !== null ? 'ON' : 'OFF'}
									</span>
								</label>
							</div>

							<div class="mt-3 flex flex-wrap items-center gap-2">
								<button
									type="button"
									disabled={!onLeaveEarlyChange}
									onclick={setAfterLastEventPreset}
									class="cursor-pointer rounded-lg border border-airline-sky/40 bg-airline-sky/10 px-2.5 py-1 font-mono text-[10px] text-airline-sky transition-colors hover:bg-airline-sky/20 disabled:cursor-not-allowed disabled:opacity-50"
								>
									After my last event
									{#if lastActiveEventWindow.endLocal}
										({formatLocalDateTime(lastActiveEventWindow.endLocal)})
									{/if}
								</button>
								{#if leaveEarlyLocal !== null && onLeaveEarlyChange}
									<button
										type="button"
										onclick={() => onLeaveEarlyChange?.(competition.id, null)}
										class="cursor-pointer rounded-lg border border-airline-slate/40 px-2.5 py-1 font-mono text-[10px] text-slate-400 transition-colors hover:text-white"
									>
										Clear cutoff
									</button>
								{/if}
							</div>

							<div class="mt-3 grid grid-cols-2 gap-2">
								<label class="block">
									<span class="mb-1 block font-mono text-[9px] text-slate-400 uppercase"
										>DEPARTURE CUTOFF DATE</span
									>
									<input
										type="date"
										value={leaveEarlyDate}
										min={competition.start_date}
										max={competition.end_date}
										disabled={!onLeaveEarlyChange}
										oninput={handleLeaveEarlyDateInput}
										class="w-full rounded-lg border border-airline-slate/50 bg-airline-navy px-2.5 py-1.5 font-mono text-xs text-white focus:border-airline-amber focus:outline-none"
									/>
								</label>
								<label class="block">
									<span class="mb-1 block font-mono text-[9px] text-slate-400 uppercase"
										>CUTOFF TIME (VENUE LOCAL)</span
									>
									<input
										type="time"
										value={leaveEarlyTime}
										disabled={!onLeaveEarlyChange}
										oninput={handleLeaveEarlyTimeInput}
										class="w-full rounded-lg border border-airline-slate/50 bg-airline-navy px-2.5 py-1.5 font-mono text-xs text-white focus:border-airline-amber focus:outline-none"
									/>
								</label>
							</div>
						</div>

						<!-- Re-search Flights CTA -->
						{#if onRegenerateFlights}
							<button
								type="button"
								onclick={() => onRegenerateFlights?.(competition.id)}
								class="w-full cursor-pointer rounded-xl px-4 py-3 font-mono text-xs font-bold tracking-wider uppercase transition-all {dirtySchedule
									? 'bg-airline-amber text-airline-midnight shadow-lg shadow-airline-amber/20 hover:bg-airline-amber-light'
									: 'border border-airline-amber/50 bg-airline-amber/10 text-airline-amber hover:bg-airline-amber/20'}"
							>
								↻ RE-SEARCH FLIGHTS
								{#if dirtySchedule}
									<span class="ml-1 font-normal">(SCHEDULE CHANGED)</span>
								{/if}
							</button>
						{/if}

						<!-- Day-by-day Round Schedule -->
						<div>
							<h3 class="mb-2.5 font-mono text-[10px] tracking-widest text-airline-amber uppercase">
								ROUND SCHEDULE (VENUE LOCAL TIME)
							</h3>

							{#if scheduleByDay.length > 0}
								<div class="space-y-3">
									{#each scheduleByDay as group (group.day)}
										<div
											class="overflow-hidden rounded-xl border border-airline-slate/40 bg-airline-midnight/60"
										>
											<div
												class="border-b border-airline-slate/30 bg-airline-midnight px-3.5 py-2 font-mono text-[10px] font-semibold tracking-wider text-slate-300 uppercase"
											>
												{formatDayHeader(group.day)}
											</div>
											<div class="divide-y divide-airline-slate/20">
												{#each group.entries as entry (`${entry.round.activityCode}-${entry.startLocal}`)}
													{@const active = isEventActive(entry.eventId)}
													{@const missed = missedEvents.includes(entry.eventId)}
													<div
														class="flex items-center justify-between gap-3 px-3.5 py-2 text-xs {active
															? ''
															: 'opacity-45'}"
													>
														<div class="flex min-w-0 items-center gap-2.5">
															<span class="shrink-0 font-mono text-[11px] text-slate-400">
																{formatLocalTime(entry.startLocal)}–{formatLocalTime(
																	entry.endLocal
																)}
															</span>
															<EventIcon eventId={entry.eventId} class="shrink-0 text-sm" />
															<span class="truncate text-slate-200 {active ? '' : 'line-through'}">
																{entry.round.name}
															</span>
														</div>
														{#if missed}
															<span
																class="shrink-0 rounded-full bg-airline-amber-dark px-2 py-0.5 font-mono text-[9px] font-semibold text-white"
															>
																⚠ MISSED
															</span>
														{:else if !active}
															<span class="shrink-0 font-mono text-[9px] text-slate-500">
																SKIPPED
															</span>
														{/if}
													</div>
												{/each}
											</div>
										</div>
									{/each}
								</div>
							{:else}
								<p
									class="rounded-xl border border-airline-slate/30 bg-airline-midnight/50 px-4 py-4 text-center text-xs text-slate-400"
								>
									Detailed round schedule is not yet available from WCIF for this competition.
								</p>
							{/if}
						</div>
					</div>
				{/if}
			</div>
		</div>
	</div>
{/if}

<style>
	@keyframes drawer-in {
		from {
			opacity: 0;
			transform: translateX(16px);
		}
		to {
			opacity: 1;
			transform: translateX(0);
		}
	}
	.drawer-enter {
		animation: drawer-in 0.18s ease-out;
	}
</style>
