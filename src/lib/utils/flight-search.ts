import type { EnrichedCompetition } from '$lib/server/wca/types';
import type { FlightResult, FlightSearchResult, FlightSegmentRef } from '$lib/server/flights/types';
import type { AirportFlight, CompFlightData, FailedAirportProbe } from '$lib/types';
import {
	flightRouteKey,
	loadCachedFlights,
	noteRouteRefreshed,
	type CachedFlights
} from './cached-flights';
import { findNearestAirports } from './airport-lookup';
import { untilAnswered } from './connection.svelte';
import {
	addMinutesToLocal,
	computeEffectiveWindow,
	getMissedEvents,
	getRegistrationStatus
} from './enrich-wcif';
import { serializeSegmentsParam } from './flight-segments';
import { findTopOnScreen, type ScreenRank } from './screen-order';

interface FlightApiResponse extends FlightSearchResult {
	fallbackUrl?: string;
	roundTripFallbackUrl?: string;
	pricingMode?: 'round-trip-total' | 'one-way';
	stale?: boolean;
}

/**
 * Shift a YYYY-MM-DD date by N calendar days. Pure UTC math — parsing as local
 * midnight and serializing via toISOString() would be off by one for every
 * user in a UTC+ timezone (local midnight is the previous UTC day there).
 */
export function shiftDate(dateStr: string, days: number): string {
	const [y, m, d] = dateStr.split('-').map(Number);
	return new Date(Date.UTC(y, m - 1, d + days)).toISOString().split('T')[0];
}

/**
 * Whether a YYYY-MM-DD date is over even in UTC-12, the last time zone to finish it.
 * The browser, home airport and server can be in different zones, so "yesterday" in
 * one of them may still be a day someone can fly on.
 */
export function isDayOverEverywhere(dateStr: string): boolean {
	return dateStr < new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString().split('T')[0];
}

/**
 * Whether a flight lands too late to attend the full competition.
 *
 * Three tiers of precision:
 *   1. WCIF schedule start + parsed arrival time → exact datetime compare.
 *   2. No WCIF, parsed arrival time → date-only compare (arriving on day 1 counts as late).
 *   3. Missing arrival time (scraper couldn't extract it) + known depart date + duration
 *      → estimate the arrival calendar day. Needed because long-haul legs like DEN → WAW
 *      frequently come back from Google Flights with blank departure/arrival times while
 *      still reporting a duration.
 */
export function isFlightLate(
	flight: Pick<FlightResult, 'arrivalTime'> & Partial<Pick<FlightResult, 'duration'>>,
	comp: Pick<EnrichedCompetition, 'start_date' | 'wcif'>,
	daysBefore?: number,
	options?: { activeEvents?: string[]; arrivalBufferMinutes?: number }
): boolean {
	if (flight.arrivalTime) {
		if (comp.wcif) {
			// WCIF times are UTC instants ("…Z"); Google arrival times are naive
			// venue-local strings. computeEffectiveWindow converts schedule start into
			// venue-local wall-clock time before comparing against buffered arrival.
			const win = computeEffectiveWindow(comp, options?.activeEvents);
			if (win.startLocal) {
				const effectiveArrival = addMinutesToLocal(
					flight.arrivalTime,
					options?.arrivalBufferMinutes ?? 0
				);
				return effectiveArrival > win.startLocal;
			}
		}
		return flight.arrivalTime.split('T')[0] >= comp.start_date;
	}

	// Fallback: estimate arrival date from depart date + duration.
	// Anchor the departure at local noon so the calendar-day estimate stays
	// consistent with how comp.start_date is interpreted (a bare local YYYY-MM-DD).
	// Reconstruct the date with local getters — toISOString() would return the UTC
	// calendar day, which differs from local by ±1 near timezone edges.
	if (daysBefore !== undefined && typeof flight.duration === 'number' && flight.duration > 0) {
		const departDate = shiftDate(comp.start_date, -daysBefore);
		const anchor = new Date(departDate + 'T12:00:00');
		anchor.setMinutes(anchor.getMinutes() + flight.duration);
		const y = anchor.getFullYear();
		const m = String(anchor.getMonth() + 1).padStart(2, '0');
		const d = String(anchor.getDate()).padStart(2, '0');
		const estArrivalDate = `${y}-${m}-${d}`;
		return estArrivalDate >= comp.start_date;
	}

	return false;
}

/**
 * Compute the target return date for a competition based on leave-early overrides
 * or same-day return eligibility. Defaults to the day after `comp.end_date`.
 */
export function computeTargetReturnDate(
	comp: Pick<EnrichedCompetition, 'end_date' | 'wcif'>,
	options?: {
		activeEvents?: string[];
		leaveEarlyLocal?: string | null;
		allowSameDayReturn?: boolean;
		departureBufferMinutes?: number;
	}
): string {
	if (options?.leaveEarlyLocal && /^\d{4}-\d{2}-\d{2}/.test(options.leaveEarlyLocal)) {
		return options.leaveEarlyLocal.slice(0, 10);
	}
	if (options?.allowSameDayReturn) {
		const win = computeEffectiveWindow(comp, options.activeEvents);
		if (
			win.endLocal &&
			win.endLocal.startsWith(comp.end_date) &&
			addMinutesToLocal(win.endLocal, options.departureBufferMinutes ?? 120) <=
				`${comp.end_date}T20:30:00`
		) {
			return comp.end_date;
		}
	}
	return shiftDate(comp.end_date, 1);
}

function getScheduleOptions(comp: EnrichedCompetition, options?: FlightSearchOptions) {
	const perComp = options?.getCompOptions?.(comp);
	const activeEvents = perComp?.activeEvents ?? options?.activeEvents;
	const leaveEarlyLocal =
		perComp?.leaveEarlyLocal !== undefined ? perComp.leaveEarlyLocal : options?.leaveEarlyLocal;
	const returnDate = computeTargetReturnDate(comp, {
		activeEvents,
		leaveEarlyLocal,
		allowSameDayReturn: options?.allowSameDayReturn,
		departureBufferMinutes: options?.departureBufferMinutes
	});
	return { activeEvents, returnDate };
}

export interface FlightSearchOptions {
	/** Set by fetchFlightsForCompetitions: answers already in the server's cache. */
	cachedFlights?: CachedFlights<EnrichedCompetition, FlightApiResponse>;
	currency?: string;
	maxStops?: number | null;
	activeEvents?: string[];
	leaveEarlyLocal?: string | null;
	allowSameDayArrival?: boolean;
	allowSameDayReturn?: boolean;
	arrivalBufferMinutes?: number;
	/**
	 * Whether a competition that was already searched gets another turn, because a new search
	 * could choose other flights by now, e.g. after a filter change.
	 */
	shouldChooseAgain?: (comp: EnrichedCompetition, earlier: CompFlightData) => boolean;
	departureBufferMinutes?: number;
	getCompOptions?: (comp: EnrichedCompetition) => {
		activeEvents?: string[];
		leaveEarlyLocal?: string | null;
	};
	/**
	 * True while this competition's WCIF details are still loading, or being checked
	 * again. Until then it waits its turn if it has no details, or old ones that say
	 * closed: it may have reopened.
	 */
	detailsPending?: (comp: EnrichedCompetition) => boolean;
	/** Wait for a lost connection to come back instead of failing. */
	patient?: boolean;
	/** Current screen order, read at every pick so fares load from the top card down. */
	getRank?: () => ScreenRank;
	/**
	 * Turns on first prices: called with a real fare to show until the full search of
	 * that competition ends. Not a result: it can be higher or lower than the final price.
	 */
	onFirstPrice?: (compId: string, fare: AirportFlight) => void;
	/** Accept expired "no flights" answers. Called with the URL that asks for a fresh one. */
	onStale?: (freshUrl: string) => void;
	/** Every competition has been searched. Only checking expired answers again is left. */
	onRecheck?: () => void;
	/**
	 * Read at every pick, so a filter can change while the search runs. Competitions it
	 * rejects are left alone, and the search ends once no other ones remain.
	 */
	isWanted?: (comp: EnrichedCompetition) => boolean;
}

/**
 * Result of probing one origin→destination route:
 *   - `hit`   — scrape succeeded with inventory.
 *   - `empty` — scrape succeeded but found zero flights. Safe to skip this
 *     destination on later day iterations within the same comp (sticky).
 *   - `error` — transient failure (HTTP failure, network, 429, 503). NOT
 *     sticky — the route may recover on a later day or refresh.
 * `empty` and `error` still carry the server's Google Flights deep link so the
 * "Check on Google Flights" fallback can render even when no route returns a
 * flight — that's precisely the case the fallback exists for.
 */
export type FetchFlightResult =
	| { kind: 'hit'; result: AirportFlight; itineraries?: AirportFlight[] }
	| { kind: 'empty'; fallbackUrl: string | null }
	| { kind: 'error'; fallbackUrl: string | null };

/**
 * Per-route progress events for the live search feed. Emitted in order:
 * one `start` immediately before each network call, followed by exactly one
 * terminal event (`hit` | `empty` | `error`) once it resolves. Routes answered
 * from `cachedFlights` make no call and emit nothing.
 */
