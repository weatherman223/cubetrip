<script lang="ts">
	import type { EnrichedCompetition, RegistrationAnswer } from '$lib/server/wca/types';
	import type { FlightResult } from '$lib/server/flights/types';
	import type { CompFlightData, FailedAirportProbe } from '$lib/types';
	import { retryUnknownComps } from '$lib/utils/wcif-retry';
	import { connection, untilAnswered } from '$lib/utils/connection.svelte';
	import {
		searchFlightsForComp,
		retryFailedAirportsForComp,
		getFailedLookups,
		searchFailedAgain,
		resolveOutboundSegments,
		selectFilteredFlight,
		fetchReturnFlights,
		shiftDate,
		type RouteEvent
	} from '$lib/utils/flight-search';
	import { rememberedFlightSelection } from '$lib/utils/flight-selection-memo';
	import { searchFlightsTwice } from '$lib/utils/recheck-flights';
	import { findNearestAirports } from '$lib/utils/airport-lookup';
	import { compareCosts, countChangedCosts } from '$lib/utils/cost-order';
	import { formatMoney } from '$lib/utils/currency';
	import { enrichWCIF, getRegistrationStatus } from '$lib/utils/enrich-wcif';
	import DateRangePicker from '$lib/components/DateRangePicker.svelte';
	import CompetitionList from '$lib/components/CompetitionList.svelte';
	import CompetitionDrawer from '$lib/components/CompetitionDrawer.svelte';
	import SavedTripsModal from '$lib/components/SavedTripsModal.svelte';
	import MapView from '$lib/components/MapView.svelte';
	import EventFilter from '$lib/components/EventFilter.svelte';
	import SortControl from '$lib/components/SortControl.svelte';
	import PreferencesModal from '$lib/components/PreferencesModal.svelte';
	import TutorialModal from '$lib/components/TutorialModal.svelte';
	import SearchHero from '$lib/components/SearchHero.svelte';
	import LoadingScreen from '$lib/components/LoadingScreen.svelte';
	import LoadingProgress from '$lib/components/LoadingProgress.svelte';
	import FlightSearchFeed from '$lib/components/FlightSearchFeed.svelte';
	import FlightFilters from '$lib/components/FlightFilters.svelte';
	import DistanceLimitSlider from '$lib/components/DistanceLimitSlider.svelte';
	import CountryFilter from '$lib/components/CountryFilter.svelte';
	import {
		preferences,
		MAX_DISTANCE_KM,
		type EventMatchMode,
		type UserPreferences
	} from '$lib/stores/preferences.svelte';
	import { bookmarks, type BookmarkedComp } from '$lib/stores/bookmarks.svelte';
	import {
		afterChoosingAgain,
		noteChoosingAgain,
		shouldChooseAgain
	} from '$lib/utils/flight-choice';
	import { haversine, haversineMiles } from '$lib/utils/distance';
	import { onScreen } from '$lib/utils/on-screen';
	import { rankByAttention } from '$lib/utils/screen-order';
	import { applyLocationFilters } from '$lib/utils/competition-filters';
	import { trackFlightRuns } from '$lib/utils/flight-runs';
	import { untrack } from 'svelte';
	import { SvelteSet, SvelteMap } from 'svelte/reactivity';

	import { toYMD } from '$lib/utils/dates';

	const today = new Date();
	const twoWeeks = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 14);

	// Read initial state from URL params
	function readUrlState() {
		if (typeof window === 'undefined') return {};
		const p = new URLSearchParams(window.location.search);
		const rawEventMatch = p.get('eventMatch');
		const rawMaxPrice = p.get('maxPrice');
		const parsedMaxPrice = rawMaxPrice !== null ? Number(rawMaxPrice) : null;
		const rawMaxStops = p.get('maxStops');
		return {
			sort: p.get('sort') as 'cost' | 'distance' | 'date' | 'name' | null,
			view: p.get('view') as 'list' | 'map' | null,
			events: p.get('events'),
			eventMatch: (rawEventMatch === 'all' || rawEventMatch === 'any'
				? rawEventMatch
				: null) as EventMatchMode | null,
			closed: p.get('closed'),
			partial: p.get('partial'),
			maxPrice:
				parsedMaxPrice !== null && Number.isFinite(parsedMaxPrice) && parsedMaxPrice > 0
					? Math.round(parsedMaxPrice)
					: null,
			maxStops: (rawMaxStops === '0' ? 0 : rawMaxStops === '1' ? 1 : null) as 0 | 1 | null,
			sameDayArrive: p.get('sameDayArrive'),
			sameDay: p.get('sameDay'),
			hideWaitlist: p.get('hideWaitlist')
		};
	}
	const urlState = readUrlState();

	// Apply URL-encoded flight/event filter overrides into preferences on load (shared links)
	if (typeof window !== 'undefined') {
		const urlPrefOverrides: Partial<UserPreferences> = {};
		if (urlState.eventMatch) urlPrefOverrides.eventMatchMode = urlState.eventMatch;
		if (urlState.maxPrice !== null) urlPrefOverrides.maxPrice = urlState.maxPrice;
		if (urlState.maxStops !== null) urlPrefOverrides.maxStops = urlState.maxStops;
		if (urlState.sameDayArrive === '1') urlPrefOverrides.allowSameDayArrival = true;
		if (urlState.sameDay === '1') urlPrefOverrides.allowSameDayReturn = true;
		if (urlState.hideWaitlist === '1') urlPrefOverrides.hideWaitlist = true;
		if (urlState.hideWaitlist === '0') urlPrefOverrides.hideWaitlist = false;
		if (Object.keys(urlPrefOverrides).length > 0) {
			preferences.update(urlPrefOverrides);
		}
	}

	let competitions: EnrichedCompetition[] = $state([]);
	let startDate = $state(toYMD(today));
	let endDate = $state(toYMD(twoWeeks));
	let hasSearched = $state(false);
	let hideClosed = $state(urlState.closed !== '1');
	let allowPartial = $state(
		urlState.partial !== null ? urlState.partial === '1' : preferences.current.allowPartialDefault
	);
	let showPreferences = $state(false);
	let showTutorial = $state(false);
	let showSavedTrips = $state(false);
	let drawerCompId = $state<string | null>(null);
	let returnFlightsLoadingCompId = $state<string | null>(null);
	let retryingAllFailed = $state(false);
	let retryAllProgress = $state<{ done: number; total: number } | null>(null);
	let retryAllAbortController: AbortController | null = null;
	let showLocationPopover = $state(false);
	let locationPopoverEl = $state<HTMLDivElement | undefined>(undefined);
	let viewMode = $state<'list' | 'map'>(urlState.view === 'map' ? 'map' : 'list');
	let sortBy = $state<'cost' | 'distance' | 'date' | 'name'>(urlState.sort ?? 'date');
	let eventMatchMode = $derived<EventMatchMode>(preferences.current.eventMatchMode);
	let selectedEvents = urlState.events
		? new SvelteSet(urlState.events.split(',').filter(Boolean))
		: new SvelteSet(preferences.current.defaultEvents);
	let customActiveEventsByComp = new SvelteMap<string, string[]>();
	let leaveEarlyByComp = new SvelteMap<string, string | null>();
	let dirtyComps = new SvelteSet<string>();
	// Tracks last searched per-comp schedule config so toggling back clears dirtyComps.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity -- non-reactive baseline snapshot
	const lastSearchedSchedule = new Map<
		string,
		{ activeEventsKey: string; leaveEarlyLocal: string | null }
	>();
	let flights = new SvelteMap<string, CompFlightData>();
	// Shown on a card until its full search ends, and used to sort by cost. Kept out of
	// `flights` so that nothing else (filters, the map, the drawer, saved trips) takes one
	// for a result.
	let firstPrices = new SvelteMap<string, FlightResult>();
	let statusesPending = false;
	let flightDayProgress = new SvelteMap<string, { daysCompleted: number; totalDays: number }>();
	let flightsLoading = $state(false);
	// Rolling buffer of route-level search events for the live FlightSearchFeed.
	// Capped at FEED_BUFFER so we don't grow unbounded across a weekend's worth
	// of probes. Newest pushed at the end; the feed displays the tail.
	const FEED_BUFFER = 60;
	const CONNECTION_LOST_MESSAGE = 'Paused: connection lost. Continues by itself once it’s back…';
	let routeEvents = $state<Array<{ id: number; event: RouteEvent }>>([]);
	let routeEventCounter = 0;
	// Costs that COST sorts by while a search runs, so that cards don't move under the visitor.
	// Updated only when they ask for it. Null when no search runs.
	let frozenCostOrder = $state<Map<string, number> | null>(null);
	let dataFetchedAt: string | null = $state(null);
	let refreshStatuses = new SvelteMap<string, 'wcif' | 'flights' | 'done' | 'partial' | 'error'>();

	// Sync state to URL params
	$effect(() => {
		if (typeof window === 'undefined' || !hasSearched) return;
		const prefs = preferences.current;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- computed inside effect, not reactive state
		const p = new URLSearchParams();
		if (startDate) p.set('start', startDate);
		if (endDate) p.set('end', endDate);
		if (sortBy !== 'date') p.set('sort', sortBy);
		if (viewMode !== 'list') p.set('view', viewMode);
		if (selectedEvents.size > 0) p.set('events', [...selectedEvents].join(','));
		if (eventMatchMode !== 'any') p.set('eventMatch', eventMatchMode);
		if (!hideClosed) p.set('closed', '1');
		if (allowPartial) p.set('partial', '1');
		if (prefs.maxPrice !== null && prefs.maxPrice > 0) p.set('maxPrice', String(prefs.maxPrice));
		if (prefs.maxStops === 0 || prefs.maxStops === 1) p.set('maxStops', String(prefs.maxStops));
		if (prefs.allowSameDayArrival) p.set('sameDayArrive', '1');
		if (prefs.allowSameDayReturn) p.set('sameDay', '1');
		if (prefs.hideWaitlist) p.set('hideWaitlist', '1');
		const qs = p.toString();
		const newUrl = qs ? `?${qs}` : window.location.pathname;
		history.replaceState(null, '', newUrl);
	});

	function toggleEvent(eventId: string) {
		if (selectedEvents.has(eventId)) {
			selectedEvents.delete(eventId);
		} else {
			selectedEvents.add(eventId);
		}
	}

	function getDefaultActiveEvents(comp: EnrichedCompetition): string[] {
		if (selectedEvents.size > 0) {
			const matched = [...selectedEvents].filter((e) => comp.event_ids.includes(e));
			return matched.length > 0 ? matched : [...comp.event_ids];
		}
		return [...comp.event_ids];
	}

	const activeEventsByComp = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- computed fresh each derivation
		const map = new Map<string, string[]>();
		for (const c of competitions) {
			map.set(c.id, customActiveEventsByComp.get(c.id) ?? getDefaultActiveEvents(c));
		}
		return map;
	});

	const excludedEventsByComp = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- computed fresh each derivation
		const map = new Map<string, string[]>();
		for (const c of competitions) {
			const activeSet = new Set(activeEventsByComp.get(c.id) ?? []);
			map.set(
				c.id,
				c.event_ids.filter((e) => !activeSet.has(e))
			);
		}
		return map;
	});

	function syncDirtyComp(compId: string) {
		const comp = competitions.find((c) => c.id === compId);
		if (!comp) return;
		const defaultActive = getDefaultActiveEvents(comp);
		const baseline = lastSearchedSchedule.get(compId) ?? {
			activeEventsKey: [...defaultActive].sort().join(','),
			leaveEarlyLocal: null
		};
		const currentActiveKey = [...(activeEventsByComp.get(compId) ?? [])].sort().join(',');
		const currentLeaveEarly = leaveEarlyByComp.get(compId) ?? null;
		if (
			baseline.activeEventsKey === currentActiveKey &&
			baseline.leaveEarlyLocal === currentLeaveEarly
		) {
			dirtyComps.delete(compId);
		} else {
			dirtyComps.add(compId);
		}
	}

	function toggleCompEvent(compId: string, eventId: string) {
		const comp = competitions.find((c) => c.id === compId);
		if (!comp) return;
		const defaultEvents = getDefaultActiveEvents(comp);
		const current = customActiveEventsByComp.get(compId) ?? defaultEvents;
		let next: string[];
		if (current.includes(eventId)) {
			if (current.length <= 1) return;
			next = current.filter((e) => e !== eventId);
		} else {
			next = [...current, eventId];
		}
		const nextKey = [...next].sort().join(',');
		const defaultKey = [...defaultEvents].sort().join(',');
		if (nextKey === defaultKey) {
			customActiveEventsByComp.delete(compId);
		} else {
			customActiveEventsByComp.set(compId, next);
		}
		syncDirtyComp(compId);
	}

	function setCompLeaveEarly(compId: string, val: string | null) {
		if (val === null) {
			leaveEarlyByComp.delete(compId);
		} else {
			leaveEarlyByComp.set(compId, val);
		}
		syncDirtyComp(compId);
	}

	// Auto-search if URL has start param (shared link)
	$effect(() => {
		if (typeof window === 'undefined') return;
		const p = new URLSearchParams(window.location.search);
		const urlStart = p.get('start');
		const urlEnd = p.get('end');
		if (urlStart && urlEnd && !hasSearched) {
			startDate = urlStart;
			endDate = urlEnd;
			searchCompetitions(urlStart, urlEnd);
		}
	});

	let loading = $state(false);
	let error: string | null = $state(null);

	// Trigger retry for STATUS UNKNOWN competitions. We key on searchGeneration +
	// the scoped competition IDs so the effect only fires once per search or filter
	// expansion, not on in-place wcif mutations. A generation counter discards
	// stale callbacks when a new search or filter change supersedes the run.
	let retryKey = '';
	let retryGeneration = 0;
	let wcifAbortController: AbortController | null = null;
	// Tracks whether WCIF retries are currently running. Used to hide the WCIF
	// progress bar once retries exhaust (some comps legitimately have no WCIF,
	// so wcifLoaded < wcifTotal is a permanent state, not an in-flight one).
	let wcifRetriesInFlight = $state(false);
	let wcifRateLimited = $state(false);

	// Cleanup pending WCIF fetches only on component unmount — NOT inside the
	// retry $effect, whose re-run on `competitions = updated` would otherwise abort
	// the in-flight batch.
	$effect(() => () => wcifAbortController?.abort());

	// Compute distance from the CLOSEST home airport (primary + additionals).
	// A comp is "driveable" if any of the user's homes can reach it; the DISTANCE
	// display reflects the nearest one. Single-home users keep today's behavior.
	const distances = $derived.by(() => {
		const prefs = preferences.current;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- computed fresh each derivation, never mutated after
		const map = new Map<string, number>();
		if (prefs.homeLatitude === null || prefs.homeLongitude === null) return map;

		const distFn = prefs.unit === 'km' ? haversine : haversineMiles;
		const origins: Array<{ lat: number; lng: number }> = [
			{ lat: prefs.homeLatitude, lng: prefs.homeLongitude },
			...prefs.additionalHomeAirports.map((a) => ({ lat: a.latitude, lng: a.longitude }))
		];
		for (const c of competitions) {
			let min = Infinity;
			for (const o of origins) {
				const d = distFn(o.lat, o.lng, c.latitude_degrees, c.longitude_degrees);
				if (d < min) min = d;
			}
			map.set(c.id, min);
		}
		return map;
	});

	const DRIVE_COST_PER_MILE = 0.2;
	const KM_PER_MILE = 1.60934;

	type FilteredFlightSelection = ReturnType<typeof selectFilteredFlight>;

	const filteredFlights = $derived.by(() => {
		const prefs = preferences.current;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- computed fresh each derivation
		const map = new Map<string, FilteredFlightSelection>();
		for (const comp of competitions) {
			const flightData = flights.get(comp.id);
			if (!flightData) continue;
			map.set(
				comp.id,
				rememberedFlightSelection(flightData, comp, {
					maxPrice: prefs.maxPrice,
					maxStops: prefs.maxStops,
					activeEvents: activeEventsByComp.get(comp.id),
					arrivalBufferMinutes: prefs.arrivalBufferMinutes,
					primaryHome: prefs.homeAirport
				})
			);
		}
		return map;
	});

	const conflictsByComp = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- computed fresh each derivation
		const map = new Map<string, boolean>();
		for (const [compId, selection] of filteredFlights) {
			map.set(compId, selection.isLate);
		}
		return map;
	});

	const missedEventsByComp = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- computed fresh each derivation
		const map = new Map<string, string[]>();
		for (const [compId, selection] of filteredFlights) {
			map.set(compId, selection.missedEvents);
		}
		return map;
	});

	const flightsForMap = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- computed fresh each derivation
		const map = new Map<string, CompFlightData>();
		for (const [compId, data] of flights) {
			const filtered = filteredFlights.get(compId);
			map.set(
				compId,
				filtered
					? {
							...data,
							primary: filtered.primary,
							cheaperAlt: filtered.cheaperAlt,
							cheaperFromAlt: filtered.cheaperFromAlt
						}
					: data
			);
		}
		return map;
	});

	const bookmarkedIds = $derived(new Set(bookmarks.all.map((b) => b.id)));

	function handleToggleBookmark(comp: EnrichedCompetition) {
		const prefs = preferences.current;
		const filtered = filteredFlights.get(comp.id);
		const raw = flights.get(comp.id);
		const primary = filtered ? filtered.primary : (raw?.primary ?? null);
		bookmarks.toggle(comp, {
			price: primary?.flight.price ?? null,
			currency: primary ? primary.flight.currency || raw?.currency || prefs.currency : null,
			route: primary ? `${primary.flight.origin} → ${primary.flight.destination}` : null
		});
	}

	/** Estimate travel cost for sorting: drive=$0.20/mi, flight=price on the card, unknown=Infinity */
	function getTravelCost(comp: EnrichedCompetition): number {
		const dist = distances.get(comp.id);
		const driveableRad = preferences.current.driveableRadius;
		if (dist !== undefined && dist <= driveableRad) {
			// dist is in the user's chosen unit; convert to miles for cost estimate
			const miles = preferences.current.unit === 'km' ? dist / KM_PER_MILE : dist;
			return miles * DRIVE_COST_PER_MILE;
		}
		const flight = flights.get(comp.id)?.primary
			? filteredFlights.get(comp.id)?.primary?.flight
			: firstPrices.get(comp.id);
		return flight?.price ?? Infinity;
	}

	function getTravelCosts(): Map<string, number> {
		return new Map(locationFilteredCompetitions.map((c) => [c.id, getTravelCost(c)]));
	}

	// Fetch flights for non-driveable competitions
	let searchGeneration = $state(0);
	let flightGeneration = 0;
	let flightAbortController: AbortController | null = null;
	let searchNewlyShown: (() => void) | null = null;

	// Keyed via $derived so non-search changes (e.g. sortBy, unit, allowPartial,
	// flights.set) produce the same string and don't tear down an active search.
	// Starts while WCIF is still loading: a comp waits for its own WCIF before its
	// flights are searched (see detailsPending), and gets a first price meanwhile.
	const flightSearchKey = $derived.by(() => {
		const prefs = preferences.current;
		if (loading || !prefs.homeAirport) return '';
		// Scope flight search to comps the user can actually see — country/distance
		// filters fully exclude comps from the UI, so probing flights for them
		// (e.g. COS → Bogotá when the user picked North America only) wastes the
		// queue and pollutes the live search feed. The event filter is left out: the
		// search reads it as it goes (see flightScope), so changing it restarts nothing.
		const searchPool = locationFilteredCompetitions;
		if (searchPool.length === 0) return '';
		const additionalIatas = prefs.additionalHomeAirports.map((a) => a.iata).join(',');
		return `${searchGeneration}:${searchPool.map((c) => c.id).join(',')}:${prefs.homeAirport}:${additionalIatas}:${prefs.maxDaysBeforeComp}:${prefs.skipClosedFlights}:${prefs.currency}:${prefs.allowSameDayArrival}:${prefs.allowSameDayReturn}:${prefs.arrivalBufferMinutes}:${prefs.departureBufferMinutes}`;
	});

	// Trigger flight fetching when flightSearchKey changes.
	$effect(() => {
		if (!flightSearchKey) return;
		const controller = new AbortController();
		flightAbortController = controller;
		const gen = ++flightGeneration;
		const runs = trackFlightRuns(untrack(() => locationFilteredCompetitions));
		let latestRun = 0;
		untrack(() => firstPrices.clear());

		const search = () => {
			const prefs = preferences.current;
			const homeAirport = prefs.homeAirport;
			if (!homeAirport) return;

			const noteSchedule = (c: EnrichedCompetition) =>
				lastSearchedSchedule.set(c.id, {
					activeEventsKey: [...(activeEventsByComp.get(c.id) ?? [])].sort().join(','),
					leaveEarlyLocal: leaveEarlyByComp.get(c.id) ?? null
				});
			for (const c of runs.unsearched) {
				noteSchedule(c);
				dirtyComps.delete(c.id);
			}

			const run = ++latestRun;
			// eslint-disable-next-line svelte/prefer-svelte-reactivity -- not reactive state
			const found = new Set<string>();
			const finishLoading = () => {
				// While this one checks expired answers again, a newer one can already be running.
				if (gen !== flightGeneration || run !== latestRun) return;
				runs.finish(found, flightScope);
				flightsLoading = false;
				frozenCostOrder = null;
				flightDayProgress.clear();
				routeEvents = [];
			};

			frozenCostOrder = getTravelCosts();
			flightsLoading = true;
			flightDayProgress.clear();
			routeEvents = [];
			const homeAirports = [homeAirport, ...prefs.additionalHomeAirports.map((a) => a.iata)];
			searchFlightsTwice(
				() => {
					finishLoading();
					frozenCostOrder = getTravelCosts();
				},
				runs.unsearched,
				homeAirports,
				distances,
				prefs.driveableRadius,
				(updated) => {
					// Discard stale results if a newer search has started
					if (gen === flightGeneration) {
						for (const [k, v] of updated) {
							found.add(k);
							flights.set(k, v);
						}
					}
				},
				prefs.maxDaysBeforeComp,
				(compId, daysCompleted, totalDays) => {
					if (gen === flightGeneration) {
						flightDayProgress.set(compId, { daysCompleted, totalDays });
					}
				},
				prefs.skipClosedFlights,
				(event) => {
					if (gen !== flightGeneration) return;
					const next = routeEvents.slice(-FEED_BUFFER + 1);
					next.push({ id: ++routeEventCounter, event });
					routeEvents = next;
				},
				controller.signal,
				{
					currency: prefs.currency,
					shouldChooseAgain: (c, earlier) => untrack(() => needsNewFlights(c, earlier)),
					maxStops: prefs.maxStops,
					allowSameDayArrival: prefs.allowSameDayArrival,
					allowSameDayReturn: prefs.allowSameDayReturn,
					arrivalBufferMinutes: prefs.arrivalBufferMinutes,
					departureBufferMinutes: prefs.departureBufferMinutes,
					getCompOptions: (c) => {
						// The event filter can have changed since the search started
						noteSchedule(c);
						return {
							activeEvents: activeEventsByComp.get(c.id),
							leaveEarlyLocal: leaveEarlyByComp.get(c.id) ?? null
						};
					},
					// This search starts just before the effect that loads the details, and the
					// controller stays until expired details have been checked too.
					detailsPending: (c) =>
						retryKey !== wcifKey || (c.wcif ? wcifAbortController !== null : wcifRetriesInFlight),
					statusesPending: () => statusesPending,
					isWanted: (c) => flightScope.has(c.id),
					getRank: () => untrack(() => fareRank),
					onFirstPrice: (compId, fare) => {
						if (gen === flightGeneration) firstPrices.set(compId, fare.flight);
					}
				}
			).then(finishLoading);
		};
		untrack(search);
		searchNewlyShown = () => {
			if (!runs.startNext(flightScope, flights)) return;
			// The new run retries failed lookups itself
			retryAllAbortController?.abort();
			search();
		};

		return () => {
			searchNewlyShown = null;
			controller.abort();
			if (flightAbortController === controller) {
				flightAbortController = null;
			}
			retryAllAbortController?.abort();
			retryAllAbortController = null;
			retryingAllFailed = false;
			retryAllProgress = null;
		};
	});

	// Permanent location filters (max distance + country allowlist) — applied
	// FIRST because they fully exclude comps from the user's view, before any
	// toggleable closed/event filters. Reused by closedCount so the +N badge
	// only counts closed comps that would actually be shown if toggled on.
	const locationFilteredCompetitions = $derived.by(() => {
		const prefs = preferences.current;
		return applyLocationFilters(competitions, distances, {
			maxDistanceKm: prefs.maxDistanceKm,
			allowedCountries: prefs.allowedCountries,
			homeLatitude: prefs.homeLatitude,
			unit: prefs.unit
		});
	});

	// Scope WCIF fetches and progress strictly to competitions matching the user's
	// location (country + max distance) and event filters so regional/event-filtered
	// searches don't spend WCA's 60 req/min budget on hidden global competitions.
	const wcifScopedCompetitions = $derived.by(() => {
		if (selectedEvents.size === 0) return locationFilteredCompetitions;
		if (eventMatchMode === 'all') {
			const required = [...selectedEvents];
			return locationFilteredCompetitions.filter(
				(c) => c.event_ids.length > 0 && required.every((e) => c.event_ids.includes(e))
			);
		}
		return locationFilteredCompetitions.filter((c) =>
			c.event_ids.some((e) => selectedEvents.has(e))
		);
	});

	// Flights are searched for what the event filter shows, plus the competition in the drawer.
	const flightScope = $derived(new Set([...wcifScopedCompetitions.map((c) => c.id), drawerCompId]));

	const wcifKey = $derived(
		`${searchGeneration}:${wcifScopedCompetitions.map((c) => c.id).join(',')}`
	);

	$effect(() => {
		if (!hasSearched || loading || competitions.length === 0) return;
		const scoped = wcifScopedCompetitions;
		if (wcifKey === retryKey) return;
		retryKey = wcifKey;

		wcifAbortController?.abort();
		wcifAbortController = null;
		const targetIds = new Set(
			scoped.filter((c) => c.wcif === null || c.wcif.staleFrom).map((c) => c.id)
		);
		if (targetIds.size === 0) {
			wcifRetriesInFlight = false;
			wcifRateLimited = false;
			return;
		}

		const controller = new AbortController();
		wcifAbortController = controller;
		const gen = ++retryGeneration;
		// Expired details are already on screen, so checking them holds nothing up.
		wcifRetriesInFlight = scoped.some((c) => c.wcif === null);
		wcifRateLimited = false;
		const { signal } = controller;
		const getRank = () => untrack(() => detailsRank);
		const showUpdated = (updated: EnrichedCompetition[]) => {
			if (gen === retryGeneration) competitions = updated;
		};
		retryUnknownComps(competitions, showUpdated, {
			targetIds,
			signal,
			getRank,
			expired: 'accept',
			onRateLimitChange: (limited) => {
				if (gen === retryGeneration) wcifRateLimited = limited;
			}
		})
			.finally(() => {
				if (gen === retryGeneration) {
					wcifRetriesInFlight = false;
					wcifRateLimited = false;
				}
			})
			.then(() =>
				retryUnknownComps(competitions, showUpdated, {
					targetIds,
					signal,
					getRank,
					expired: 'recheck'
				})
			)
			.finally(() => {
				if (wcifAbortController === controller) wcifAbortController = null;
			});
	});

	// Search what the event filter hid during the last search and shows now. Placed after the
	// effect above, which marks their details as loading, so that the search waits for those.
	$effect(() => {
		void flightScope;
		untrack(() => searchNewlyShown?.());
	});

	// The cards on screen
	const filteredCompetitions = $derived.by(() => {
		let result: typeof competitions = sortedCompetitions;

		if (hideClosed) {
			result = result.filter((c) => getRegistrationStatus(c) !== 'closed');
		}

		return result;
	});

	// Filter + sort, with closed competitions still in their place
	const sortedCompetitions = $derived.by(() => {
		const prefs = preferences.current;
		let result: typeof competitions = locationFilteredCompetitions;

		if (prefs.hideWaitlist) {
			result = result.filter((c) => getRegistrationStatus(c) !== 'waitlist');
		}

		if (selectedEvents.size > 0) {
			if (eventMatchMode === 'all') {
				const required = [...selectedEvents];
				result = result.filter(
					(c) => c.event_ids.length > 0 && required.every((e) => c.event_ids.includes(e))
				);
			} else {
				result = result.filter((c) => c.event_ids.some((e) => selectedEvents.has(e)));
			}
		}

		// Filter out non-driveable comps whose scraped flights were all eliminated by price/stops filters
		const hasFlightFilter =
			(prefs.maxPrice !== null && prefs.maxPrice > 0) ||
			prefs.maxStops === 0 ||
			prefs.maxStops === 1;
		if (hasFlightFilter) {
			result = result.filter((c) => {
				const dist = distances.get(c.id);
				const isDriveable = dist !== undefined && dist <= prefs.driveableRadius;
				if (isDriveable) return true;
				const rawFlight = flights.get(c.id);
				if (!rawFlight || rawFlight.primary === null) return true;
				return filteredFlights.get(c.id)?.primary !== null;
			});
		}

		// Filter out flights with schedule conflicts unless partial/custom schedule is allowed
		if (!allowPartial) {
			result = result.filter((c) => {
				const selection = filteredFlights.get(c.id);
				if (!selection?.primary) return true;
				return !selection.isLate;
			});
		}

		// Sort based on selected sort option
		result = [...result].sort((a, b) => {
			switch (sortBy) {
				case 'cost': {
					const costOf = frozenCostOrder
						? (c: EnrichedCompetition) => frozenCostOrder?.get(c.id) ?? Infinity
						: getTravelCost;
					return compareCosts(costOf(a), costOf(b));
				}
				case 'distance': {
					const da = distances.get(a.id) ?? Infinity;
					const db = distances.get(b.id) ?? Infinity;
					return da - db;
				}
				case 'name':
					return a.name.localeCompare(b.name);
				case 'date':
				default:
					return a.start_date.localeCompare(b.start_date);
			}
		});

		return result;
	});

	// Fares load in the order the cards appear. Details do too, but hidden closed competitions
	// keep their place there: only their details can say that they allow on-the-spot entries.
	// Whatever the visitor opened or scrolled to goes ahead of that order. Read untracked, so
	// that re-sorting, filtering or scrolling changes what loads next without restarting a
	// search.
	const fareRank = $derived(rankByAttention(filteredCompetitions, drawerCompId, onScreen));
	const detailsRank = $derived(
		rankByAttention(sortedCompetitions, drawerCompId, onScreen, fareRank)
	);

	const closedCount = $derived(
		locationFilteredCompetitions.filter((c) => getRegistrationStatus(c) === 'closed').length
	);
	const waitlistCount = $derived(
		locationFilteredCompetitions.filter((c) => getRegistrationStatus(c) === 'waitlist').length
	);

	/** Prices that arrived or changed since the cards were last put in order. */
	const newPriceCount = $derived(
		frozenCostOrder ? countChangedCosts(frozenCostOrder, filteredCompetitions, getTravelCost) : null
	);

	function setSort(sort: typeof sortBy) {
		sortBy = sort;
		// Choosing COST, also when it was chosen already, puts the prices so far in order.
		if (sort === 'cost' && frozenCostOrder) frozenCostOrder = getTravelCosts();
	}

	// Filter-aware empty-state copy: when the search DID find competitions but
	// the user's own filters hid every one, say so — the default StatusMessage
	// copy blames the date range, which sends users hunting in the wrong place.
	const emptyMessage = $derived.by(() => {
		if (competitions.length === 0 || filteredCompetitions.length > 0) return null;
		const prefs = preferences.current;
		const causes: string[] = [];
		const hiddenByLocation = competitions.length - locationFilteredCompetitions.length;
		if (hiddenByLocation > 0) {
			const parts: string[] = [];
			if (prefs.maxDistanceKm < MAX_DISTANCE_KM && prefs.homeLatitude !== null)
				parts.push('distance limit');
			if (prefs.allowedCountries.length > 0) parts.push('country filter');
			causes.push(`${hiddenByLocation} beyond your ${parts.join(' and ') || 'travel filters'}`);
		}
		if (hideClosed && closedCount > 0) causes.push(`${closedCount} closed`);
		if (prefs.hideWaitlist && waitlistCount > 0) causes.push(`${waitlistCount} waitlisted`);
		if (selectedEvents.size > 0) causes.push('event filter active');
		const hasFlightFilter =
			(prefs.maxPrice !== null && prefs.maxPrice > 0) ||
			prefs.maxStops === 0 ||
			prefs.maxStops === 1;
		if (hasFlightFilter && flights.size > 0) causes.push('flight filters active');
		if (!allowPartial && flights.size > 0) causes.push('late arrivals hidden');
		const n = competitions.length;
		return `All ${n} competition${n === 1 ? '' : 's'} found for these dates ${n === 1 ? 'is' : 'are'} hidden by your filters${causes.length ? ` (${causes.join(' · ')})` : ''}. Adjust the filters above to see them.`;
	});

	// Summary label for the post-search travel-filters trigger button.
	// "ALL DESTINATIONS" when nothing's filtered; otherwise concatenate active segments.
	const locationFilterSummary = $derived.by(() => {
		const prefs = preferences.current;
		const segments: string[] = [];
		if (prefs.maxDistanceKm < MAX_DISTANCE_KM && prefs.homeLatitude !== null) {
			const display = prefs.unit === 'km' ? prefs.maxDistanceKm : prefs.maxDistanceKm / 1.60934;
			segments.push(`WITHIN ${Math.round(display).toLocaleString()} ${prefs.unit}`);
		}
		if (prefs.allowedCountries.length > 0) {
			segments.push(
				`${prefs.allowedCountries.length} COUNTR${prefs.allowedCountries.length === 1 ? 'Y' : 'IES'}`
			);
		}
		if (prefs.maxPrice !== null && prefs.maxPrice > 0) {
			segments.push(`≤ ${formatMoney(prefs.maxPrice, prefs.currency)}`);
		}
		if (prefs.maxStops === 0) {
			segments.push('NONSTOP');
		} else if (prefs.maxStops === 1) {
			segments.push('≤ 1 STOP');
		}
		if (prefs.allowSameDayArrival) {
			segments.push('SAME-DAY ARRIVE');
		}
		if (prefs.allowSameDayReturn) {
			segments.push('SAME-DAY RETURN');
		}
		return segments.length === 0 ? 'ALL DESTINATIONS' : segments.join(' · ');
	});

	const locationFiltersActive = $derived(
		preferences.current.allowedCountries.length > 0 ||
			(preferences.current.maxDistanceKm < MAX_DISTANCE_KM &&
				preferences.current.homeLatitude !== null) ||
			(preferences.current.maxPrice !== null && preferences.current.maxPrice > 0) ||
			preferences.current.maxStops === 0 ||
			preferences.current.maxStops === 1 ||
			preferences.current.allowSameDayArrival ||
			preferences.current.allowSameDayReturn
	);

	// Close the travel-filters popover on outside click or Escape.
	$effect(() => {
		if (!showLocationPopover) return;
		function onDocClick(e: MouseEvent) {
			if (locationPopoverEl && !locationPopoverEl.contains(e.target as Node)) {
				showLocationPopover = false;
			}
		}
		function onKey(e: KeyboardEvent) {
			if (e.key === 'Escape') showLocationPopover = false;
		}
		document.addEventListener('mousedown', onDocClick);
		document.addEventListener('keydown', onKey);
		return () => {
			document.removeEventListener('mousedown', onDocClick);
			document.removeEventListener('keydown', onKey);
		};
	});

	// Progress counters for the sticky strip. Both streams already push updates via
	// existing callbacks (retryUnknownComps → competitions reassignment, fetchFlights
	// → flights.set), so these derivations react without extra wiring.
	const wcifLoaded = $derived(wcifScopedCompetitions.filter((c) => c.wcif !== null).length);
	const wcifTotal = $derived(wcifScopedCompetitions.length);
	const nonDriveable = $derived(
		wcifScopedCompetitions.filter((c) => {
			const dist = distances.get(c.id);
			return dist === undefined || dist > preferences.current.driveableRadius;
		})
	);
	const nonDriveableCount = $derived(nonDriveable.length);
	const flightsResolved = $derived(nonDriveable.filter((c) => flights.has(c.id)).length);
	const flightModeSubtitle = $derived.by(() => {
		const p = preferences.current;
		if (p.maxDaysBeforeComp === 1) {
			return p.allowSameDayArrival
				? 'Checking same-day & day-before flights (auto-widens if needed)'
				: 'Checking day-before flights (auto-widens if needed)';
		}
		const startDay = p.allowSameDayArrival ? 0 : 1;
		return `Checking ${startDay}–${p.maxDaysBeforeComp} days before`;
	});
	// Screen-reader fare-progress summary: the visual feed updates far too often
	// to be a live region (it's aria-live="off"), so announce at most one line
	// per 25% milestone instead — the string only changes when the quartile does.
	const fareAnnouncement = $derived.by(() => {
		if (!flightsLoading || nonDriveableCount === 0) return '';
		const quartile = Math.min(4, Math.floor((flightsResolved / nonDriveableCount) * 4));
		return quartile === 0
			? 'Searching flight fares'
			: `Flight fares about ${quartile * 25}% loaded`;
	});

	/** If this fails, cards go by the list's dates until their details load. */
	async function fetchStatuses(range: string): Promise<Record<string, RegistrationAnswer>> {
		try {
			const res = await untilAnswered(() => fetch(`/api/competitions/status?${range}`));
			return res.ok ? (await res.json()).statuses : {};
		} catch {
			return {};
		}
	}

	async function searchCompetitions(start: string, end: string) {
		// Client-side date range validation (server also enforces 90 days)
		const diffDays =
			(new Date(end + 'T00:00:00').getTime() - new Date(start + 'T00:00:00').getTime()) /
			(1000 * 60 * 60 * 24);
		if (diffDays > 90) {
			error = 'Date range too large. Maximum span is 90 days.';
			return;
		}
		if (diffDays < 0) {
			error = 'End date must be after start date.';
			return;
		}

		flightAbortController?.abort();
		flightAbortController = null;
		retryAllAbortController?.abort();
		retryAllAbortController = null;
		retryingAllFailed = false;
		retryAllProgress = null;
		wcifAbortController?.abort();
		wcifAbortController = null;
		wcifRateLimited = false;
		flightGeneration++;
		flightsLoading = false;
		frozenCostOrder = null;
		hasSearched = true;
		loading = true;
		error = null;
		flights.clear();
		firstPrices.clear();
		flightDayProgress.clear();
		routeEvents = [];
		customActiveEventsByComp.clear();
		leaveEarlyByComp.clear();
		dirtyComps.clear();
		lastSearchedSchedule.clear();
		drawerCompId = null;
		returnFlightsLoadingCompId = null;
		// Invalidate any in-flight WCIF retry from the previous search so its late
		// onUpdate callbacks can't clobber the new competitions array.
		retryGeneration++;
		retryKey = '';
		wcifRetriesInFlight = false;
		try {
			const range = `start=${start}&end=${end}`;
			const list = fetch(`/api/competitions?${range}`);
			// Sent along with the list, and never holds it up.
			const statuses = fetchStatuses(range);
			const res = await list;
			if (!res.ok) {
				let msg = `Request failed (${res.status})`;
				try {
					const body = await res.json();
					if (body.error) msg = body.error;
				} catch {
					// Non-JSON error response (e.g. proxy HTML page) — use status text
				}
				throw new Error(msg);
			}
			const body = await res.json();
			competitions = body.competitions;
			const generation = ++searchGeneration;
			statusesPending = true;
			void statuses.then((answers) => {
				if (generation !== searchGeneration) return;
				statusesPending = false;
				for (const comp of competitions) comp.registrationAnswer = answers[comp.id];
			});
			dataFetchedAt = body.fetchedAt ?? new Date().toISOString();
			startDate = start;
			endDate = end;
		} catch (e) {
			error = e instanceof Error ? e.message : 'Something went wrong';
		} finally {
			loading = false;
		}
	}

	function setRefreshStatus(
		compId: string,
		status: 'wcif' | 'flights' | 'done' | 'partial' | 'error' | null
	) {
		if (status === null) {
			refreshStatuses.delete(compId);
		} else {
			refreshStatuses.set(compId, status);
		}
	}

	async function refreshCompetition(compId: string) {
		let wcifFailed = false;
		let flightsFailed = false;

		// Step 1: WCIF
		setRefreshStatus(compId, 'wcif');
		try {
			const wcifRes = await fetch(`/api/wcif/${encodeURIComponent(compId)}?nocache=1`);
			if (wcifRes.ok) {
				const { wcif } = await wcifRes.json();
				const comp = competitions.find((c) => c.id === compId);
				if (comp && wcif) {
					comp.wcif = enrichWCIF(comp.cancelled_at, wcif);
					competitions = [...competitions];
				}
			} else {
				wcifFailed = true;
			}
		} catch {
			wcifFailed = true;
		}

		// Step 2: Flights
		setRefreshStatus(compId, 'flights');
		try {
			const comp = competitions.find((c) => c.id === compId);
			const prefs = preferences.current;
			if (comp && prefs.homeAirport) {
				const dist = distances.get(compId);
				const isDriveable = dist !== undefined && dist <= prefs.driveableRadius;
				if (!isDriveable) {
					const homeAirports = [
						prefs.homeAirport,
						...prefs.additionalHomeAirports.map((a) => a.iata)
					];
					const activeEvents = activeEventsByComp.get(compId);
					const leaveEarlyLocal = leaveEarlyByComp.get(compId) ?? null;
					const existingFlight = flights.get(compId);
					const result = await searchFlightsForComp(
						comp,
						homeAirports,
						prefs.maxDaysBeforeComp,
						true,
						undefined,
						undefined,
						undefined,
						{
							currency: prefs.currency,
							maxStops: prefs.maxStops,
							activeEvents,
							leaveEarlyLocal,
							allowSameDayArrival: prefs.allowSameDayArrival,
							allowSameDayReturn: prefs.allowSameDayReturn,
							arrivalBufferMinutes: prefs.arrivalBufferMinutes,
							departureBufferMinutes: prefs.departureBufferMinutes
						}
					);
					const finalResult =
						result.primary === null && existingFlight?.primary
							? {
									...existingFlight,
									failedAirports: result.failedAirports ?? existingFlight.failedAirports,
									failedLookups: result.failedLookups ?? existingFlight.failedLookups
								}
							: result;
					if (result.primary === null && existingFlight?.primary) {
						flightsFailed = true;
					}
					flights.set(compId, finalResult);
					lastSearchedSchedule.set(compId, {
						activeEventsKey: [...(activeEvents ?? [])].sort().join(','),
						leaveEarlyLocal
					});
					dirtyComps.delete(compId);
					if (bookmarks.has(compId)) {
						const selected = selectFilteredFlight(finalResult, comp, {
							maxPrice: prefs.maxPrice,
							maxStops: prefs.maxStops,
							activeEvents,
							arrivalBufferMinutes: prefs.arrivalBufferMinutes,
							primaryHome: prefs.homeAirport
						});
						const primary = selected.primary ?? finalResult.primary;
						if (primary) {
							bookmarks.updateFlightSnapshot(compId, {
								price: primary.flight.price,
								currency: primary.flight.currency || finalResult.currency || prefs.currency,
								route: `${primary.flight.origin} → ${primary.flight.destination}`
							});
						}
					}
				}
			}
		} catch {
			flightsFailed = true;
		}

		// Step 3: Determine final status
		dataFetchedAt = new Date().toISOString();
		const finalStatus =
			wcifFailed && flightsFailed ? 'error' : wcifFailed || flightsFailed ? 'partial' : 'done';
		setRefreshStatus(compId, finalStatus);

		// Clear the status after the fade animation
		setTimeout(() => setRefreshStatus(compId, null), 2500);
	}

	function updateBookmarkFare(comp: EnrichedCompetition, data: CompFlightData) {
		if (!bookmarks.has(comp.id)) return;
		const prefs = preferences.current;
		const selected = selectFilteredFlight(data, comp, {
			maxPrice: prefs.maxPrice,
			maxStops: prefs.maxStops,
			activeEvents: activeEventsByComp.get(comp.id),
			arrivalBufferMinutes: prefs.arrivalBufferMinutes,
			primaryHome: prefs.homeAirport
		});
		const primary = selected.primary ?? data.primary;
		if (!primary) return;
		bookmarks.updateFlightSnapshot(comp.id, {
			price: primary.flight.price,
			currency: primary.flight.currency || data.currency || prefs.currency,
			route: `${primary.flight.origin} → ${primary.flight.destination}`
		});
	}

	/** Search again for competitions that had failed lookups, using the cache for the rest. */
	async function searchCompsAgain(
		comps: EnrichedCompetition[],
		onProgress?: (done: number) => void,
		signal?: AbortSignal
	) {
		const prefs = preferences.current;
		if (!prefs.homeAirport) return;
		const byId = new Map(comps.map((c) => [c.id, c]));
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- not reactive state
		const answered = new Set<string>();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- not reactive state
		const searching = new Set<string>();
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- not reactive state
		const schedules = new Map<
			string,
			{ activeEventsKey: string; leaveEarlyLocal: string | null }
		>();
		try {
			await searchFailedAgain(
				comps,
				flights,
				[prefs.homeAirport, ...prefs.additionalHomeAirports.map((a) => a.iata)],
				prefs.maxDaysBeforeComp,
				(compId, result, isNew) => {
					flights.set(compId, result);
					if (isNew) {
						lastSearchedSchedule.set(compId, schedules.get(compId)!);
						syncDirtyComp(compId);
					}
					updateBookmarkFare(byId.get(compId)!, result);
					onProgress?.(answered.add(compId).size);
					searching.delete(compId);
					setRefreshStatus(compId, result.failedLookups ? 'partial' : 'done');
					setTimeout(() => setRefreshStatus(compId, null), 2500);
				},
				(event) => {
					if (event.kind !== 'start' || searching.has(event.compId)) return;
					searching.add(event.compId);
					setRefreshStatus(event.compId, 'flights');
				},
				signal,
				{
					currency: prefs.currency,
					maxStops: prefs.maxStops,
					allowSameDayArrival: prefs.allowSameDayArrival,
					allowSameDayReturn: prefs.allowSameDayReturn,
					arrivalBufferMinutes: prefs.arrivalBufferMinutes,
					departureBufferMinutes: prefs.departureBufferMinutes,
					getCompOptions: (c) => {
						const activeEvents = activeEventsByComp.get(c.id);
						const leaveEarlyLocal = leaveEarlyByComp.get(c.id) ?? null;
						const activeEventsKey = [...(activeEvents ?? [])].sort().join(',');
						schedules.set(c.id, { activeEventsKey, leaveEarlyLocal });
						return { activeEvents, leaveEarlyLocal };
					}
				}
			);
			dataFetchedAt = new Date().toISOString();
		} finally {
			for (const compId of searching) setRefreshStatus(compId, null);
		}
	}

	async function retryCompFailedAirports(compId: string, probes?: FailedAirportProbe[]) {
		const comp = competitions.find((c) => c.id === compId);
		const existing = flights.get(compId);
		const prefs = preferences.current;
		if (!comp || !existing || !prefs.homeAirport) {
			await refreshCompetition(compId);
			return;
		}

		const dist = distances.get(compId);
		if (dist !== undefined && dist <= prefs.driveableRadius) return;
		if (!probes) return searchCompsAgain([comp]);

		const homeAirports = [prefs.homeAirport, ...prefs.additionalHomeAirports.map((a) => a.iata)];
		const activeEvents = activeEventsByComp.get(compId);
		const leaveEarlyLocal = leaveEarlyByComp.get(compId) ?? null;

		setRefreshStatus(compId, 'flights');
		try {
			const merged = await retryFailedAirportsForComp(comp, existing, homeAirports, {
				currency: prefs.currency,
				maxStops: prefs.maxStops,
				activeEvents,
				leaveEarlyLocal,
				allowSameDayArrival: prefs.allowSameDayArrival,
				allowSameDayReturn: prefs.allowSameDayReturn,
				arrivalBufferMinutes: prefs.arrivalBufferMinutes,
				departureBufferMinutes: prefs.departureBufferMinutes,
				probes
			});
			flights.set(compId, merged);
			updateBookmarkFare(comp, merged);
			dataFetchedAt = new Date().toISOString();
			const retriedKeys = new Set(probes.map((p) => `${p.origin}:${p.destination}`));
			const anyStillFailed = (merged.failedAirports ?? []).some((p) =>
				retriedKeys.has(`${p.origin}:${p.destination}`)
			);
			setRefreshStatus(compId, anyStillFailed ? 'partial' : 'done');
		} catch {
			setRefreshStatus(compId, 'error');
		}
		setTimeout(() => setRefreshStatus(compId, null), 2500);
	}

	const failedFlightComps = $derived(
		filteredCompetitions.filter((c) => {
			const dist = distances.get(c.id);
			const isDriveable = dist !== undefined && dist <= preferences.current.driveableRadius;
			if (isDriveable) return false;
			return getFailedLookups(flights.get(c.id)).length > 0;
		})
	);

	const failedRouteCount = $derived(
		failedFlightComps.reduce(
			(sum, c) =>
				sum +
				new Set(getFailedLookups(flights.get(c.id)).map((p) => `${p.origin}:${p.destination}`))
					.size,
			0
		)
	);

	async function retryAllFailedFlights() {
		if (retryingAllFailed || flightsLoading || failedFlightComps.length === 0) return;
		const comps = failedFlightComps;
		const controller = new AbortController();
		retryAllAbortController = controller;
		retryingAllFailed = true;
		retryAllProgress = { done: 0, total: comps.length };

		try {
			await searchCompsAgain(
				comps,
				(done) => (retryAllProgress = { done, total: comps.length }),
				controller.signal
			);
		} finally {
			if (retryAllAbortController === controller) {
				retryAllAbortController = null;
			}
			retryingAllFailed = false;
			retryAllProgress = null;
		}
	}

	function stopRetryAllFailedFlights() {
		retryAllAbortController?.abort();
	}

	/** `isQuiet`: nobody asked for it, so the card only says something if its flights change. */
	async function regenerateCompFlights(compId: string, isQuiet = false) {
		const comp = competitions.find((c) => c.id === compId);
		const prefs = preferences.current;
		if (!comp || !prefs.homeAirport) return;

		const dist = distances.get(compId);
		const isDriveable = dist !== undefined && dist <= prefs.driveableRadius;
		if (isDriveable) {
			dirtyComps.delete(compId);
			return;
		}

		const homeAirports = [prefs.homeAirport, ...prefs.additionalHomeAirports.map((a) => a.iata)];
		const activeEvents = activeEventsByComp.get(compId);
		const leaveEarlyLocal = leaveEarlyByComp.get(compId) ?? null;

		if (!isQuiet) setRefreshStatus(compId, 'flights');
		try {
			const result = await searchFlightsForComp(
				comp,
				homeAirports,
				prefs.maxDaysBeforeComp,
				false,
				undefined,
				undefined,
				undefined,
				{
					currency: prefs.currency,
					patient: isQuiet,
					maxStops: prefs.maxStops,
					activeEvents,
					leaveEarlyLocal,
					allowSameDayArrival: prefs.allowSameDayArrival,
					allowSameDayReturn: prefs.allowSameDayReturn,
					arrivalBufferMinutes: prefs.arrivalBufferMinutes,
					departureBufferMinutes: prefs.departureBufferMinutes
				}
			);
			const { fares, status } = isQuiet
				? afterChoosingAgain(flights.get(compId), result)
				: { fares: result, status: 'done' as const };
			flights.set(compId, fares);
			lastSearchedSchedule.set(compId, {
				activeEventsKey: [...(activeEvents ?? [])].sort().join(','),
				leaveEarlyLocal
			});
			dirtyComps.delete(compId);

			if (bookmarks.has(compId)) {
				const selected = selectFilteredFlight(result, comp, {
					maxPrice: prefs.maxPrice,
					maxStops: prefs.maxStops,
					activeEvents,
					arrivalBufferMinutes: prefs.arrivalBufferMinutes,
					primaryHome: prefs.homeAirport
				});
				const primary = selected.primary ?? result.primary;
				if (primary) {
					bookmarks.updateFlightSnapshot(compId, {
						price: primary.flight.price,
						currency: primary.flight.currency || result.currency || prefs.currency,
						route: `${primary.flight.origin} → ${primary.flight.destination}`
					});
				}
			}
			if (!status) return;
			setRefreshStatus(compId, status);
		} catch {
			setRefreshStatus(compId, 'error');
		}
		setTimeout(() => setRefreshStatus(compId, null), 2500);
	}

	// The event filter decides which details load and which events count, so a change can
	// make other flights right for a card that was already searched.
	function needsNewFlights(c: EnrichedCompetition, data = flights.get(c.id)): boolean {
		const prefs = preferences.current;
		return shouldChooseAgain(
			c,
			data,
			{
				activeEvents: activeEventsByComp.get(c.id),
				leaveEarlyLocal: leaveEarlyByComp.get(c.id) ?? null,
				allowSameDayReturn: prefs.allowSameDayReturn,
				arrivalBufferMinutes: prefs.arrivalBufferMinutes,
				departureBufferMinutes: prefs.departureBufferMinutes
			},
			{
				isEdited: dirtyComps.has(c.id),
				isDriveable: (distances.get(c.id) ?? Infinity) <= prefs.driveableRadius,
				skipClosed: prefs.skipClosedFlights
			}
		);
	}

	// A search that is still running looks after its own. Once it has ended, they are
	// searched again here, one after another. Each one that ends wakes this up for the next,
	// also when the filter changed meanwhile or nothing came of it.
	let isChoosingAgain = $state(false);
	$effect(() => {
		if (flightsLoading || isChoosingAgain) return;
		const next = wcifScopedCompetitions.find((c) => needsNewFlights(c));
		const outdated = next && flights.get(next.id);
		if (!outdated) return;
		untrack(() => {
			noteChoosingAgain(outdated);
			isChoosingAgain = true;
			regenerateCompFlights(next.id, true).finally(() => (isChoosingAgain = false));
		});
	});

	function backfillOutboundSegments(
		data: CompFlightData,
		refreshedFlights: FlightResult[]
	): CompFlightData {
		if (refreshedFlights.length === 0) return data;
		const withSegments = (item: typeof data.primary) => {
			if (!item || (item.flight.segments && item.flight.segments.length > 0)) return item;
			const match = refreshedFlights.find(
				(rf) =>
					rf.segments &&
					rf.segments.length > 0 &&
					rf.origin === item.flight.origin &&
					rf.destination === item.flight.destination &&
					rf.departureTime === item.flight.departureTime &&
					rf.airline === item.flight.airline
			);
			return match ? { ...item, flight: { ...item.flight, segments: match.segments } } : item;
		};
		return {
			...data,
			primary: withSegments(data.primary),
			cheaperAlt: withSegments(data.cheaperAlt),
			cheaperFromAlt: withSegments(data.cheaperFromAlt),
			itineraries: data.itineraries?.map((it) => withSegments(it)!)
		};
	}

	async function fetchCompReturnFlights(
		compId: string,
		returnDate: string,
		opts?: {
			destIata?: string;
			homeIata?: string;
			outboundDepartDate?: string;
			outboundKey?: string;
			outboundFlight?: FlightResult;
			outboundReturnDateUsed?: string;
			skipCache?: boolean;
		}
	) {
		const comp = competitions.find((c) => c.id === compId);
		const prefs = preferences.current;
		if (!comp || !returnDate) return;

		const filtered = filteredFlights.get(compId)?.primary;
		const existing = flights.get(compId);
		const primary = filtered ?? existing?.primary ?? null;

		const outboundFlight = opts?.outboundFlight ?? primary?.flight ?? null;
		const destIata =
			opts?.destIata ??
			outboundFlight?.destination ??
			existing?.nearestAirportIata ??
			findNearestAirports(comp.latitude_degrees, comp.longitude_degrees, 1)[0]?.airport.iata ??
			null;
		const homeIata = opts?.homeIata ?? outboundFlight?.origin ?? prefs.homeAirport ?? null;
		if (!destIata || !homeIata) return;

		const outboundDepartDate =
			opts?.outboundDepartDate ??
			(outboundFlight?.departureTime?.slice(0, 10) ||
				(primary ? shiftDate(comp.start_date, -primary.daysBefore) : undefined));
		const skipCache = Boolean(opts?.skipCache || existing?.returnError);

		returnFlightsLoadingCompId = compId;
		try {
			let outboundSegments = outboundFlight?.segments;
			let updatedExisting = existing;

			if (
				(!outboundSegments || outboundSegments.length === 0) &&
				outboundFlight &&
				outboundDepartDate
			) {
				const rtProbeReturnDate =
					opts?.outboundReturnDateUsed || existing?.returnDateUsed || returnDate;
				const resolved = await resolveOutboundSegments(
					outboundFlight,
					outboundDepartDate,
					rtProbeReturnDate,
					prefs.currency,
					prefs.maxStops
				);
				if (resolved.segments && resolved.segments.length > 0) {
					outboundSegments = resolved.segments;
					if (updatedExisting) {
						updatedExisting = backfillOutboundSegments(updatedExisting, resolved.refreshedFlights);
					}
				}
			}

			const result = await fetchReturnFlights(
				destIata,
				homeIata,
				returnDate,
				prefs.currency,
				prefs.maxStops,
				undefined,
				outboundDepartDate,
				skipCache,
				outboundSegments
			);
			const base: CompFlightData = updatedExisting ?? {
				primary: null,
				cheaperAlt: null,
				cheaperFromAlt: null,
				fallbackUrl: result.fallbackUrl
			};
			flights.set(compId, {
				...base,
				fallbackUrl: base.fallbackUrl ?? result.fallbackUrl,
				returnItineraries: result.flights,
				returnDateUsed: returnDate,
				returnRoute: { origin: destIata, destination: homeIata },
				returnOutboundKey: opts?.outboundKey ?? null,
				returnPricingMode: result.pricingMode,
				returnFallbackUrl: result.fallbackUrl,
				returnRoundTripUrl: result.roundTripFallbackUrl,
				returnError: result.error
			});
		} finally {
			if (returnFlightsLoadingCompId === compId) {
				returnFlightsLoadingCompId = null;
			}
		}
	}

	async function handleInspectSavedTrip(item: BookmarkedComp) {
		showSavedTrips = false;
		if (competitions.some((c) => c.id === item.id)) {
			drawerCompId = item.id;
			return;
		}
		if (item.start_date && item.end_date) {
			await searchCompetitions(item.start_date, item.end_date);
			if (competitions.some((c) => c.id === item.id)) {
				drawerCompId = item.id;
				return;
			}
		}
		if (typeof window !== 'undefined' && item.url?.startsWith('https://')) {
			window.open(item.url, '_blank', 'noopener,noreferrer');
		}
	}

	const drawerComp = $derived(
		drawerCompId ? (competitions.find((c) => c.id === drawerCompId) ?? null) : null
	);
	const drawerDist = $derived(drawerComp ? (distances.get(drawerComp.id) ?? null) : null);
	const drawerIsDriveable = $derived(
		drawerDist !== null && drawerDist <= preferences.current.driveableRadius
	);
	const drawerFlightData = $derived(drawerComp ? (flights.get(drawerComp.id) ?? null) : null);
	const drawerFiltered = $derived(drawerComp ? (filteredFlights.get(drawerComp.id) ?? null) : null);

	function goHome() {
		flightAbortController?.abort();
		flightAbortController = null;
		retryAllAbortController?.abort();
		retryAllAbortController = null;
		retryingAllFailed = false;
		retryAllProgress = null;
		wcifAbortController?.abort();
		wcifAbortController = null;
		wcifRateLimited = false;
		flightGeneration++;
		flightsLoading = false;
		frozenCostOrder = null;
		hasSearched = false;
		competitions = [];
		flights.clear();
		firstPrices.clear();
		flightDayProgress.clear();
		routeEvents = [];
		customActiveEventsByComp.clear();
		leaveEarlyByComp.clear();
		dirtyComps.clear();
		lastSearchedSchedule.clear();
		drawerCompId = null;
		returnFlightsLoadingCompId = null;
		if (typeof window !== 'undefined') {
			history.replaceState(null, '', window.location.pathname);
		}
	}

	function handleRetry() {
		searchCompetitions(startDate, endDate);
	}
