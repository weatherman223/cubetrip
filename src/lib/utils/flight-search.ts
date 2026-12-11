import type { EnrichedCompetition } from '$lib/server/wca/types';
import type { FlightResult, FlightSearchResult } from '$lib/server/flights/types';
import type { AirportFlight, CompFlightData } from '$lib/types';
import { findNearestAirports } from './airport-lookup';
import { utcToVenueLocal } from './dates';

interface FlightApiResponse extends FlightSearchResult {
	fallbackUrl?: string;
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
	daysBefore?: number
): boolean {
	if (flight.arrivalTime) {
		const scheduleStart = comp.wcif?.scheduleStartTime;
		if (scheduleStart) {
			// WCIF times are UTC instants ("…Z"); Google arrival times are naive
			// venue-local strings. Convert the schedule start into venue-local
			// wall-clock time before comparing — a bare string compare is wrong
			// by the venue's full UTC offset (in-time EU arrivals read as late,
			// late US arrivals read as fine).
			const tz = comp.wcif?.venueTimezone;
			const startLocal = tz ? utcToVenueLocal(scheduleStart, tz) : scheduleStart;
			return flight.arrivalTime > startLocal;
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
	| { kind: 'hit'; result: AirportFlight }
	| { kind: 'empty'; fallbackUrl: string | null }
	| { kind: 'error'; fallbackUrl: string | null };

/**
 * Per-route progress events for the live search feed. Emitted in order:
 * one `start` immediately before each network call, followed by exactly one
 * terminal event (`hit` | `empty` | `error`) once it resolves.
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
}

export type OnRouteEvent = (e: RouteEvent) => void;

interface RouteContext {
	compId: string;
	compName: string;
}

const MAX_429_RETRIES = 2;
const DEFAULT_RETRY_AFTER_MS = 2000;
const MAX_RETRY_AFTER_MS = 5000;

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

/**
 * Pick the cheapest itinerary that arrives before the competition starts.
 * Falls back to `flights[0]` (cheapest overall) when no competition context
 * is supplied or when every returned itinerary is late.
 */
function pickBestFlight(
	flights: FlightResult[],
	comp: Pick<EnrichedCompetition, 'start_date' | 'wcif'> | undefined,
	daysBefore: number
): FlightResult {
	if (!comp) return flights[0];
	const inTime = flights.filter((f) => !isFlightLate(f, comp, daysBefore));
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
	signal?: AbortSignal
): Promise<FetchFlightResult> {
	if (signal?.aborted) {
		return { kind: 'error', fallbackUrl: null };
	}
	const emit = (e: Omit<RouteEvent, 'compId' | 'compName'>) => {
		if (!onRouteEvent || !ctx) return;
		onRouteEvent({ ...e, compId: ctx.compId, compName: ctx.compName });
	};
	emit({ kind: 'start', origin: homeAirport, destination: destIata, daysBefore });
	const cacheParam = skipCache ? '&nocache=1' : '';
	const url = `/api/flights?origin=${homeAirport}&destination=${destIata}&departDate=${departDate}&returnDate=${returnDate}${cacheParam}`;

	for (let attempt = 0; attempt <= MAX_429_RETRIES; attempt++) {
		if (signal?.aborted) {
			return { kind: 'error', fallbackUrl: null };
		}
		try {
			const res = await (signal ? fetch(url, { signal }) : fetch(url));
			if (res.status === 429 && attempt < MAX_429_RETRIES) {
				const delayMs = parseRetryAfterMs(res.headers);
				const slept = await abortableSleep(delayMs, signal);
				if (!slept) {
					return { kind: 'error', fallbackUrl: null };
				}
				continue;
			}
			if (!res.ok) {
				// 503 SCRAPE_UNAVAILABLE bodies still carry the Google Flights deep
				// link (apiError extra) — keep it so the fallback link can render.
				let body: { fallbackUrl?: string } | null = null;
				try {
					body = await res.json();
				} catch {
					body = null; // non-JSON error body (proxy 502, aborted response)
				}
				if (signal?.aborted) {
					return { kind: 'error', fallbackUrl: null };
				}
				emit({ kind: 'error', origin: homeAirport, destination: destIata, daysBefore });
				return { kind: 'error', fallbackUrl: body?.fallbackUrl ?? null };
			}
			const data: FlightApiResponse = await res.json();
			if (signal?.aborted) {
				return { kind: 'error', fallbackUrl: null };
			}
			if (data.flights.length === 0) {
				emit({ kind: 'empty', origin: homeAirport, destination: destIata, daysBefore });
				return { kind: 'empty', fallbackUrl: data.fallbackUrl ?? null };
			}
			const chosen = pickBestFlight(data.flights, comp, daysBefore);
			emit({
				kind: 'hit',
				origin: homeAirport,
				destination: destIata,
				daysBefore,
				price: chosen.price
			});
			return {
				kind: 'hit',
				result: {
					flight: chosen,
					fetchedAt: data.fetchedAt,
					fallbackUrl: data.fallbackUrl ?? null,
					daysBefore
				}
			};
		} catch (err) {
			if (isAbortError(err, signal)) {
				return { kind: 'error', fallbackUrl: null };
			}
			emit({ kind: 'error', origin: homeAirport, destination: destIata, daysBefore });
			return { kind: 'error', fallbackUrl: null };
		}
	}

	return { kind: 'error', fallbackUrl: null };
}

const INITIAL_AIRPORT_COUNT = 5;
const MAX_AIRPORT_COUNT = 20;
const MIN_DAYS_BEFORE = 1;
const MAX_DAYS_BEFORE = 7;
const MAX_CONCURRENT_COMPS = 5;

interface DayResult {
	daysBefore: number;
	primary: AirportFlight;
	cheaperAlt: AirportFlight | null;
	nearestAirportIata?: string;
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
	// too — every destination that returns NO_INVENTORY is added so later day
	// iterations don't re-scrape it.
	noInventory?: Set<string>,
	onRouteEvent?: OnRouteEvent,
	ctx?: RouteContext,
	comp?: Pick<EnrichedCompetition, 'start_date' | 'wcif'>,
	signal?: AbortSignal
): Promise<{ dayResult: DayResult | null; fallbackUrl: string | null }> {
	let searched = 0;
	const rawResults: AirportFlight[] = [];
	let fallbackUrl: string | null = null;
	let chunksSinceFirstHit = 0;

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
					signal
				)
			)
		);
		if (signal?.aborted) break;
		for (let i = 0; i < results.length; i++) {
			const r = results[i];
			if (r.kind === 'empty') {
				noInventory?.add(chunk[i].airport.iata);
				if (!fallbackUrl) fallbackUrl = r.fallbackUrl;
			} else if (r.kind === 'error') {
				// Transient — do NOT mark the destination as no-inventory, but do
				// keep the deep link so an all-failed search still renders one.
				if (!fallbackUrl) fallbackUrl = r.fallbackUrl;
			} else {
				rawResults.push(r.result);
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
		return { dayResult: null, fallbackUrl: null };
	}

	if (rawResults.length === 0) {
		return { dayResult: null, fallbackUrl };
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
		dayResult: { daysBefore, primary, cheaperAlt, nearestAirportIata },
		fallbackUrl
	};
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
	signal?: AbortSignal
): Promise<CompFlightData> {
	const ctx: RouteContext = {
		compId: comp.id,
		compName: comp.short_display_name || comp.short_name || comp.name
	};
	if (homeAirports.length === 0 || signal?.aborted) {
		return { primary: null, cheaperAlt: null, cheaperFromAlt: null, fallbackUrl: null };
	}

	const userMax = Math.max(
		MIN_DAYS_BEFORE,
		Math.min(MAX_DAYS_BEFORE, Math.floor(maxDaysBeforeComp))
	);
	const returnDate = shiftDate(comp.end_date, 1);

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

	const allResults: OriginDayResult[] = [];
	let globalFallbackUrl: string | null = null;
	const recordFallback = (url: string | null) => {
		if (!globalFallbackUrl && url) globalFallbackUrl = url;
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
	const maxDay = userMax === MIN_DAYS_BEFORE ? MAX_DAYS_BEFORE : userMax;
	// onDayProgress is only meaningful in mode B: mode A early-exits as soon as the
	// first in-time day is found, so its progress ceiling isn't known up front.
	const emitProgress = onDayProgress && userMax >= 2;
	for (let daysBefore = MIN_DAYS_BEFORE; daysBefore <= maxDay; daysBefore++) {
		if (signal?.aborted) break;
		const thisDayResults: OriginDayResult[] = [];
		for (const cfg of originConfigs) {
			if (signal?.aborted) break;
			const { dayResult, fallbackUrl } = await searchSingleDay(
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
				signal
			);
			if (signal?.aborted) break;
			recordFallback(fallbackUrl);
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
				(r) => r.origin === homeAirports[0] && !isFlightLate(r.primary.flight, comp, r.daysBefore)
			);
			if (primaryInTime) break;
			// Mode A day-1 guard: if NO origin produced any result on day-1 (server
			// error, empty scrape, failure cache across the board), do NOT widen —
			// otherwise a stale day-2 success cache would pop up as "LEAVES 2 DAYS
			// BEFORE" even though the user has the slider at 1.
			if (daysBefore === MIN_DAYS_BEFORE && thisDayResults.length === 0) break;
		}

		if (emitProgress) onDayProgress(daysBefore, userMax);
	}

	if (signal?.aborted) {
		return {
			primary: null,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: null
		};
	}

	if (allResults.length === 0) {
		return {
			primary: null,
			cheaperAlt: null,
			cheaperFromAlt: null,
			fallbackUrl: globalFallbackUrl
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
	const inTime = allResults.filter((r) => !isFlightLate(r.primary.flight, comp, r.daysBefore));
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
	for (const r of allResults) {
		altCandidates.push(r.primary);
		if (r.cheaperAlt) altCandidates.push(r.cheaperAlt);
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

	return {
		primary: chosen.primary,
		cheaperAlt,
		cheaperFromAlt,
		fallbackUrl: chosen.primary.fallbackUrl ?? globalFallbackUrl,
		nearestAirportIata: chosen.nearestAirportIata
	};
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
	signal?: AbortSignal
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
	const isClosed = (c: EnrichedCompetition) => c.wcif?.registrationStatus === 'closed';
	const priority = nonDriveable.filter((c) => !isClosed(c));
	const deferred = skipClosed ? [] : nonDriveable.filter(isClosed);

	const newFlights = new Map<string, CompFlightData>();

	const runPhase = async (bucket: EnrichedCompetition[]) => {
		if (bucket.length === 0 || signal?.aborted) return;
		let nextIdx = 0;
		const workerCount = Math.min(MAX_CONCURRENT_COMPS, bucket.length);
		const workers = Array.from({ length: workerCount }, async () => {
			while (nextIdx < bucket.length) {
				if (signal?.aborted) return;
				const comp = bucket[nextIdx++];
				try {
					const result = await searchFlightsForComp(
						comp,
						homeAirports,
						maxDaysBeforeComp,
						false,
						onDayProgress ? (done, total) => onDayProgress(comp.id, done, total) : undefined,
						onRouteEvent,
						signal
					);
					if (signal?.aborted) return;
					newFlights.set(comp.id, result);
					onUpdate(new Map(newFlights));
				} catch {
					if (signal?.aborted) return;
				}
			}
		});
		await Promise.all(workers);
	};

	await runPhase(priority);
	if (signal?.aborted) return newFlights;
	await runPhase(deferred);

	return newFlights;
}