export interface RouteEvent {
	kind: 'start' | 'hit' | 'empty' | 'error';
	compId: string;
	compName: string;
	origin: string;
	destination: string;
	daysBefore: number;
	/** Cheapest price found — only present on 'hit'. */
	price?: number;
	/** The request got no response at all, e.g. while offline — only present on 'error'. */
	noAnswer?: boolean;
}

export type OnRouteEvent = (e: RouteEvent) => void;

interface RouteContext {
	compId: string;
	compName: string;
}

const MAX_429_RETRIES = 2;
const DEFAULT_RETRY_AFTER_MS = 2000;
const MAX_RETRY_AFTER_MS = 5000;
/** Long enough for a short connection drop to be over. */
const NO_ANSWER_RETRY_MS = 60_000;

function parseRetryAfterMs(headers?: Headers): number {
	const raw = headers?.get?.('Retry-After')?.trim();
	if (!raw) return DEFAULT_RETRY_AFTER_MS;
	const seconds = Number(raw);
	if (Number.isFinite(seconds) && seconds >= 0) {
		return Math.min(MAX_RETRY_AFTER_MS, seconds * 1000);
	}
	const dateMs = Date.parse(raw);
	if (Number.isFinite(dateMs)) {
		return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, dateMs - Date.now()));
	}
	return DEFAULT_RETRY_AFTER_MS;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<boolean> {
	if (signal?.aborted) return Promise.resolve(false);
	if (ms <= 0) return Promise.resolve(true);
	return new Promise<boolean>((resolve) => {
		const onAbort = () => {
			clearTimeout(timer);
			resolve(false);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve(true);
		}, ms);
		signal?.addEventListener('abort', onAbort, { once: true });
	});
}

function isAbortError(err: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true;
	return err instanceof Error && err.name === 'AbortError';
}

type FlightApiFetchOutcome =
	| { ok: true; data: FlightApiResponse }
	| {
			ok: false;
			aborted: boolean;
			fallbackUrl: string | null;
			roundTripFallbackUrl?: string | null;
			noAnswer?: boolean;
	  };

function buildFlightsApiUrl(params: {
	origin: string;
	destination: string;
	departDate: string;
	returnDate?: string;
	outboundDepartDate?: string;
	outboundSegments?: FlightSegmentRef[];
	skipCache?: boolean;
	acceptStale?: boolean;
	currency?: string;
	maxStops?: number | null;
}): string {
	const parts = [
		`origin=${encodeURIComponent(params.origin)}`,
		`destination=${encodeURIComponent(params.destination)}`,
		`departDate=${encodeURIComponent(params.departDate)}`
	];
	if (params.returnDate) {
		parts.push(`returnDate=${encodeURIComponent(params.returnDate)}`);
	}
	if (params.outboundDepartDate) {
		parts.push(`outboundDepartDate=${encodeURIComponent(params.outboundDepartDate)}`);
	}
	if (params.outboundSegments && params.outboundSegments.length > 0) {
		parts.push(
			`outboundSegments=${encodeURIComponent(serializeSegmentsParam(params.outboundSegments))}`
		);
	}
	if (params.skipCache) {
		parts.push('nocache=1');
	} else if (params.acceptStale) {
		parts.push('stale=1');
	}
	const currency = params.currency?.toUpperCase();
	if (currency && currency !== 'USD') {
		parts.push(`currency=${encodeURIComponent(currency)}`);
	}
	if (params.maxStops === 0 || params.maxStops === 1 || params.maxStops === 2) {
		parts.push(`maxStops=${params.maxStops}`);
	}
	return `/api/flights?${parts.join('&')}`;
}

async function fetchFlightsApi(
	url: string,
	signal?: AbortSignal,
	patient?: boolean
): Promise<FlightApiFetchOutcome> {
	if (signal?.aborted) {
		return { ok: false, aborted: true, fallbackUrl: null };
	}
	for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
		if (signal?.aborted) {
			return { ok: false, aborted: true, fallbackUrl: null };
		}
		try {
			const request = async () => {
				// Low priority: browsers allow ~6 connections per host, and slow flight
				// lookups would otherwise hold up the quick WCIF requests behind them.
				const res = await fetch(url, { signal, priority: 'low' });
				// Read here so that a connection lost halfway through is retried too.
				return { res, data: res.ok ? ((await res.json()) as FlightApiResponse) : null };
			};
			const { res, data } = await (patient ? untilAnswered(request, signal) : request());
			if (res.status === 429 && attempt < MAX_429_RETRIES) {
				const delayMs = parseRetryAfterMs(res.headers);
				const slept = await abortableSleep(delayMs, signal);
				if (!slept) {
					return { ok: false, aborted: true, fallbackUrl: null };
				}
				continue;
			}
			if (!data) {
				// 503 SCRAPE_UNAVAILABLE bodies still carry the Google Flights deep
				// link (apiError extra) — keep it so the fallback link can render.
				let body: { fallbackUrl?: string; roundTripFallbackUrl?: string } | null = null;
				try {
					body = await res.json();
				} catch {
					body = null; // non-JSON error body (proxy 502, aborted response)
				}
				if (signal?.aborted) {
					return { ok: false, aborted: true, fallbackUrl: null };
				}
				return {
					ok: false,
					aborted: false,
					fallbackUrl: body?.fallbackUrl ?? null,
					roundTripFallbackUrl: body?.roundTripFallbackUrl ?? null
				};
			}
			if (signal?.aborted) {
				return { ok: false, aborted: true, fallbackUrl: null };
			}
			return { ok: true, data };
		} catch (err) {
			if (isAbortError(err, signal)) {
				return { ok: false, aborted: true, fallbackUrl: null };
			}
			return { ok: false, aborted: false, fallbackUrl: null, noAnswer: true };
		}
	}
	return { ok: false, aborted: false, fallbackUrl: null };
}

/** Read a cached answer the way fetchFlightsApi reads the same response. */
function toOutcome(cached: { status: number; body: FlightApiResponse }): FlightApiFetchOutcome {
	return cached.status === 200
		? { ok: true, data: cached.body }
		: { ok: false, aborted: false, fallbackUrl: cached.body.fallbackUrl ?? null };
}

/**
 * Pick the cheapest itinerary that arrives before the competition starts.
 * Falls back to `flights[0]` (cheapest overall) when no competition context
 * is supplied or when every returned itinerary is late.
 */
function pickBestFlight(
	flights: FlightResult[],
	comp: Pick<EnrichedCompetition, 'start_date' | 'wcif'> | undefined,
	daysBefore: number,
	lateOptions?: { activeEvents?: string[]; arrivalBufferMinutes?: number }
): FlightResult {
	if (!comp) return flights[0];
	const inTime = flights.filter((f) => !isFlightLate(f, comp, daysBefore, lateOptions));
	if (inTime.length === 0) return flights[0];
	return inTime.reduce((best, f) => (f.price < best.price ? f : best), inTime[0]);
}

export async function fetchFlightForAirport(
	homeAirport: string,
	destIata: string,
	departDate: string,
	returnDate: string,
	skipCache = false,
	daysBefore = 1,
	onRouteEvent?: OnRouteEvent,
	ctx?: RouteContext,
	comp?: Pick<EnrichedCompetition, 'start_date' | 'wcif'>,
	signal?: AbortSignal,
	options?: {
		cachedFlights?: FlightSearchOptions['cachedFlights'];
		currency?: string;
		maxStops?: number | null;
		activeEvents?: string[];
		arrivalBufferMinutes?: number;
		patient?: boolean;
		onStale?: FlightSearchOptions['onStale'];
	}
): Promise<FetchFlightResult> {
	if (signal?.aborted) {
		return { kind: 'error', fallbackUrl: null };
	}
	const route = flightRouteKey(homeAirport, destIata, departDate, returnDate);
	const cached = skipCache ? undefined : options?.cachedFlights?.get(route);
	const emit = (e: Omit<RouteEvent, 'compId' | 'compName'>) => {
		if (!onRouteEvent || !ctx || cached) return;
		onRouteEvent({ ...e, compId: ctx.compId, compName: ctx.compName });
	};
	emit({ kind: 'start', origin: homeAirport, destination: destIata, daysBefore });
	const url = buildFlightsApiUrl({
		origin: homeAirport,
		destination: destIata,
		departDate,
		returnDate,
		skipCache,
		acceptStale: Boolean(options?.onStale),
		currency: options?.currency,
		maxStops: options?.maxStops
	});

	const outcome = cached ? toOutcome(cached) : await fetchFlightsApi(url, signal, options?.patient);
	if (skipCache) noteRouteRefreshed(route);
	if (!outcome.ok) {
		if (!outcome.aborted) {
			const { noAnswer } = outcome;
			emit({ kind: 'error', origin: homeAirport, destination: destIata, daysBefore, noAnswer });
		}
		return { kind: 'error', fallbackUrl: outcome.fallbackUrl };
	}

	const { data } = outcome;
	if (data.stale) options?.onStale?.(url.replace('&stale=1', ''));
	if (data.flights.length === 0) {
		emit({ kind: 'empty', origin: homeAirport, destination: destIata, daysBefore });
		return { kind: 'empty', fallbackUrl: data.fallbackUrl ?? null };
	}

	const fallbackUrl = data.fallbackUrl ?? null;
	const itineraries: AirportFlight[] = data.flights.map((flight) => ({
		flight,
		fetchedAt: data.fetchedAt,
		fallbackUrl,
		daysBefore
	}));
	const chosen = pickBestFlight(data.flights, comp, daysBefore, {
		activeEvents: options?.activeEvents,
		arrivalBufferMinutes: options?.arrivalBufferMinutes
	});
	const result = itineraries.find((item) => item.flight === chosen) ?? {
		flight: chosen,
		fetchedAt: data.fetchedAt,
		fallbackUrl,
		daysBefore
	};

	emit({
		kind: 'hit',
		origin: homeAirport,
		destination: destIata,
		daysBefore,
		price: chosen.price
	});
	return {
		kind: 'hit',
		result,
		itineraries
	};
}