</script>

{#if !hasSearched}
	<SearchHero
		{error}
		onSearch={searchCompetitions}
		onOpenSettings={() => (showPreferences = true)}
		onOpenTutorial={() => (showTutorial = true)}
		savedCount={bookmarks.count}
		onOpenSaved={() => (showSavedTrips = true)}
	/>
{:else if loading && competitions.length === 0}
	<LoadingScreen />
{:else}
	<!-- Header -->
	<header class="border-b border-airline-slate/30 px-4 py-6">
		<div class="mx-auto max-w-5xl">
			<div class="flex items-center justify-between">
				<button
					onclick={goHome}
					class="flex cursor-pointer items-center gap-3 transition-opacity hover:opacity-80"
				>
					<span class="text-3xl">✈</span>
					<div class="text-left">
						<h1 class="text-2xl font-bold tracking-tight">CubeTrip</h1>
						<p class="font-mono text-xs tracking-[0.3em] text-airline-amber uppercase">
							DEPARTURES
						</p>
					</div>
				</button>
				<div class="flex flex-wrap items-center gap-2">
					<button
						type="button"
						onclick={() => (showTutorial = true)}
						class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-airline-sky/40 bg-airline-sky/10 px-3 py-2 font-mono text-[10px] font-semibold tracking-widest text-airline-sky uppercase transition-colors hover:border-airline-sky hover:bg-airline-sky/20"
					>
						? GUIDE
					</button>
					<button
						type="button"
						onclick={() => (showSavedTrips = true)}
						class="flex cursor-pointer items-center gap-1.5 rounded-lg border border-airline-slate/40 px-3 py-2 font-mono text-[10px] tracking-widest text-airline-slate-light uppercase transition-colors hover:border-airline-amber/50 hover:text-airline-amber"
					>
						<span class="text-airline-amber" aria-hidden="true">★</span>
						SAVED ({bookmarks.count})
					</button>
					<button
						type="button"
						onclick={() => (showPreferences = true)}
						class="flex cursor-pointer items-center gap-2 rounded-lg border border-airline-slate/40 px-3 py-2 font-mono text-[10px] tracking-widest text-airline-slate-light uppercase transition-colors hover:border-airline-amber/50 hover:text-airline-amber"
					>
						⚙ SETTINGS
					</button>
				</div>
			</div>
		</div>
	</header>

	<!-- Controls -->
	<section
		class="sticky top-0 z-30 border-b border-airline-slate/20 bg-airline-midnight/90 px-4 py-4 backdrop-blur"
	>
		<div class="mx-auto max-w-5xl space-y-3">
			<DateRangePicker {startDate} {endDate} onSearch={searchCompetitions} {loading} />

			<!-- Event filter chips -->
			<EventFilter
				{selectedEvents}
				onToggle={toggleEvent}
				matchMode={eventMatchMode}
				onMatchModeChange={(m) => {
					eventMatchMode = m;
					preferences.update({ eventMatchMode: m });
				}}
			/>

			<!-- Filter toggle bar -->
			<div class="flex flex-wrap items-center justify-between gap-y-2">
				<div class="flex flex-wrap items-center gap-x-5 gap-y-2">
					<label class="group flex cursor-pointer items-center gap-2.5">
						<div class="toggle-track relative">
							<input type="checkbox" bind:checked={hideClosed} class="peer sr-only" />
							<div
								class="h-5 w-9 rounded-full bg-airline-slate transition-colors peer-checked:bg-airline-amber"
							></div>
							<div
								class="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4"
							></div>
						</div>
						<span
							class="font-mono text-[10px] tracking-widest text-airline-slate-light uppercase transition-colors group-hover:text-white"
						>
							HIDE CLOSED
						</span>
						{#if closedCount > 0 && hideClosed}
							<span
								class="rounded-full bg-airline-slate/40 px-2 py-px font-mono text-[9px] text-airline-slate-light"
							>
								+{closedCount} HIDDEN
							</span>
						{/if}
					</label>

					<label class="group flex cursor-pointer items-center gap-2.5">
						<div class="toggle-track relative">
							<input
								type="checkbox"
								checked={preferences.current.hideWaitlist}
								onchange={(e) => preferences.update({ hideWaitlist: e.currentTarget.checked })}
								class="peer sr-only"
							/>
							<div
								class="h-5 w-9 rounded-full bg-airline-slate transition-colors peer-checked:bg-airline-amber"
							></div>
							<div
								class="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4"
							></div>
						</div>
						<span
							class="font-mono text-[10px] tracking-widest text-airline-slate-light uppercase transition-colors group-hover:text-white"
						>
							HIDE WAITLIST
						</span>
						{#if waitlistCount > 0 && preferences.current.hideWaitlist}
							<span
								class="rounded-full bg-airline-slate/40 px-2 py-px font-mono text-[9px] text-airline-slate-light"
							>
								+{waitlistCount} HIDDEN
							</span>
						{/if}
					</label>
				</div>
				<div class="flex flex-wrap items-center gap-3">
					<!-- Travel filters trigger + popover -->
					<div class="relative" bind:this={locationPopoverEl}>
						<button
							type="button"
							onclick={() => (showLocationPopover = !showLocationPopover)}
							aria-haspopup="dialog"
							aria-expanded={showLocationPopover}
							class="cursor-pointer rounded-full border px-3 py-1 font-mono text-[10px] tracking-widest uppercase transition-colors
								{locationFiltersActive
								? 'border-airline-amber bg-airline-amber/10 text-airline-amber hover:bg-airline-amber/20'
								: 'border-airline-slate/40 text-airline-slate-light hover:border-airline-slate-light hover:text-white'}"
						>
							{locationFilterSummary}
						</button>
						{#if showLocationPopover}
							<div
								role="dialog"
								aria-label="Travel filters"
								class="absolute top-full right-0 z-40 mt-2 max-h-[80vh] w-[min(24rem,calc(100vw-2rem))] space-y-4 overflow-y-auto rounded-xl border border-airline-slate/50 bg-airline-navy p-4 shadow-2xl shadow-black/50"
							>
								<DistanceLimitSlider
									value={preferences.current.maxDistanceKm}
									unit={preferences.current.unit}
									homeAirportSet={preferences.current.homeAirport !== null}
									onChange={(km) => preferences.update({ maxDistanceKm: km })}
								/>
								<div class="border-t border-airline-slate/30 pt-3">
									<FlightFilters
										maxPrice={preferences.current.maxPrice}
										maxStops={preferences.current.maxStops}
										allowSameDayArrival={preferences.current.allowSameDayArrival}
										allowSameDayReturn={preferences.current.allowSameDayReturn}
										currency={preferences.current.currency}
										onChange={(partial) => preferences.update(partial)}
									/>
								</div>
								<div class="border-t border-airline-slate/30 pt-3">
									<CountryFilter
										selected={preferences.current.allowedCountries}
										onChange={(next) => preferences.update({ allowedCountries: next })}
									/>
								</div>
							</div>
						{/if}
					</div>
					<label class="group flex cursor-pointer items-center gap-2">
						<div class="toggle-track relative">
							<input type="checkbox" bind:checked={allowPartial} class="peer sr-only" />
							<div
								class="h-5 w-9 rounded-full bg-airline-slate transition-colors peer-checked:bg-airline-amber-dark"
							></div>
							<div
								class="absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow-sm transition-transform peer-checked:translate-x-4"
							></div>
						</div>
						<span
							class="font-mono text-[10px] tracking-widest text-airline-slate-light uppercase transition-colors group-hover:text-white"
						>
							PARTIAL / CUSTOM SCHEDULE
						</span>
					</label>
				</div>
			</div>

			<!-- Progress bars (auto-hide when complete). The WCIF bar hides both
				when all records loaded AND when retries exhaust — some comps
				legitimately have no WCIF (newly announced, setup pending), and
				leaving the bar at "57/73" forever looks like a hang. -->
			{#if wcifRetriesInFlight && wcifTotal > 0 && wcifLoaded < wcifTotal}
				<LoadingProgress
					label="WCIF RECORDS"
					current={wcifLoaded}
					total={wcifTotal}
					subtitle={connection.lost
						? CONNECTION_LOST_MESSAGE
						: wcifRateLimited
							? 'Paused briefly for WCA API rate limit…'
							: undefined}
				/>
			{/if}
			{#if flightsLoading && nonDriveableCount > 0}
				<LoadingProgress
					label="FLIGHT FARES"
					current={Math.min(flightsResolved, nonDriveableCount)}
					total={nonDriveableCount}
					subtitle={connection.lost ? CONNECTION_LOST_MESSAGE : flightModeSubtitle}
				/>
				<FlightSearchFeed events={routeEvents} currency={preferences.current.currency} />
				<p class="sr-only" role="status">{fareAnnouncement}</p>
			{/if}

			<!-- Sort + view toggle row -->
			<div class="flex flex-wrap items-center justify-between gap-2">
				<SortControl
					currentSort={sortBy}
					onSort={(s) => setSort(s as typeof sortBy)}
					{newPriceCount}
				/>

				<div
					class="inline-flex rounded-lg border border-airline-slate/40 bg-airline-midnight p-0.5"
				>
					<button
						aria-pressed={viewMode === 'list'}
						onclick={() => (viewMode = 'list')}
						class="cursor-pointer rounded-md px-3 py-1 font-mono text-[10px] font-semibold tracking-wider transition-all
							{viewMode === 'list'
							? 'bg-airline-amber text-airline-midnight'
							: 'text-airline-slate-light hover:text-white'}"
					>
						LIST
					</button>
					<button
						aria-pressed={viewMode === 'map'}
						onclick={() => (viewMode = 'map')}
						class="cursor-pointer rounded-md px-3 py-1 font-mono text-[10px] font-semibold tracking-wider transition-all
							{viewMode === 'map'
							? 'bg-airline-amber text-airline-midnight'
							: 'text-airline-slate-light hover:text-white'}"
					>
						MAP
					</button>
				</div>
			</div>
		</div>
	</section>

	<!-- Main content -->
	<main id="main-content" class="mx-auto max-w-5xl px-4 py-8">
		<div class="mb-6 flex flex-wrap items-center justify-between gap-3">
			<p role="status" class="font-mono text-xs tracking-wider text-airline-slate-light">
				{filteredCompetitions.length} DEPARTURE{filteredCompetitions.length !== 1 ? 'S' : ''} FOUND
			</p>
			{#if !flightsLoading && (retryingAllFailed || failedFlightComps.length > 0)}
				<div class="flex flex-wrap items-center gap-2">
					{#if retryingAllFailed}
						<span
							class="inline-flex items-center gap-1.5 rounded-lg border border-airline-amber/50 bg-airline-amber/15 px-3 py-1.5 font-mono text-[10px] font-semibold tracking-wider text-airline-amber uppercase"
						>
							<span class="inline-block animate-spin">↻</span>
							RETRYING FAILED FLIGHTS ({retryAllProgress?.done ?? 0}/{retryAllProgress?.total ??
								0})...
						</span>
						<button
							type="button"
							onclick={stopRetryAllFailedFlights}
							class="cursor-pointer rounded-lg border border-airline-slate/50 bg-airline-midnight px-2.5 py-1.5 font-mono text-[10px] font-semibold tracking-wider text-slate-300 uppercase transition-colors hover:border-airline-amber/50 hover:text-white"
						>
							STOP
						</button>
					{:else}
						<button
							type="button"
							onclick={retryAllFailedFlights}
							class="cursor-pointer rounded-lg border border-airline-amber/60 bg-airline-amber/15 px-3 py-1.5 font-mono text-[10px] font-semibold tracking-wider text-airline-amber uppercase transition-colors hover:bg-airline-amber hover:text-airline-midnight"
						>
							↻ RETRY ALL FAILED FLIGHTS ({failedFlightComps.length} comp{failedFlightComps.length ===
							1
								? ''
								: 's'} · {failedRouteCount} route{failedRouteCount === 1 ? '' : 's'})
						</button>
					{/if}
				</div>
			{/if}
		</div>

		{#if viewMode === 'map'}
			<MapView
				competitions={filteredCompetitions}
				{distances}
				flights={flightsForMap}
				driveableRadius={preferences.current.driveableRadius}
				unit={preferences.current.unit}
				homeLatitude={preferences.current.homeLatitude}
				homeLongitude={preferences.current.homeLongitude}
				additionalHomeAirports={preferences.current.additionalHomeAirports}
				onInspect={(id) => (drawerCompId = id)}
				{bookmarkedIds}
				onToggleBookmark={handleToggleBookmark}
				currency={preferences.current.currency}
			/>
		{:else}
			<CompetitionList
				competitions={filteredCompetitions}
				{loading}
				{error}
				{emptyMessage}
				onRetry={handleRetry}
				{distances}
				{flights}
				{firstPrices}
				{filteredFlights}
				{flightsLoading}
				statusesLoading={wcifRetriesInFlight}
				{flightDayProgress}
				{dataFetchedAt}
				onRefresh={refreshCompetition}
				onRetryFailedAirports={retryCompFailedAirports}
				{refreshStatuses}
				driveableRadius={preferences.current.driveableRadius}
				unit={preferences.current.unit}
				currency={preferences.current.currency}
				{activeEventsByComp}
				{excludedEventsByComp}
				{leaveEarlyByComp}
				{dirtyComps}
				{missedEventsByComp}
				{conflictsByComp}
				{bookmarkedIds}
				onToggleBookmark={handleToggleBookmark}
				onToggleEvent={toggleCompEvent}
				onRegenerateFlights={regenerateCompFlights}
				onOpenDrawer={(id) => (drawerCompId = id)}
			/>
		{/if}
	</main>
{/if}

<PreferencesModal open={showPreferences} onClose={() => (showPreferences = false)} />

<TutorialModal
	open={showTutorial}
	onClose={() => (showTutorial = false)}
	onOpenSettings={() => {
		showTutorial = false;
		showPreferences = true;
	}}
/>

<SavedTripsModal
	open={showSavedTrips}
	onClose={() => (showSavedTrips = false)}
	items={bookmarks.all}
	onRemove={(id) => bookmarks.remove(id)}
	onUpdateNote={(id, note) => bookmarks.updateNote(id, note)}
	onClear={() => bookmarks.clear()}
	onInspect={handleInspectSavedTrip}
/>

<CompetitionDrawer
	open={drawerComp !== null}
	competition={drawerComp}
	onClose={() => (drawerCompId = null)}
	distance={drawerDist}
	isDriveable={drawerIsDriveable}
	unit={preferences.current.unit}
	flightData={drawerFlightData}
	primaryFlight={drawerFiltered ? drawerFiltered.primary : (drawerFlightData?.primary ?? null)}
	cheaperAltFlight={drawerFiltered
		? drawerFiltered.cheaperAlt
		: (drawerFlightData?.cheaperAlt ?? null)}
	cheaperFromAltFlight={drawerFiltered
		? drawerFiltered.cheaperFromAlt
		: (drawerFlightData?.cheaperFromAlt ?? null)}
	hasConflict={drawerComp ? (conflictsByComp.get(drawerComp.id) ?? false) : false}
	missedEvents={drawerComp ? (missedEventsByComp.get(drawerComp.id) ?? []) : []}
	activeEvents={drawerComp ? (activeEventsByComp.get(drawerComp.id) ?? []) : []}
	leaveEarlyLocal={drawerComp ? (leaveEarlyByComp.get(drawerComp.id) ?? null) : null}
	dirtySchedule={drawerComp ? dirtyComps.has(drawerComp.id) : false}
	arrivalBufferMinutes={preferences.current.arrivalBufferMinutes}
	departureBufferMinutes={preferences.current.departureBufferMinutes}
	currency={preferences.current.currency}
	isBookmarked={drawerComp ? bookmarkedIds.has(drawerComp.id) : false}
	onToggleBookmark={drawerComp ? () => handleToggleBookmark(drawerComp) : undefined}
	onToggleEvent={toggleCompEvent}
	onLeaveEarlyChange={setCompLeaveEarly}
	onRegenerateFlights={regenerateCompFlights}
	onFetchReturnFlights={fetchCompReturnFlights}
	returnFlightsLoading={drawerComp !== null && returnFlightsLoadingCompId === drawerComp.id}
	onRefresh={refreshCompetition}
	onRetryFailedAirports={retryCompFailedAirports}
	refreshStatus={drawerComp ? (refreshStatuses.get(drawerComp.id) ?? null) : null}
/>

<style>
	.toggle-track {
		display: flex;
		align-items: center;
	}
</style>
