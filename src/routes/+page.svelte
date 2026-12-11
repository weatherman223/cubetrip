<script lang="ts">
	import type { EnrichedCompetition } from '$lib/server/wca/types';
	import type { CompFlightData } from '$lib/types';
	import { retryUnknownComps } from '$lib/utils/wcif-retry';
	import {
		fetchFlightsForCompetitions,
		searchFlightsForComp,
		selectFilteredFlight,
		fetchReturnFlights,
		type RouteEvent
	} from '$lib/utils/flight-search';
	import { findNearestAirports } from '$lib/utils/airport-lookup';
	import { formatMoney } from '$lib/utils/currency';
	import { enrichWCIF } from '$lib/utils/enrich-wcif';
	import DateRangePicker from '$lib/components/DateRangePicker.svelte';
	import CompetitionList from '$lib/components/CompetitionList.svelte';
	import CompetitionDrawer from '$lib/components/CompetitionDrawer.svelte';
	import SavedTripsModal from '$lib/components/SavedTripsModal.svelte';
	import MapView from '$lib/components/MapView.svelte';
	import EventFilter from '$lib/components/EventFilter.svelte';
	import SortControl from '$lib/components/SortControl.svelte';
	import PreferencesModal from '$lib/components/PreferencesModal.svelte';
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
	import { haversine, haversineMiles } from '$lib/utils/distance';
	import { applyLocationFilters } from '$lib/utils/competition-filters';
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
			sameDay: p.get('sameDay')
		};
	}
	const urlState = readUrlState();

	// Apply URL-encoded flight/event filter overrides into preferences on load (shared links)
	if (typeof window !== 'undefined') {
		const urlPrefOverrides: Partial<UserPreferences> = {};
		if (urlState.eventMatch) urlPrefOverrides.eventMatchMode = urlState.eventMatch;
		if (urlState.maxPrice !== null) urlPrefOverrides.maxPrice = urlState.maxPrice;
		if (urlState.maxStops !== null) urlPrefOverrides.maxStops = urlState.maxStops;
		if (urlState.sameDay === '1') urlPrefOverrides.allowSameDayReturn = true;
		if (Object.keys(urlPrefOverrides).length > 0) {
			preferences.update(urlPrefOverrides);
		}
	}

	let competitions: EnrichedCompetition[] = $state([]);
	let startDate = $state(toYMD(today));
	let endDate = $state(toYMD(twoWeeks));
	let hasSearched = $state(false);
	let showClosed = $state(urlState.closed === '1');
	let allowPartial = $state(
		urlState.partial !== null ? urlState.partial === '1' : preferences.current.allowPartialDefault
	);
	let showPreferences = $state(false);
	let showSavedTrips = $state(false);
	let drawerCompId = $state<string | null>(null);
	let returnFlightsLoadingCompId = $state<string | null>(null);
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
	let flightDayProgress = new SvelteMap<string, { daysCompleted: number; totalDays: number }>();
	let flightsLoading = $state(false);
	// Rolling buffer of route-level search events for the live FlightSearchFeed.
	// Capped at FEED_BUFFER so we don't grow unbounded across a weekend's worth
	// of probes. Newest pushed at the end; the feed displays the tail.
	const FEED_BUFFER = 60;
	let routeEvents = $state<Array<{ id: number; event: RouteEvent }>>([]);
	let routeEventCounter = 0;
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
		if (showClosed) p.set('closed', '1');
		if (allowPartial) p.set('partial', '1');
		if (prefs.maxPrice !== null && prefs.maxPrice > 0) p.set('maxPrice', String(prefs.maxPrice));
		if (prefs.maxStops === 0 || prefs.maxStops === 1) p.set('maxStops', String(prefs.maxStops));
		if (prefs.allowSameDayReturn) p.set('sameDay', '1');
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

	// Trigger retry for STATUS UNKNOWN competitions. We key on competition IDs so
	// the effect only fires once per search, not on every in-place wcif mutation
	// from the retry's onUpdate. A generation counter discards stale callbacks
	// when a new search starts mid-retry (otherwise a late onUpdate from the
	// previous search would clobber the current competitions array).
	let retryKey = '';
	let retryGeneration = 0;
	// Tracks whether WCIF retries are currently running. Used to hide the WCIF
	// progress bar once retries exhaust (some comps legitimately have no WCIF,
	// so wcifLoaded < wcifTotal is a permanent state, not an in-flight one).
	let wcifRetriesInFlight = $state(false);

	$effect(() => {
		if (!hasSearched || competitions.length === 0) return;
		const key = competitions.map((c) => c.id).join(',');
		if (key === retryKey) return;
		retryKey = key;
		const hasUnknown = competitions.some((c) => c.wcif === null);
		if (!hasUnknown) return;
		const gen = ++retryGeneration;
		wcifRetriesInFlight = true;
		retryUnknownComps(competitions, (updated) => {
			if (gen === retryGeneration) competitions = updated;
		}).finally(() => {
			if (gen === retryGeneration) wcifRetriesInFlight = false;
		});
	});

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
				selectFilteredFlight(flightData, comp, {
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

	/** Estimate travel cost for sorting: drive=$0.20/mi, flight=price, unknown=Infinity */
	function getTravelCost(comp: EnrichedCompetition): number {
		const dist = distances.get(comp.id);
		const driveableRad = preferences.current.driveableRadius;
		if (dist !== undefined && dist <= driveableRad) {
			// dist is in the user's chosen unit; convert to miles for cost estimate
			const miles = preferences.current.unit === 'km' ? dist / KM_PER_MILE : dist;
			return miles * DRIVE_COST_PER_MILE;
		}
		return filteredFlights.get(comp.id)?.primary?.flight.price ?? Infinity;
	}

	// Fetch flights for non-driveable competitions
	let searchGeneration = $state(0);
	let flightGeneration = 0;
	let flightAbortController: AbortController | null = null;

	// Keyed via $derived so non-search changes (e.g. sortBy, unit, allowPartial,
	// flights.set) produce the same string and don't tear down an active search.
	// Gated on !loading and !wcifRetriesInFlight so WCIF status (for closed-comp
	// deferral) is settled before probing flights.
	const flightSearchKey = $derived.by(() => {
		const prefs = preferences.current;
		if (loading || wcifRetriesInFlight || !prefs.homeAirport) return '';
		// Scope flight search to comps the user can actually see — country/distance
		// filters fully exclude comps from the UI, so probing flights for them
		// (e.g. COS → Bogotá when the user picked North America only) wastes the
		// queue and pollutes the live search feed.
		const searchPool = locationFilteredCompetitions;
		if (searchPool.length === 0) return '';
		const additionalIatas = prefs.additionalHomeAirports.map((a) => a.iata).join(',');
		return `${searchGeneration}:${searchPool.map((c) => c.id).join(',')}:${prefs.homeAirport}:${additionalIatas}:${prefs.maxDaysBeforeComp}:${prefs.skipClosedFlights}:${prefs.currency}:${prefs.allowSameDayReturn}:${prefs.arrivalBufferMinutes}:${prefs.departureBufferMinutes}`;
	});

	// Trigger flight fetching when flightSearchKey changes.
	$effect(() => {
		if (!flightSearchKey) return;
		const controller = new AbortController();
		flightAbortController = controller;
		const gen = ++flightGeneration;

		untrack(() => {
			const prefs = preferences.current;
			const homeAirport = prefs.homeAirport;
			if (!homeAirport) return;
			const searchPool = locationFilteredCompetitions;

			for (const c of searchPool) {
				lastSearchedSchedule.set(c.id, {
					activeEventsKey: [...(activeEventsByComp.get(c.id) ?? [])].sort().join(','),
					leaveEarlyLocal: leaveEarlyByComp.get(c.id) ?? null
				});
				dirtyComps.delete(c.id);
			}

			// Snapshot current cost-sort order before loading begins
			if (sortBy === 'cost') {
				// eslint-disable-next-line svelte/prefer-svelte-reactivity -- built fully, assigned once, never mutated after
				const order = new Map<string, number>();
				const sorted = [...searchPool].sort((a, b) => getTravelCost(a) - getTravelCost(b));
				sorted.forEach((c, i) => order.set(c.id, i));
				frozenCostOrder = order;
			}

			flightsLoading = true;
			flightDayProgress.clear();
			routeEvents = [];
			const homeAirports = [homeAirport, ...prefs.additionalHomeAirports.map((a) => a.iata)];
			fetchFlightsForCompetitions(
				searchPool,
				homeAirports,
				distances,
				prefs.driveableRadius,
				(updated) => {
					// Discard stale results if a newer search has started
					if (gen === flightGeneration) {
						for (const [k, v] of updated) flights.set(k, v);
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
					maxStops: prefs.maxStops,
					allowSameDayReturn: prefs.allowSameDayReturn,
					arrivalBufferMinutes: prefs.arrivalBufferMinutes,
					departureBufferMinutes: prefs.departureBufferMinutes,
					getCompOptions: (c) => ({
						activeEvents: activeEventsByComp.get(c.id),
						leaveEarlyLocal: leaveEarlyByComp.get(c.id) ?? null
					})
				}
			).then(() => {
				if (gen === flightGeneration) {
					flightsLoading = false;
					frozenCostOrder = null;
					flightDayProgress.clear();
					routeEvents = [];
				}
			});
		});

		return () => {
			controller.abort();
			if (flightAbortController === controller) {
				flightAbortController = null;
			}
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

	// Filter + sort
	const filteredCompetitions = $derived.by(() => {
		const prefs = preferences.current;
		let result: typeof competitions = locationFilteredCompetitions;

		if (!showClosed) {
			result = result.filter(
				(c) =>
					c.wcif === null ||
					c.wcif.registrationStatus === 'open' ||
					c.wcif.registrationStatus === 'waitlist' ||
					c.wcif.registrationStatus === 'on-the-spot' ||
					c.wcif.registrationStatus === 'not-open-yet'
			);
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
					if (frozenCostOrder) {
						return (
							(frozenCostOrder.get(a.id) ?? Infinity) - (frozenCostOrder.get(b.id) ?? Infinity)
						);
					}
					const costA = getTravelCost(a);
					const costB = getTravelCost(b);
					return costA - costB;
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

	const closedCount = $derived(
		locationFilteredCompetitions.filter((c) => c.wcif?.registrationStatus === 'closed').length
	);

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
		if (!showClosed && closedCount > 0) causes.push(`${closedCount} full/closed`);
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
		if (prefs.allowSameDayReturn) {
			segments.push('SAME-DAY');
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
	const wcifLoaded = $derived(competitions.filter((c) => c.wcif !== null).length);
	const wcifTotal = $derived(competitions.length);
	const nonDriveableCount = $derived(
		locationFilteredCompetitions.filter((c) => {
			const dist = distances.get(c.id);
			return dist === undefined || dist > preferences.current.driveableRadius;
		}).length
	);
	const flightsResolved = $derived(flights.size);
	const flightModeSubtitle = $derived(
		preferences.current.maxDaysBeforeComp === 1
			? 'Checking day-before flights (auto-widens if needed)'
			: `Checking 1–${preferences.current.maxDaysBeforeComp} days before`
	);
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
		flightGeneration++;
		flightsLoading = false;
		frozenCostOrder = null;
		hasSearched = true;
		loading = true;
		error = null;
		flights.clear();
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
			const res = await fetch(`/api/competitions?start=${start}&end=${end}`);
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
			searchGeneration++;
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
							allowSameDayReturn: prefs.allowSameDayReturn,
							arrivalBufferMinutes: prefs.arrivalBufferMinutes,
							departureBufferMinutes: prefs.departureBufferMinutes
						}
					);
					flights.set(compId, result);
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

	async function regenerateCompFlights(compId: string) {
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

		setRefreshStatus(compId, 'flights');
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
					maxStops: prefs.maxStops,
					activeEvents,
					leaveEarlyLocal,
					allowSameDayReturn: prefs.allowSameDayReturn,
					arrivalBufferMinutes: prefs.arrivalBufferMinutes,
					departureBufferMinutes: prefs.departureBufferMinutes
				}
			);
			flights.set(compId, result);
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
			setRefreshStatus(compId, 'done');
		} catch {
			setRefreshStatus(compId, 'error');
		}
		setTimeout(() => setRefreshStatus(compId, null), 2500);
	}

	async function fetchCompReturnFlights(compId: string, returnDate: string) {
		const comp = competitions.find((c) => c.id === compId);
		const prefs = preferences.current;
		if (!comp || !returnDate) return;

		const filtered = filteredFlights.get(compId)?.primary;
		const existing = flights.get(compId);
		const primary = filtered ?? existing?.primary ?? null;

		const destIata =
			primary?.flight.destination ??
			existing?.nearestAirportIata ??
			findNearestAirports(comp.latitude_degrees, comp.longitude_degrees, 1)[0]?.airport.iata ??
			null;
		const homeIata = primary?.flight.origin ?? prefs.homeAirport ?? null;
		if (!destIata || !homeIata) return;

		returnFlightsLoadingCompId = compId;
		try {
			const result = await fetchReturnFlights(
				destIata,
				homeIata,
				returnDate,
				prefs.currency,
				prefs.maxStops
			);
			const base: CompFlightData = existing ?? {
				primary: null,
				cheaperAlt: null,
				cheaperFromAlt: null,
				fallbackUrl: result.fallbackUrl
			};
			flights.set(compId, {
				...base,
				fallbackUrl: base.fallbackUrl ?? result.fallbackUrl,
				returnItineraries: result.flights,
				returnDateUsed: returnDate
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
		flightGeneration++;
		flightsLoading = false;
		frozenCostOrder = null;
		hasSearched = false;
		competitions = [];
		flights.clear();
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
	<div class="relative">
		{#if bookmarks.count > 0}
			<button
				type="button"
				onclick={() => (showSavedTrips = true)}
				class="fixed top-4 right-4 z-40 flex cursor-pointer items-center gap-1.5 rounded-lg border border-airline-slate/40 bg-airline-midnight/80 px-3 py-1.5 font-mono text-[10px] tracking-widest text-airline-slate-light uppercase backdrop-blur transition-colors hover:border-airline-amber/50 hover:text-airline-amber"
			>
				<span class="text-airline-amber" aria-hidden="true">★</span>
				SAVED ({bookmarks.count})
			</button>
		{/if}
		<SearchHero
			{error}
			onSearch={searchCompetitions}
			onOpenSettings={() => (showPreferences = true)}
		/>
	</div>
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
				<div class="flex items-center gap-2">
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
				<label class="group flex cursor-pointer items-center gap-2.5">
					<div class="toggle-track relative">
						<input type="checkbox" bind:checked={showClosed} class="peer sr-only" />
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
						SHOW FULL/CLOSED COMPETITIONS
					</span>
					{#if closedCount > 0 && !showClosed}
						<span
							class="rounded-full bg-airline-slate/40 px-2 py-px font-mono text-[9px] text-airline-slate-light"
						>
							+{closedCount} HIDDEN
						</span>
					{/if}
				</label>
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
				<LoadingProgress label="WCIF RECORDS" current={wcifLoaded} total={wcifTotal} />
			{/if}
			{#if flightsLoading && nonDriveableCount > 0}
				<LoadingProgress
					label="FLIGHT FARES"
					current={Math.min(flightsResolved, nonDriveableCount)}
					total={nonDriveableCount}
					subtitle={flightModeSubtitle}
				/>
				<FlightSearchFeed events={routeEvents} currency={preferences.current.currency} />
				<p class="sr-only" role="status">{fareAnnouncement}</p>
			{/if}

			<!-- Sort + view toggle row -->
			<div class="flex flex-wrap items-center justify-between gap-2">
				<SortControl
					currentSort={sortBy}
					onSort={(s) => (sortBy = s as typeof sortBy)}
					{flightsLoading}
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
		<p role="status" class="mb-6 font-mono text-xs tracking-wider text-airline-slate-light">
			{filteredCompetitions.length} DEPARTURE{filteredCompetitions.length !== 1 ? 'S' : ''} FOUND
		</p>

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
				{filteredFlights}
				{flightsLoading}
				{flightDayProgress}
				{dataFetchedAt}
				onRefresh={refreshCompetition}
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
	refreshStatus={drawerComp ? (refreshStatuses.get(drawerComp.id) ?? null) : null}
/>

<style>
	.toggle-track {
		display: flex;
		align-items: center;
	}
</style>