const INITIAL_AIRPORT_COUNT = 5;
const MAX_AIRPORT_COUNT = 20;
const MIN_DAYS_BEFORE = 1;
const MAX_DAYS_BEFORE = 7;
const MAX_CONCURRENT_COMPS = 5;
const MAX_RETAINED_ITINERARIES = 12;
const DETAILS_POLL_MS = 500;
/** Leaving this early, nearly every long trip still arrives in time. */
const FIRST_PRICE_DAYS_BEFORE = 3;
/** Cards at the top of the list that get their first and final prices before the rest. */
const TOP_CARDS = 10;
/** Limit below those cards. The other workers go on with full searches, so final prices keep coming. */
const MAX_FIRST_PRICES_BELOW_TOP = 3;
/** Stop asking for first prices after this many lookups in a row failed or found no flights. */
const MAX_FIRST_PRICE_MISSES = 5;
/**
 * The same until the first one works, because failed lookups slow down the server's whole
 * line. 0 turns first prices off.
 */
const MAX_FIRST_PRICE_MISSES_AT_START = 3;
/** How long full searches wait at the start to see if first prices work. */
const FIRST_PRICE_HEAD_START_MS = 3000;
const HEAD_START_POLL_MS = 50;
/** Longer than any normal wait in line. After it the search goes on without the first price. */
const MAX_FIRST_PRICE_WAIT_MS = 30_000;
/** A full search this fast didn't need Google, so a first price would only hold it up. */
const CACHED_SEARCH_MS = 3000;
const MAX_COMPS_PER_DRAW = 24;

/** Days before the competition to search, given the user's "days before" setting. */
function getSearchDays(maxDaysBeforeComp: number, allowSameDayArrival?: boolean) {
	const userMax = Math.max(
		MIN_DAYS_BEFORE,
		Math.min(MAX_DAYS_BEFORE, Math.floor(maxDaysBeforeComp))
	);
	return {
		userMax,
		startDay: allowSameDayArrival ? 0 : MIN_DAYS_BEFORE,
		// One day means "the day before, or earlier only if that lands too late".
		maxDay: userMax === MIN_DAYS_BEFORE ? MAX_DAYS_BEFORE : userMax
	};
}

interface DayResult {
	daysBefore: number;
	primary: AirportFlight;
	cheaperAlt: AirportFlight | null;
	nearestAirportIata?: string;
	itineraries: AirportFlight[];
}

/**
 * Run the chunked airport-fan-out for a single departure date. Mirrors the
 * original single-day search semantics: picks the nearest airport that has
 * availability as the primary, and surfaces a cheaper-but-farther option if
 * one exists within the same successful chunk.
 */
async function searchSingleDay(
	allNearby: ReturnType<typeof findNearestAirports>,
	homeAirport: string,
	departDate: string,
	returnDate: string,
	daysBefore: number,
	skipCache: boolean,
	// Destinations the caller has proven empty on prior day searches within this
	// comp. We skip them before even issuing a request. Populated by this call
	// when a multi-day pre-comp search (daysBefore >= MIN_DAYS_BEFORE and
	// departDate !== returnDate) returns empty — we never record noInventory
	// for same-day probes (daysBefore === 0 or departDate === returnDate) since
	// many routes lack same-day round-trips or operate only on certain days.
	noInventory?: Set<string>,
	onRouteEvent?: OnRouteEvent,
	ctx?: RouteContext,
	comp?: Pick<EnrichedCompetition, 'start_date' | 'wcif'>,
	signal?: AbortSignal,
	options?: {
		cachedFlights?: FlightSearchOptions['cachedFlights'];
		currency?: string;
		maxStops?: number | null;
		activeEvents?: string[];
		arrivalBufferMinutes?: number;
		patient?: boolean;
		onStale?: FlightSearchOptions['onStale'];
	}
): Promise<{
	dayResult: DayResult | null;
	fallbackUrl: string | null;
	failedProbes: FailedAirportProbe[];
}> {
	let searched = 0;
	const rawResults: AirportFlight[] = [];
	const dayItineraries: AirportFlight[] = [];
	const failedProbes: FailedAirportProbe[] = [];
	let fallbackUrl: string | null = null;
	let chunksSinceFirstHit = 0;
	const canRecordNoInventory = daysBefore >= MIN_DAYS_BEFORE && departDate !== returnDate;

	while (searched < allNearby.length) {
		if (signal?.aborted) break;
		const chunk = allNearby
			.slice(searched, searched + INITIAL_AIRPORT_COUNT)
			.filter((a) => !noInventory?.has(a.airport.iata));
		searched += INITIAL_AIRPORT_COUNT;
		if (chunk.length === 0) continue;

		const results = await Promise.all(
			chunk.map((a) =>
				fetchFlightForAirport(
					homeAirport,
					a.airport.iata,
					departDate,
					returnDate,
					skipCache,
					daysBefore,
					onRouteEvent,
					ctx,
					comp,
					signal,
					options
				)
			)
		);
		if (signal?.aborted) break;
		for (let i = 0; i < results.length; i++) {
			const r = results[i];
			if (r.kind === 'empty') {
				if (canRecordNoInventory) {
					noInventory?.add(chunk[i].airport.iata);
				}
				if (!fallbackUrl) fallbackUrl = r.fallbackUrl;
			} else if (r.kind === 'error') {
				// Transient — do NOT mark the destination as no-inventory, keep deep
				// link, and record the failed probe so the UI can warn & ask to refresh.
				failedProbes.push({
					origin: homeAirport,
					destination: chunk[i].airport.iata,
					fallbackUrl: r.fallbackUrl,
					daysBefore: [daysBefore]
				});
				if (!fallbackUrl) fallbackUrl = r.fallbackUrl;
			} else {
				rawResults.push(r.result);
				dayItineraries.push(...(r.itineraries ?? [r.result]));
				if (!fallbackUrl) fallbackUrl = r.result.fallbackUrl;
			}
		}

		if (rawResults.length > 0) chunksSinceFirstHit++;

		// Stop conditions:
		//   - 2+ distinct destinations in hand → enough material for primary +
		//     cheaperAlt selection; more chunks would be pure latency.
		//   - We've probed one extra chunk past the first hit → bail out even if
		//     we still only have one destination (e.g. only one hub exists within
		//     range). Probing one extra chunk is the key fix for cases like Cape
		//     May where the nearest commercial airport is small and overpriced
		//     (SBY) but a real hub (PHL) sits one chunk away.
		const distinctDestinations = new Set(rawResults.map((r) => r.flight.destination)).size;
		if (distinctDestinations >= 2) break;
		if (chunksSinceFirstHit >= 2) break;
	}

	if (signal?.aborted) {
		return { dayResult: null, fallbackUrl: null, failedProbes: [] };
	}

	if (rawResults.length === 0) {
		return { dayResult: null, fallbackUrl, failedProbes };
	}

	const primary = rawResults[0];

	let cheaperAlt: AirportFlight | null = null;
	const cheaperFarther = rawResults
		.slice(1)
		.filter(
			(r) =>
				r.flight.price < primary.flight.price && r.flight.destination !== primary.flight.destination
		)
		.sort((a, b) => a.flight.price - b.flight.price)[0];
	if (cheaperFarther) {
		cheaperAlt = cheaperFarther;
	}

	const nearestIata = allNearby[0]?.airport.iata;
	const nearestAirportIata =
		nearestIata && nearestIata !== primary.flight.destination ? nearestIata : undefined;

	return {
		dayResult: { daysBefore, primary, cheaperAlt, nearestAirportIata, itineraries: dayItineraries },
		fallbackUrl,
		failedProbes
	};
}

function itineraryKey(item: AirportFlight): string {
	const f = item.flight;
	return `${item.daysBefore}|${f.origin}|${f.destination}|${f.departureTime}|${f.arrivalTime}|${f.airline}|${f.stops}|${f.price}`;
}

interface OriginDayResult extends DayResult {
	origin: string;
}

export async function searchFlightsForComp(
	comp: EnrichedCompetition,
	homeAirports: string[],
	maxDaysBeforeComp = MIN_DAYS_BEFORE,
	skipCache = false,
	onDayProgress?: (daysCompleted: number, totalDays: number) => void,
	onRouteEvent?: OnRouteEvent,
	signal?: AbortSignal,
	options?: FlightSearchOptions
): Promise<CompFlightData> {
	const ctx: RouteContext = {
		compId: comp.id,
		compName: comp.short_display_name || comp.short_name || comp.name
	};
	// Wait first: the comp's details can change meanwhile, and with them the return date.
	if (!skipCache) await options?.cachedFlights?.ready(comp);
	const { activeEvents, returnDate } = getScheduleOptions(comp, options);
	const currency = options?.currency?.toUpperCase() || 'USD';

	if (homeAirports.length === 0 || signal?.aborted) {
		return {
			primary: null,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: null,
			itineraries: [],
			returnDateUsed: returnDate,
			currency
		};
	}

	const { userMax, startDay, maxDay } = getSearchDays(
		maxDaysBeforeComp,
		options?.allowSameDayArrival
	);
	const lateOptions = {
		activeEvents,
		arrivalBufferMinutes: options?.arrivalBufferMinutes
	};
	const daySearchOptions = {
		cachedFlights: options?.cachedFlights,
		currency,
		maxStops: options?.maxStops,
		activeEvents,
		arrivalBufferMinutes: options?.arrivalBufferMinutes,
		patient: options?.patient,
		onStale: options?.onStale
	};

	// Per-origin config. Each origin gets its own allNearby (excluding itself so
	// we don't search DEN→DEN) and its own noInventory set (a route proven empty
	// from JFK is NOT empty from EWR). noInventory is skipped when skipCache=true
	// so the per-card refresh path always re-probes every destination.
	const originConfigs = homeAirports.map((origin) => ({
		origin,
		allNearby: findNearestAirports(
			comp.latitude_degrees,
			comp.longitude_degrees,
			MAX_AIRPORT_COUNT
		).filter((a) => a.airport.iata !== origin),
		noInventory: skipCache ? undefined : new Set<string>()
	}));

	// Details can arrive meanwhile. This is what the search started with.
	const { start_date, wcif } = comp;
	const allResults: OriginDayResult[] = [];
	const allFailedProbes: FailedAirportProbe[] = [];
	let globalFallbackUrl: string | null = null;
	const recordFallback = (url: string | null) => {
		if (!globalFallbackUrl && url) globalFallbackUrl = url;
	};

	const buildFailedAirports = (succeededRoutes?: Set<string>): FailedAirportProbe[] => {
		const byRoute = new Map<string, FailedAirportProbe>();
		for (const p of allFailedProbes) {
			const key = `${p.origin}:${p.destination}`;
			if (succeededRoutes?.has(key)) continue;
			const existing = byRoute.get(key);
			if (!existing) {
				byRoute.set(key, {
					...p,
					daysBefore: p.daysBefore ? [...p.daysBefore] : undefined
				});
			} else {
				if (!existing.fallbackUrl && p.fallbackUrl) {
					existing.fallbackUrl = p.fallbackUrl;
				}
				if (p.daysBefore) {
					const merged = new Set([...(existing.daysBefore ?? []), ...p.daysBefore]);
					existing.daysBefore = Array.from(merged).sort((a, b) => a - b);
				}
			}
		}
		return Array.from(byRoute.values());
	};

	// The slider has two modes.
	// userMax === 1 → "default with safety net": prefer a day-before flight when one
	// arrives in time (even if an earlier departure would be cheaper), but widen
	// beyond 1 day up to the hard ceiling if day-1 would land during the comp.
	// userMax >= 2 → "find the cheapest in my window": search every day 1..userMax
	// and pick the cheapest in-time flight. Do not widen beyond userMax.
	//
	// Loop structure: day-outer, origin-inner — both sequential. Each day iterates
	// origins one at a time, and each origin's searchSingleDay already fans out to
	// 5 airports in parallel. Parallelising origins or days on top of that would
	// burst `origins * days * 5` concurrent requests per comp into the queue and
	// cascade 429s at weekend scale (the same hang bug we fixed for days alone).
	const totalProgressDays = userMax - startDay + 1;
	// onDayProgress is only meaningful in mode B: mode A early-exits as soon as the
	// first in-time day is found, so its progress ceiling isn't known up front.
	const emitProgress = onDayProgress && userMax >= 2;
	// Every day is over. One lookup still gets the card its Google Flights link.
	if (isDayOverEverywhere(shiftDate(comp.start_date, -startDay))) {
		originConfigs.splice(1);
		originConfigs[0].allNearby.splice(1);
	}
	for (let daysBefore = startDay; daysBefore <= maxDay; daysBefore++) {
		if (signal?.aborted) break;
		// No flights are left on a day that is over, nor on the days before it.
		if (daysBefore > startDay && isDayOverEverywhere(shiftDate(comp.start_date, -daysBefore))) {
			if (emitProgress) onDayProgress(totalProgressDays, totalProgressDays);
			break;
		}
		const thisDayResults: OriginDayResult[] = [];
		for (const cfg of originConfigs) {
			if (signal?.aborted) break;
			const { dayResult, fallbackUrl, failedProbes } = await searchSingleDay(
				cfg.allNearby,
				cfg.origin,
				shiftDate(comp.start_date, -daysBefore),
				returnDate,
				daysBefore,
				skipCache,
				cfg.noInventory,
				onRouteEvent,
				ctx,
				comp,
				signal,
				daySearchOptions
			);
			if (signal?.aborted) break;
			recordFallback(fallbackUrl);
			if (failedProbes.length > 0) allFailedProbes.push(...failedProbes);
			if (dayResult) thisDayResults.push({ ...dayResult, origin: cfg.origin });
		}
		if (signal?.aborted) break;
		allResults.push(...thisDayResults);

		if (userMax === MIN_DAYS_BEFORE) {
			// Mode A: stop as soon as the PRIMARY HOME has an in-time flight on this
			// day. Checking only the primary (not "any origin") matters when a user
			// has secondaries — without it, a secondary's in-time day-1 short-circuits
			// the loop and the primary never gets a chance to widen, leaving us
			// displaying a late primary or a non-primary in-time. Both are wrong:
			// users picked their primary home for a reason, and the algorithm should
			// give it the chance to find a non-late option before falling back.
			const primaryInTime = thisDayResults.some(
				(r) =>
					r.origin === homeAirports[0] &&
					!isFlightLate(r.primary.flight, comp, r.daysBefore, lateOptions)
			);
			if (primaryInTime) break;
			// Mode A day-1 guard: if NO origin produced any result through day 1
			// (server error, empty scrape, failure cache across the board), do NOT widen
			// — otherwise a stale day-2 success cache would pop up as "LEAVES 2 DAYS
			// BEFORE" even though the user has the slider at 1. (When allowSameDayArrival
			// is enabled, day 0 empty still gets a chance on day 1 before bailing.)
			if (daysBefore === MIN_DAYS_BEFORE && allResults.length === 0) break;
		}

		if (emitProgress) onDayProgress(daysBefore - startDay + 1, totalProgressDays);
	}

	if (signal?.aborted) {
		return {
			primary: null,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: null,
			itineraries: [],
			returnDateUsed: returnDate,
			currency
		};
	}

	if (allResults.length === 0) {
		const failedAirports = buildFailedAirports();
		return {
			primary: null,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: globalFallbackUrl,
			...(failedAirports.length > 0 ? { failedAirports } : {}),
			decidingArrivals: {},
			itineraries: [],
			returnDateUsed: returnDate,
			currency
		};
	}

	// Primary selection: ALWAYS prefer the user's PRIMARY home airport
	// (homeAirports[0]) when it returned anything — even if a secondary is
	// cheaper or arrives in-time when the primary doesn't. Users pick a primary
	// home for reasons that aren't captured in price or arrival time alone
	// (proximity, parking, baggage check-in, loyalty, the kid's nap schedule),
	// and surfacing a "different airport" in the primary slot quietly overrides
	// that preference. The allowPartial toggle in the comp list controls whether
	// late primaries are hidden — that's the place to express "I'd rather miss
	// the comp than fly out of PVU."
	//
	// Tiebreakers, in order:
	//   1. Primary home, in-time → cheapest
	//   2. Primary home, late → cheapest (still primary; allowPartial decides visibility)
	//   3. Any origin, in-time → cheapest (only if primary returned nothing at all)
	//   4. Any origin, late → cheapest (last resort)
	// Mode A breaks on the first day with in-time results so the in-time pool is
	// all from the same daysBefore — picking cheapest within a tier preserves
	// mode A's "latest departure that still arrives in time" guarantee too.
	const primaryHome = homeAirports[0];
	const inTime = allResults.filter(
		(r) => !isFlightLate(r.primary.flight, comp, r.daysBefore, lateOptions)
	);
	const byPrimaryPrice = (a: OriginDayResult, b: OriginDayResult) =>
		a.primary.flight.price - b.primary.flight.price;
	const fromPrimary = (pool: OriginDayResult[]) => pool.filter((r) => r.origin === primaryHome);

	const primaryInTime = fromPrimary(inTime);
	const primaryAny = fromPrimary(allResults);
	const pool =
		primaryInTime.length > 0
			? primaryInTime
			: primaryAny.length > 0
				? primaryAny
				: inTime.length > 0
					? inTime
					: allResults;
	const chosen = [...pool].sort(byPrimaryPrice)[0];

	// Two purpose-built alt slots, each surfacing a different shopping decision.
	// Both flatten the same candidate pool (every primary + every cheaperAlt
	// across day×origin results), then filter on disjoint criteria:
	//   - cheaperAlt: different DESTINATION → "fly into a smaller nearby airport"
	//   - cheaperFromAlt: same destination, different ORIGIN → "depart from your
	//     secondary home". Origin differing from chosen primary is equivalent to
	//     "from a secondary" because chosen primary is anchored on homeAirports[0]
	//     whenever the primary home returned anything.
	const primaryOrigin = chosen.primary.flight.origin;
	const primaryDest = chosen.primary.flight.destination;
	const altCandidates: AirportFlight[] = [];
	const deduped = new Map<string, AirportFlight>();
	for (const r of allResults) {
		altCandidates.push(r.primary);
		if (r.cheaperAlt) altCandidates.push(r.cheaperAlt);
		for (const item of r.itineraries) {
			const key = itineraryKey(item);
			if (!deduped.has(key)) {
				deduped.set(key, item);
			}
		}
	}
	const sortedItineraries = Array.from(deduped.values()).sort(
		(a, b) => a.flight.price - b.flight.price
	);
	let itineraries = sortedItineraries.slice(0, MAX_RETAINED_ITINERARIES);
	const chosenPrimaryKey = itineraryKey(chosen.primary);
	if (!itineraries.some((item) => itineraryKey(item) === chosenPrimaryKey)) {
		itineraries = [
			...sortedItineraries.slice(0, MAX_RETAINED_ITINERARIES - 1),
			chosen.primary
		].sort((a, b) => a.flight.price - b.flight.price);
	}

	const cheaperAlt =
		altCandidates
			.filter(
				(f) =>
					f !== chosen.primary &&
					f.flight.destination !== primaryDest &&
					f.flight.price < chosen.primary.flight.price
			)
			.sort((a, b) => a.flight.price - b.flight.price)[0] ?? null;
	const cheaperFromAlt =
		altCandidates
			.filter(
				(f) =>
					f !== chosen.primary &&
					f.flight.destination === primaryDest &&
					f.flight.origin !== primaryOrigin &&
					f.flight.price < chosen.primary.flight.price
			)
			.sort((a, b) => a.flight.price - b.flight.price)[0] ?? null;

	const succeededRoutes = new Set<string>();
	for (const item of deduped.values()) {
		succeededRoutes.add(`${item.flight.origin}:${item.flight.destination}`);
	}
	const failedAirports = buildFailedAirports(succeededRoutes);

	return {
		primary: chosen.primary,
		cheaperAlt,
		cheaperFromAlt,
		fallbackUrl: chosen.primary.fallbackUrl ?? globalFallbackUrl,
		nearestAirportIata: chosen.nearestAirportIata,
		...(failedAirports.length > 0 ? { failedAirports } : {}),
		decidingArrivals: findDecidingArrivals(allResults, (arrivalTime) =>
			isFlightLate({ arrivalTime }, { start_date, wcif }, undefined, lateOptions)
		),
		itineraries,
		returnDateUsed: returnDate,
		currency
	};
}

/**
 * The two arrivals either side of the cut-off for being late. While both stay on their side,
 * the choice stays the same. On each route and day the cheapest flight in time is picked, so
 * a flight doesn't matter here if a cheaper one lands as early.
 */
function findDecidingArrivals(
	results: OriginDayResult[],
	isLate: (arrivalTime: string) => boolean
): NonNullable<CompFlightData['decidingArrivals']> {
	const earliestOnRoute = new Map<string, string>();
	const arrivals: string[] = [];
	for (const { flight, daysBefore } of results.flatMap((r) => r.itineraries)) {
		const route = `${daysBefore}|${flight.origin}|${flight.destination}`;
		const { arrivalTime } = flight;
		if (!arrivalTime || arrivalTime >= (earliestOnRoute.get(route) ?? '~')) continue;
		earliestOnRoute.set(route, arrivalTime);
		arrivals.push(arrivalTime);
	}
	arrivals.sort();
	const firstLate = arrivals.findIndex(isLate);
	if (firstLate === -1) return { inTime: arrivals.at(-1) };
	return { inTime: arrivals[firstLate - 1], late: arrivals[firstLate] };
}

interface FirstPrice {
	fare: AirportFlight | null;
	/** The lookup failed or found no flights at all. */
	missed?: boolean;
	noAnswer?: boolean;
}

/**
 * A first price from one lookup for all homes and the nearest airports together, by the
 * usual rule: nearest airport with an in-time fare, from the primary home if it has one.
 * Moves on to the next airports only when the page is empty. Google leaves airports off a
 * combined page even when they have flights, so a missing one proves nothing.
 */
async function findFirstPrice(
	comp: EnrichedCompetition,
	homeAirports: string[],
	maxDaysBeforeComp: number,
	signal: AbortSignal | undefined,
	options: FlightSearchOptions
): Promise<FirstPrice> {
	let daysBefore = Math.min(FIRST_PRICE_DAYS_BEFORE, Math.floor(maxDaysBeforeComp));
	while (isDayOverEverywhere(shiftDate(comp.start_date, -daysBefore))) daysBefore--;
	if (daysBefore < MIN_DAYS_BEFORE) return { fare: null };

	const perComp = options.getCompOptions?.(comp);
	const activeEvents = perComp?.activeEvents ?? options.activeEvents;
	const lateOptions = { activeEvents, arrivalBufferMinutes: options.arrivalBufferMinutes };
	const airports = findNearestAirports(
		comp.latitude_degrees,
		comp.longitude_degrees,
		MAX_AIRPORT_COUNT
	)
		.map((a) => a.airport.iata)
		.filter((iata) => !homeAirports.includes(iata));

	for (let i = 0; i < airports.length; i += INITIAL_AIRPORT_COUNT) {
		const chunk = airports.slice(i, i + INITIAL_AIRPORT_COUNT);
		const url = buildFlightsApiUrl({
			origin: homeAirports.join(','),
			destination: chunk.join(','),
			departDate: shiftDate(comp.start_date, -daysBefore),
			returnDate: computeTargetReturnDate(comp, { ...options, ...perComp, activeEvents }),
			currency: options.currency
		});
		const outcome = await fetchFlightsApi(url, signal, options.patient);
		if (!outcome.ok) return { fare: null, missed: true, noAnswer: outcome.noAnswer };

		const { flights, fetchedAt, fallbackUrl = null } = outcome.data;
		if (flights.length === 0) continue;
		for (const origin of homeAirports) {
			for (const destination of chunk) {
				// Flights come cheapest first.
				const flight = flights.find(
					(f) =>
						f.origin === origin &&
						f.destination === destination &&
						f.stops <= (options.maxStops ?? Infinity) &&
						!isFlightLate(f, comp, daysBefore, lateOptions)
				);
				if (flight) return { fare: { flight, fetchedAt, fallbackUrl, daysBefore } };
			}
		}
		return { fare: null };
	}
	return { fare: null, missed: true };
}

/**
 * Re-probe ONLY the failed route(s) for a competition (sequentially with skipCache=true)
 * and merge recovered itineraries into `existing` without wiping already-loaded routes.
 */
export async function retryFailedAirportsForComp(
	comp: EnrichedCompetition,
	existing: CompFlightData,
	homeAirports: string[],
	options?: FlightSearchOptions & {
		probes?: FailedAirportProbe[];
		signal?: AbortSignal;
	}
): Promise<CompFlightData> {
	const probesToRetry = options?.probes ?? existing.failedAirports ?? [];
	if (probesToRetry.length === 0 || options?.signal?.aborted) return existing;

	const perComp = options?.getCompOptions?.(comp);
	const activeEvents = perComp?.activeEvents ?? options?.activeEvents;
	const leaveEarlyLocal =
		perComp?.leaveEarlyLocal !== undefined ? perComp.leaveEarlyLocal : options?.leaveEarlyLocal;
	const currency = existing.currency || options?.currency?.toUpperCase() || 'USD';
	const returnDate =
		existing.returnDateUsed ||
		computeTargetReturnDate(comp, {
			activeEvents,
			leaveEarlyLocal,
			allowSameDayReturn: options?.allowSameDayReturn,
			departureBufferMinutes: options?.departureBufferMinutes
		});

	const lateOptions = {
		activeEvents,
		arrivalBufferMinutes: options?.arrivalBufferMinutes
	};
	const fetchOptions = {
		currency,
		maxStops: options?.maxStops,
		activeEvents,
		arrivalBufferMinutes: options?.arrivalBufferMinutes
	};

	const recoveredItineraries: AirportFlight[] = [];
	const succeededRoutes = new Set<string>();
	const retriedKeys = new Set<string>();
	const stillFailedByRoute = new Map<string, FailedAirportProbe>();

	// Probe each failed route sequentially so we never burst Google Flights and re-trigger verification
	for (const probe of probesToRetry) {
		if (options?.signal?.aborted) return existing;
		const routeKey = `${probe.origin}:${probe.destination}`;
		retriedKeys.add(routeKey);
		const days =
			probe.daysBefore && probe.daysBefore.length > 0 ? probe.daysBefore : [MIN_DAYS_BEFORE];

		for (const daysBefore of days) {
			if (options?.signal?.aborted) return existing;
			const departDate = shiftDate(comp.start_date, -daysBefore);
			if (isDayOverEverywhere(departDate)) continue;
			const res = await fetchFlightForAirport(
				probe.origin,
				probe.destination,
				departDate,
				returnDate,
				true,
				daysBefore,
				undefined,
				undefined,
				comp,
				options?.signal,
				fetchOptions
			);
			if (options?.signal?.aborted) return existing;
			if (res.kind === 'hit') {
				succeededRoutes.add(routeKey);
				recoveredItineraries.push(...(res.itineraries ?? [res.result]));
			} else if (res.kind === 'error') {
				const prev = stillFailedByRoute.get(routeKey);
				if (!prev) {
					stillFailedByRoute.set(routeKey, {
						origin: probe.origin,
						destination: probe.destination,
						fallbackUrl: res.fallbackUrl ?? probe.fallbackUrl,
						daysBefore: [daysBefore]
					});
				} else {
					if (!prev.fallbackUrl && res.fallbackUrl) prev.fallbackUrl = res.fallbackUrl;
					prev.daysBefore = Array.from(new Set([...(prev.daysBefore ?? []), daysBefore])).sort(
						(a, b) => a - b
					);
				}
			}
		}
	}

	const deduped = new Map<string, AirportFlight>();
	const existingItems = [
		...(existing.itineraries ?? []),
		existing.primary,
		existing.cheaperAlt,
		existing.cheaperFromAlt
	].filter((x): x is AirportFlight => Boolean(x));

	for (const item of [...existingItems, ...recoveredItineraries]) {
		const key = itineraryKey(item);
		if (!deduped.has(key)) deduped.set(key, item);
	}
	const allItems = Array.from(deduped.values());

	const allNearby = findNearestAirports(
		comp.latitude_degrees,
		comp.longitude_degrees,
		MAX_AIRPORT_COUNT
	);
	const destRank = new Map<string, number>();
	allNearby.forEach((a, idx) => destRank.set(a.airport.iata, idx));

	const primaryHome = homeAirports[0] ?? null;
	const itemTier = (item: AirportFlight): number => {
		const isPrimHome = !primaryHome || item.flight.origin === primaryHome;
		const late = isFlightLate(item.flight, comp, item.daysBefore, lateOptions);
		if (isPrimHome && !late) return 0;
		if (isPrimHome && late) return 1;
		if (!isPrimHome && !late) return 2;
		return 3;
	};

	const bestTier = allItems.reduce((min, item) => Math.min(min, itemTier(item)), Infinity);
	const bestPool = allItems.filter((item) => itemTier(item) === bestTier);
	bestPool.sort((a, b) => {
		const rankA = destRank.get(a.flight.destination) ?? Infinity;
		const rankB = destRank.get(b.flight.destination) ?? Infinity;
		if (rankA !== rankB) return rankA - rankB;
		return a.flight.price - b.flight.price;
	});
	const nextPrimary = bestPool[0] ?? null;

	let cheaperAlt: AirportFlight | null = null;
	let cheaperFromAlt: AirportFlight | null = null;
	let nearestAirportIata: string | undefined;

	if (nextPrimary) {
		const primDest = nextPrimary.flight.destination;
		const primOrig = nextPrimary.flight.origin;
		const primPrice = nextPrimary.flight.price;

		cheaperAlt =
			allItems
				.filter(
					(f) =>
						f !== nextPrimary && f.flight.destination !== primDest && f.flight.price < primPrice
				)
				.sort((a, b) => a.flight.price - b.flight.price)[0] ?? null;

		cheaperFromAlt =
			allItems
				.filter(
					(f) =>
						f !== nextPrimary &&
						f.flight.destination === primDest &&
						f.flight.origin !== primOrig &&
						f.flight.price < primPrice
				)
				.sort((a, b) => a.flight.price - b.flight.price)[0] ?? null;

		const nearestEligible = allNearby.find((a) => a.airport.iata !== primOrig)?.airport.iata;
		if (nearestEligible && nearestEligible !== primDest) {
			nearestAirportIata = nearestEligible;
		}
	}

	const sortedItineraries = [...allItems].sort((a, b) => a.flight.price - b.flight.price);
	let itineraries = sortedItineraries.slice(0, MAX_RETAINED_ITINERARIES);
	if (nextPrimary) {
		const nextPrimKey = itineraryKey(nextPrimary);
		if (!itineraries.some((item) => itineraryKey(item) === nextPrimKey)) {
			itineraries = [...sortedItineraries.slice(0, MAX_RETAINED_ITINERARIES - 1), nextPrimary].sort(
				(a, b) => a.flight.price - b.flight.price
			);
		}
	}

	const untouchedFailed = (existing.failedAirports ?? []).filter(
		(p) => !retriedKeys.has(`${p.origin}:${p.destination}`)
	);
	const remainingFailed = [
		...untouchedFailed,
		...Array.from(stillFailedByRoute.entries())
			.filter(([routeKey]) => !succeededRoutes.has(routeKey))
			.map(([, probe]) => probe)
	];

	return {
		...existing,
		primary: nextPrimary,
		cheaperAlt,
		cheaperFromAlt,
		fallbackUrl: nextPrimary?.fallbackUrl ?? existing.fallbackUrl,
		nearestAirportIata,
		failedAirports: remainingFailed.length > 0 ? remainingFailed : undefined,
		itineraries,
		returnDateUsed: returnDate,
		currency
	};
}

/**
 * Filter retained itineraries by client-side price, stop count, event schedule,
 * arrival buffer, and primary home preference, returning updated primary/alt slots
 * along with lateness and missed Round 1 event IDs.
 */
export function selectFilteredFlight(
	data: CompFlightData,
	comp: Pick<EnrichedCompetition, 'start_date' | 'wcif'>,
	filters: {
		maxPrice?: number | null;
		maxStops?: number | null;
		activeEvents?: string[];
		arrivalBufferMinutes?: number;
		primaryHome?: string | null;
	}
): {
	primary: AirportFlight | null;
	cheaperAlt: AirportFlight | null;
	cheaperFromAlt: AirportFlight | null;
	isLate: boolean;
	missedEvents: string[];
} {
	const pool =
		data.itineraries ??
		[data.primary, data.cheaperAlt, data.cheaperFromAlt].filter((f): f is AirportFlight =>
			Boolean(f)
		);

	const filtered = pool.filter((item) => {
		if (
			filters.maxPrice !== null &&
			filters.maxPrice !== undefined &&
			item.flight.price > filters.maxPrice
		) {
			return false;
		}
		if (
			filters.maxStops !== null &&
			filters.maxStops !== undefined &&
			item.flight.stops > filters.maxStops
		) {
			return false;
		}
		return true;
	});

	if (filtered.length === 0) {
		return {
			primary: null,
			cheaperAlt: null,
			cheaperFromAlt: null,
			isLate: false,
			missedEvents: []
		};
	}

	const lateOptions = {
		activeEvents: filters.activeEvents,
		arrivalBufferMinutes: filters.arrivalBufferMinutes
	};
	const inTime = filtered.filter((f) => !isFlightLate(f.flight, comp, f.daysBefore, lateOptions));
	const primaryHome = filters.primaryHome ?? null;
	const fromHome = (list: AirportFlight[]) =>
		primaryHome ? list.filter((f) => f.flight.origin === primaryHome) : [];

	const homeInTime = fromHome(inTime);
	const homeAny = fromHome(filtered);
	const primaryPool =
		homeInTime.length > 0
			? homeInTime
			: homeAny.length > 0
				? homeAny
				: inTime.length > 0
					? inTime
					: filtered;

	const primaryDest = data.primary?.flight.destination ?? null;
	const destMatched = primaryDest
		? primaryPool.filter((f) => f.flight.destination === primaryDest)
		: [];
	const selectionPool = destMatched.length > 0 ? destMatched : primaryPool;
	const primary = [...selectionPool].sort((a, b) => a.flight.price - b.flight.price)[0];

	const cheaperAlt =
		filtered
			.filter(
				(f) =>
					f !== primary &&
					f.flight.destination !== primary.flight.destination &&
					f.flight.price < primary.flight.price
			)
			.sort((a, b) => a.flight.price - b.flight.price)[0] ?? null;

	const cheaperFromAlt =
		filtered
			.filter(
				(f) =>
					f !== primary &&
					f.flight.destination === primary.flight.destination &&
					f.flight.origin !== primary.flight.origin &&
					f.flight.price < primary.flight.price
			)
			.sort((a, b) => a.flight.price - b.flight.price)[0] ?? null;

	const isLate = isFlightLate(primary.flight, comp, primary.daysBefore, lateOptions);
	const missedEvents = primary.flight.arrivalTime
		? getMissedEvents(
				primary.flight.arrivalTime,
				comp,
				filters.activeEvents,
				filters.arrivalBufferMinutes ?? 0
			)
		: [];

	return {
		primary,
		cheaperAlt,
		cheaperFromAlt,
		isLate,
		missedEvents
	};
}

function findMatchingSegments(
	candidates: FlightResult[],
	target: FlightResult
): FlightSegmentRef[] | null {
	const exact = candidates.find(
		(f) =>
			f.segments &&
			f.segments.length > 0 &&
			f.origin === target.origin &&
			f.destination === target.destination &&
			f.departureTime === target.departureTime &&
			f.arrivalTime === target.arrivalTime &&
			f.airline === target.airline &&
			f.stops === target.stops
	);
	if (exact?.segments) return exact.segments;

	const relaxed = candidates.find(
		(f) =>
			f.segments &&
			f.segments.length > 0 &&
			f.origin === target.origin &&
			f.destination === target.destination &&
			f.departureTime === target.departureTime &&
			f.airline === target.airline
	);
	return relaxed?.segments ?? null;
}

/**
 * Re-fetch a round-trip outbound search to hydrate missing segment flight numbers on legacy cached flights.
 */
export async function resolveOutboundSegments(
	targetFlight: FlightResult,
	outboundDepartDate: string,
	roundTripReturnDate: string,
	currency = 'USD',
	maxStops?: number | null,
	signal?: AbortSignal
): Promise<{ segments: FlightSegmentRef[] | null; refreshedFlights: FlightResult[] }> {
	if (targetFlight.segments && targetFlight.segments.length > 0) {
		return { segments: targetFlight.segments, refreshedFlights: [] };
	}
	const url = buildFlightsApiUrl({
		origin: targetFlight.origin,
		destination: targetFlight.destination,
		departDate: outboundDepartDate,
		returnDate: roundTripReturnDate,
		skipCache: true,
		currency,
		maxStops
	});
	const outcome = await fetchFlightsApi(url, signal);
	if (!outcome.ok) {
		return { segments: null, refreshedFlights: [] };
	}
	const refreshedFlights = outcome.data.flights ?? [];
	return {
		segments: findMatchingSegments(refreshedFlights, targetFlight),
		refreshedFlights
	};
}

/**
 * Fetch return flight itineraries from a competition airport back to a home airport.
 * When `outboundDepartDate` and `outboundSegments` are supplied, queries Google Flights
 * as a paired round-trip so returned itineraries carry exact round-trip total prices.
 */
export async function fetchReturnFlights(
	destIata: string,
	homeIata: string,
	returnDate: string,
	currency = 'USD',
	maxStops?: number | null,
	signal?: AbortSignal,
	outboundDepartDate?: string,
	skipCache = false,
	outboundSegments?: FlightSegmentRef[]
): Promise<{
	flights: FlightResult[];
	fallbackUrl: string | null;
	roundTripFallbackUrl: string | null;
	pricingMode: 'round-trip-total' | 'one-way';
	error: string | null;
}> {
	const hasPairedOutbound = Boolean(
		outboundDepartDate && outboundSegments && outboundSegments.length > 0
	);
	const url = buildFlightsApiUrl({
		origin: destIata,
		destination: homeIata,
		departDate: returnDate,
		outboundDepartDate,
		outboundSegments: hasPairedOutbound ? outboundSegments : undefined,
		skipCache,
		currency,
		maxStops
	});
	const outcome = await fetchFlightsApi(url, signal);
	if (!outcome.ok) {
		return {
			flights: [],
			fallbackUrl: outcome.fallbackUrl,
			roundTripFallbackUrl: outcome.roundTripFallbackUrl ?? null,
			pricingMode: hasPairedOutbound ? 'round-trip-total' : 'one-way',
			error: outcome.aborted ? null : 'Return flight times are temporarily unavailable.'
		};
	}
	return {
		flights: outcome.data.flights ?? [],
		fallbackUrl: outcome.data.fallbackUrl ?? null,
		roundTripFallbackUrl: outcome.data.roundTripFallbackUrl ?? null,
		pricingMode: outcome.data.pricingMode ?? (hasPairedOutbound ? 'round-trip-total' : 'one-way'),
		error: null
	};
}

/**
 * Keep return flights whose departure time is at or after `cutoffLocal + departureBufferMinutes`.
 */
export function filterCatchableReturnFlights(
	flights: FlightResult[],
	cutoffLocal: string,
	departureBufferMinutes = 120
): FlightResult[] {
	const earliestDeparture = addMinutesToLocal(cutoffLocal, departureBufferMinutes);
	return flights.filter((f) => Boolean(f.departureTime) && f.departureTime >= earliestDeparture);
}

export async function fetchFlightsForCompetitions(
	comps: EnrichedCompetition[],
	homeAirports: string[],
	distances: Map<string, number>,
	radius: number,
	onUpdate: (flights: Map<string, CompFlightData>) => void,
	maxDaysBeforeComp = MIN_DAYS_BEFORE,
	onDayProgress?: (compId: string, daysCompleted: number, totalDays: number) => void,
	skipClosed = false,
	onRouteEvent?: OnRouteEvent,
	signal?: AbortSignal,
	options?: FlightSearchOptions
): Promise<Map<string, CompFlightData>> {
	const nonDriveable = comps.filter((c) => {
		const dist = distances.get(c.id);
		return dist === undefined || dist > radius;
	});

	// Split by registration status:
	//   - priority: non-closed OR status-unknown (wcif null). These are comps the
	//     user might actually register for — their flight prices are actionable.
	//   - deferred: closed. Prices are decorative; fetch them only after priority
	//     finishes so the queue isn't split between relevant and irrelevant work.
	// When skipClosed is on, deferred is dropped entirely.
	// Details can still be arriving while this runs, so status is checked when a
	// comp is picked, not up front.
	const isClosed = (c: EnrichedCompetition) => c.wcif?.registrationStatus === 'closed';
	const priority = [...nonDriveable];
	const deferred: EnrichedCompetition[] = [];

	const newFlights = new Map<string, CompFlightData>();
	const { startDay: firstDay, maxDay: lastDay } = getSearchDays(
		maxDaysBeforeComp,
		options?.allowSameDayArrival
	);
	const { maxStops } = options ?? {};
	const cachedFlights = loadCachedFlights<EnrichedCompetition, FlightApiResponse>(
		homeAirports.length > 0 ? nonDriveable : [],
		{
			origins: homeAirports,
			firstDay,
			lastDay,
			currency: options?.currency?.toUpperCase() || 'USD',
			maxStops: maxStops === 0 || maxStops === 1 || maxStops === 2 ? maxStops : undefined
		},
		{
			// All search options, so that a screen order given to the search applies here too.
			...options,
			describeTrip: (comp) => ({
				startDate: comp.start_date,
				returnDate: getScheduleOptions(comp, options).returnDate,
				airports: findNearestAirports(
					comp.latitude_degrees,
					comp.longitude_degrees,
					MAX_AIRPORT_COUNT
				).map((a) => a.airport.iata)
			}),
			isSkipped: (comp) => skipClosed && isClosed(comp),
			signal
		}
	);

	options = { ...options, cachedFlights };

	// Only competitions that needed a lookup take long enough to report progress on.
	const lookedUp = new Set<string>();
	const reportRoute = onRouteEvent;
	const reportDay = onDayProgress;
	onRouteEvent = (event) => {
		lookedUp.add(event.compId);
		reportRoute?.(event);
	};
	onDayProgress = (compId, daysCompleted, totalDays) => {
		if (lookedUp.has(compId)) reportDay?.(compId, daysCompleted, totalDays);
	};

	// The others are answered from the cache, in bursts. Drawing each one is slow and
	// drawing all of them at once freezes the page, so show a few, let the browser catch
	// up, then carry on. Hidden tabs have nothing to draw and slow timers down to one a
	// second or less, so there the search doesn't wait.
	let undrawn = 0;
	let drawing: Promise<void> | undefined;
	const show = (compId: string): Promise<void> | undefined => {
		if (lookedUp.has(compId)) {
			onUpdate(new Map(newFlights));
			return undefined;
		}
		undrawn++;
		drawing ??= new Promise<void>((resolve) => setTimeout(resolve)).then(() => {
			undrawn = 0;
			drawing = undefined;
			if (!signal?.aborted) onUpdate(new Map(newFlights));
		});
		const isHidden = typeof document !== 'undefined' && document.hidden;
		return undrawn >= MAX_COMPS_PER_DRAW && !isHidden ? drawing : undefined;
	};

	// Lookups fail within milliseconds while offline, so even a short drop would cost
	// the top cards their fares. Competitions it hits go back in line once, for later.
	const retryAt = new Map<string, number>();
	const isDue = (c: EnrichedCompetition) => (retryAt.get(c.id) ?? 0) <= Date.now();

	// Results that another turn is under way for, or was. Its own result can get one too.
	const superseded = new WeakSet<CompFlightData>();

	// First prices: one lookup per competition, so a card can show a price long before all
	// its lookups are done. The full search doesn't depend on them in any way.
	const awaitingFirstPrice = new Set(options?.onFirstPrice ? nonDriveable.map((c) => c.id) : []);
	let firstPricesInFlight = 0;
	let firstPriceMisses = 0;
	let firstPricesWork = false;
	const headStartEnds = Date.now() + FIRST_PRICE_HEAD_START_MS;
	/** Known after a search that needed lookups. False if it ended at once, e.g. offline. */
	let lookupsTakeTime: boolean | undefined;

	/** The competition to look up a first price for, or null if a full search should go first. */
	const takeForFirstPrice = (): EnrichedCompetition | null => {
		// What the filter shows by the time of the rechecks is up to the next search.
		if (rechecking || lookupsTakeTime === false) return null;
		const maxMisses = firstPricesWork ? MAX_FIRST_PRICE_MISSES : MAX_FIRST_PRICE_MISSES_AT_START;
		if (firstPriceMisses + firstPricesInFlight >= maxMisses) return null;
		const rank = options?.getRank?.();
		// Until its details load, a competition past its closing date may be closed or on-the-spot.
		const isOpen = (c: EnrichedCompetition) => getRegistrationStatus(c) !== 'closed';
		const at = (c: EnrichedCompetition) => (rank ? (rank.get(c.id) ?? Infinity) : 0);
		const shown = comps.filter((c) => isOpen(c) && at(c) < Infinity).sort((a, b) => at(a) - at(b));
		const comp = shown.find((c) => awaitingFirstPrice.has(c.id) && priority.includes(c));
		if (!comp) return null;
		const topCards = shown.slice(0, TOP_CARDS);
		if (!topCards.includes(comp)) {
			if (!lookupsTakeTime || firstPricesInFlight >= MAX_FIRST_PRICES_BELOW_TOP) return null;
			if (topCards.some((c) => priority.includes(c) && c.wcif && isDue(c))) return null;
		}
		awaitingFirstPrice.delete(comp.id);
		return comp;
	};

	/** Whether the full search needs no lookup at all: tries it, and stops at the first one. */
	const isCached = async (comp: EnrichedCompetition): Promise<boolean> => {
		const attempt = new AbortController();
		await searchFlightsForComp(
			comp,
			homeAirports,
			maxDaysBeforeComp,
			false,
			undefined,
			() => attempt.abort(),
			attempt.signal,
			options
		);
		return !attempt.signal.aborted;
	};

	const showFirstPrice = async (comp: EnrichedCompetition) => {
		firstPricesInFlight++;
		if (await isCached(comp)) {
			firstPricesInFlight--;
			return;
		}
		const { fare, missed, noAnswer } = await findFirstPrice(
			comp,
			homeAirports,
			maxDaysBeforeComp,
			signal,
			{ ...options, patient: true }
		).catch((): FirstPrice => ({ fare: null, missed: true }));
		firstPricesInFlight--;
		if (signal?.aborted) return;
		if (noAnswer) {
			lookupsTakeTime = false;
			awaitingFirstPrice.add(comp.id);
			return;
		}
		firstPriceMisses = missed ? firstPriceMisses + 1 : 0;
		if (!missed) firstPricesWork = true;
		if (fare && !newFlights.get(comp.id)?.primary) options?.onFirstPrice?.(comp.id, fare);
	};

	// Competitions with expired answers to check again, after all the others.
	const rechecks: EnrichedCompetition[] = [];
	const staleUrls = new Map<string, string[]>();
	let rechecking = false;

	const isReady = (c: EnrichedCompetition) => c.wcif !== null && !(rechecking && c.wcif.staleFrom);

	// Everything searched is checked again, whatever the filter shows by then.
	const isWanted = (c: EnrichedCompetition) => rechecking || (options?.isWanted?.(c) ?? true);
	let searching = 0;

	const takeNext = async (bucket: EnrichedCompetition[]): Promise<EnrichedCompetition | null> => {
		while (bucket.length > 0 && !signal?.aborted) {
			// The filter now shows others that go before the closed ones.
			if (bucket === deferred && priority.some(isWanted)) return null;
			// While others are still busy the filter can change, and that needs every worker.
			if (searching === 0 && !bucket.some(isWanted)) return null;
			const first = takeForFirstPrice();
			if (first) {
				searching++;
				try {
					await Promise.race([
						showFirstPrice(first),
						abortableSleep(MAX_FIRST_PRICE_WAIT_MS, signal)
					]);
				} finally {
					searching--;
				}
				continue;
			}
			if (firstPricesInFlight > 0 && !firstPricesWork && Date.now() < headStartEnds) {
				await abortableSleep(HEAD_START_POLL_MS, signal);
				continue;
			}
			for (const c of nonDriveable) {
				const earlier = newFlights.get(c.id);
				if (!earlier || superseded.has(earlier) || bucket.includes(c)) continue;
				if (!options?.shouldChooseAgain?.(c, earlier)) continue;
				superseded.add(earlier);
				awaitingFirstPrice.delete(c.id); // its card shows the earlier fare meanwhile
				bucket.push(c);
			}
			const rank = options?.getRank?.();
			const canSearch = (c: EnrichedCompetition) => isWanted(c) && isDue(c);
			let idx = findTopOnScreen(bucket, rank, (c) => isReady(c) && canSearch(c));
			if (idx === -1) {
				idx = findTopOnScreen(bucket, rank, (c) => !options?.detailsPending?.(c) && canSearch(c));
			}
			if (idx === -1) {
				await abortableSleep(DETAILS_POLL_MS, signal);
				continue;
			}
			const [comp] = bucket.splice(idx, 1);
			if (isClosed(comp) && (bucket === priority || skipClosed)) {
				if (!skipClosed) deferred.push(comp);
				// It may have reopened since these details were read.
				else if (bucket === priority && comp.wcif?.staleFrom) rechecks.push(comp);
				continue;
			}
			searching++;
			return comp;
		}
		return null;
	};

	const recheck = async (comp: EnrichedCompetition) => {
		// Not searched yet if old details said it was closed.
		let hasNews = !newFlights.has(comp.id);
		for (const url of staleUrls.get(comp.id) ?? []) {
			const outcome = await fetchFlightsApi(url, signal, true);
			hasNews = outcome.ok && outcome.data.flights.length > 0;
			if (hasNews) break;
		}
		// While no route has flights, or none can be checked, the old answer stands.
		if (!hasNews || signal?.aborted) return;
		const result = await searchFlightsForComp(
			comp,
			homeAirports,
			maxDaysBeforeComp,
			false,
			undefined,
			undefined,
			signal,
			// The batch was asked for before the checks, so it can still hold the old answers.
			{ ...options, patient: true, cachedFlights: undefined }
		);
		if (signal?.aborted) return;
		newFlights.set(comp.id, result);
		// Only this one: the others may have return flights or retries added since.
		onUpdate(new Map([[comp.id, result]]));
	};

	const runPhase = async (bucket: EnrichedCompetition[]) => {
		if (bucket.length === 0 || signal?.aborted) return;
		const workerCount = Math.min(MAX_CONCURRENT_COMPS, bucket.length);
		const workers = Array.from({ length: workerCount }, async () => {
			let comp: EnrichedCompetition | null;
			while ((comp = await takeNext(bucket)) !== null) {
				const { id } = comp;
				const startedAt = Date.now();
				let noAnswer = false;
				const stale: string[] = [];
				try {
					if (rechecking) {
						await recheck(comp);
						continue;
					}
					const result = await searchFlightsForComp(
						comp,
						homeAirports,
						maxDaysBeforeComp,
						false,
						onDayProgress ? (done, total) => onDayProgress(id, done, total) : undefined,
						(e) => {
							if (e.noAnswer) noAnswer = true;
							onRouteEvent?.(e);
						},
						signal,
						{ ...options, patient: true, onStale: (url) => stale.push(url) }
					);
					if (signal?.aborted) return;
					if (lookedUp.has(id)) lookupsTakeTime = Date.now() - startedAt >= CACHED_SEARCH_MS;
					if (noAnswer && !retryAt.has(id)) {
						retryAt.set(id, Date.now() + NO_ANSWER_RETRY_MS);
						bucket.push(comp);
					} else if (stale.length > 0) {
						staleUrls.set(id, stale);
						rechecks.push(comp);
					}
					// A second try that also got no answer must not wipe out fares from the first.
					if (result.primary || !newFlights.get(id)?.primary) newFlights.set(id, result);
					await show(id);
				} catch {
					if (signal?.aborted) return;
				} finally {
					searching--;
				}
			}
		});
		await Promise.all(workers);
	};

	do {
		await runPhase(priority);
		if (signal?.aborted) return newFlights;
		await runPhase(deferred);
		await drawing;
	} while (!signal?.aborted && [...priority, ...deferred].some(isWanted));
	if (signal?.aborted || rechecks.length === 0) return newFlights;

	options?.onRecheck?.();
	rechecking = true;
	await runPhase(rechecks);

	return newFlights;
}
