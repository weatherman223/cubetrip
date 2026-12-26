import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { flightProvider } from '$lib/server/flights';
import { getCache, getCacheEntry, setCache, deleteCache, TTL, MAX_STALE } from '$lib/server/cache';
import { withCoalesce } from '$lib/server/cache/coalesce';
import type { FlightResult, FlightSearchResult, FlightSegmentRef } from '$lib/server/flights/types';
import { encodeFlightSearch, buildFlightsUrl } from '$lib/server/flights/protobuf-encoder';
import { QueueFullError } from '$lib/server/flights/request-queue';
import { parseSegmentsParam, serializeSegmentsParam } from '$lib/utils/flight-segments';
import { isValidDate } from '$lib/utils/validation';
import { logger } from '$lib/server/logger';
import { apiError } from '$lib/server/api-errors';

const IATA_RE = /^[A-Z]{3}$/;
/** Up to 7 airports per side, for a combined round-trip search. */
const IATA_LIST_RE = /^[A-Z]{3}(,[A-Z]{3}){0,6}$/;
const SUPPORTED_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY']);
const ALLOWED_MAX_STOPS = new Set(['0', '1', '2']);

/**
 * GET /api/flights?origin=DEN&destination=LAX&departDate=YYYY-MM-DD[&returnDate=YYYY-MM-DD][&outboundDepartDate=YYYY-MM-DD][&outboundSegments=...][&currency=USD][&maxStops=0|1|2]
 * Scrapes Google Flights for prices. Results are cached with two negative-cache kinds:
 *   - `flights:empty:*` — a successful scrape that found zero flights. Returned as
 *     200 with `{ flights: [] }`. The client maps this to an `empty` result and adds
 *     the destination to its per-comp skip set, which keeps mode-B day iterations
 *     from re-scraping known-empty routes.
 *   - `flights:fail:*` — a scrape that threw (network, parse, 5xx). Returned as
 *     503 so the client treats it as transient (doesn't poison the skip set).
 * When both `outboundDepartDate` and `outboundSegments` are passed for a return leg
 * (without `returnDate`), scrapes Google Flights as a paired round-trip so returned
 * flights carry exact round-trip total prices and direct booking URLs.
 * `origin` and `destination` can each list several airports (LGA,JFK) in a round trip. That
 * combined search is cached under the whole list, so it never answers for a single route:
 * Google leaves airports off a combined page even when they have flights.
 * `?stale=1` also accepts an expired "no flights" answer up to 12 hours old, returned with
 * `stale: true` and its real `fetchedAt`. It never applies to fares.
 * Concurrent requests for the same route are coalesced into a single upstream fetch.
 * With `cached=only` it never scrapes: a route that isn't cached is a 504.
 * Response: { flights: FlightResult[], fetchedAt: string, fallbackUrl: string, roundTripFallbackUrl?: string, pricingMode: 'round-trip-total' | 'one-way' }
 * Errors: 400 (bad params), 429 (queue full), 503 (scrape failure)
 */
export const GET: RequestHandler = async ({ url }) => {
	const origin = url.searchParams.get('origin')?.toUpperCase();
	const destination = url.searchParams.get('destination')?.toUpperCase();
	const departDate = url.searchParams.get('departDate');
	const returnDateParam = url.searchParams.get('returnDate');
	const outboundDepartDateParam = url.searchParams.get('outboundDepartDate');
	const outboundSegmentsParam = url.searchParams.get('outboundSegments');
	const currencyParam = url.searchParams.get('currency');
	const maxStopsParam = url.searchParams.get('maxStops');

	const airportsRe = returnDateParam !== null ? IATA_LIST_RE : IATA_RE;
	if (!origin || !airportsRe.test(origin)) {
		return apiError('INVALID_PARAMETER', 'Invalid or missing origin IATA code', 400);
	}
	if (!destination || !airportsRe.test(destination)) {
		return apiError('INVALID_PARAMETER', 'Invalid or missing destination IATA code', 400);
	}
	if (!departDate || !isValidDate(departDate)) {
		return apiError('INVALID_PARAMETER', 'Invalid or missing departDate (YYYY-MM-DD)', 400);
	}
	if (returnDateParam !== null && !isValidDate(returnDateParam)) {
		return apiError('INVALID_PARAMETER', 'Invalid returnDate (YYYY-MM-DD)', 400);
	}
	if (outboundDepartDateParam !== null && !isValidDate(outboundDepartDateParam)) {
		return apiError('INVALID_PARAMETER', 'Invalid outboundDepartDate (YYYY-MM-DD)', 400);
	}
	const returnDate = returnDateParam ?? undefined;
	const outboundDepartDate = outboundDepartDateParam ?? undefined;

	let outboundSegments: FlightSegmentRef[] | undefined;
	if (outboundSegmentsParam !== null) {
		if (returnDate || !outboundDepartDate) {
			return apiError(
				'INVALID_PARAMETER',
				'outboundSegments requires outboundDepartDate and must not be combined with returnDate',
				400
			);
		}
		if (outboundDepartDate > departDate) {
			return apiError(
				'INVALID_PARAMETER',
				'outboundDepartDate must be on or before departDate',
				400
			);
		}
		const parsed = parseSegmentsParam(outboundSegmentsParam);
		if (!parsed) {
			return apiError('INVALID_PARAMETER', 'Invalid outboundSegments parameter', 400);
		}
		if (parsed[0].from !== destination || parsed[parsed.length - 1].to !== origin) {
			return apiError(
				'INVALID_PARAMETER',
				'outboundSegments endpoints must match destination (home) -> origin (comp)',
				400
			);
		}
		outboundSegments = parsed;
	}

	const currency = currencyParam !== null ? currencyParam.toUpperCase() : 'USD';
	if (!SUPPORTED_CURRENCIES.has(currency)) {
		return apiError(
			'INVALID_PARAMETER',
			'Unsupported currency (allowed: USD, EUR, GBP, CAD, AUD, JPY)',
			400
		);
	}

	let maxStops: number | undefined;
	if (maxStopsParam !== null) {
		if (!ALLOWED_MAX_STOPS.has(maxStopsParam)) {
			return apiError('INVALID_PARAMETER', 'Invalid maxStops (allowed: 0, 1, 2)', 400);
		}
		maxStops = Number(maxStopsParam);
	}

	const isPairedReturn = Boolean(!returnDate && outboundDepartDate && outboundSegments);
	const pricingMode: 'round-trip-total' | 'one-way' =
		returnDate || isPairedReturn ? 'round-trip-total' : 'one-way';

	// Build the Google Flights deep link (always available as fallback).
	// maxStops is applied only to the deep link so the SQLite cache is not fragmented.
	const tfs =
		maxStops !== undefined
			? encodeFlightSearch(origin, destination, departDate, returnDate, { maxStops })
			: encodeFlightSearch(origin, destination, departDate, returnDate);
	const fallbackUrl = buildFlightsUrl(tfs, currency);

	// Optional round-trip booking link for return searches: origin is the comp airport
	// and destination is the home airport, so swap them and pair outboundDepartDate → departDate.
	let roundTripFallbackUrl: string | undefined;
	if (!returnDate && outboundDepartDate) {
		const rtTfs = outboundSegments
			? encodeFlightSearch(destination, origin, outboundDepartDate, departDate, {
					selectedOutboundSegments: outboundSegments,
					...(maxStops !== undefined ? { maxStops } : {})
				})
			: maxStops !== undefined
				? encodeFlightSearch(destination, origin, outboundDepartDate, departDate, { maxStops })
				: encodeFlightSearch(destination, origin, outboundDepartDate, departDate);
		roundTripFallbackUrl = buildFlightsUrl(rtTfs, currency);
	}
	const rtExtra = roundTripFallbackUrl ? { roundTripFallbackUrl } : {};

	const enrichFlights = (list: FlightResult[]): FlightResult[] => {
		if (!isPairedReturn || !outboundSegments || !outboundDepartDate) return list;
		return list.map((f) => {
			if (!f.segments || f.segments.length === 0) return f;
			const bookingTfs = encodeFlightSearch(destination, origin, outboundDepartDate, departDate, {
				selectedOutboundSegments: outboundSegments,
				selectedReturnSegments: f.segments
			});
			return {
				...f,
				bookingUrl: buildFlightsUrl(bookingTfs, currency)
			};
		});
	};

	const skipCache = url.searchParams.get('nocache') === '1';

	const retSegment = returnDate ?? 'oneway';
	const currSuffix = currency === 'USD' ? '' : ':' + currency;
	const keySuffix = isPairedReturn
		? `rtret:${destination}:${origin}:${outboundDepartDate}:${departDate}:${serializeSegmentsParam(outboundSegments!)}${currSuffix}`
		: `${origin}:${destination}:${departDate}:${retSegment}${currSuffix}`;

	// Check positive cache
	const cacheKey = `flights:${keySuffix}`;
	if (!skipCache) {
		const cached = getCache<FlightSearchResult>(cacheKey);
		if (cached) {
			return json({
				...cached,
				flights: enrichFlights(cached.flights),
				fallbackUrl,
				...rtExtra,
				pricingMode
			});
		}
	}

	// Two separate negative-cache keys. emptyKey is the sticky "scrape said no
	// inventory" signal that drives the client's no-inventory skip set; failKey
	// is the transient "scrape errored" signal that surfaces as 503 so the
	// client retries on refresh.
	const emptyKey = `flights:empty:${keySuffix}`;
	const failKey = `flights:fail:${keySuffix}`;

	if (!skipCache) {
		if (getCache<boolean>(emptyKey)) {
			return json({
				flights: [],
				fetchedAt: new Date().toISOString(),
				fallbackUrl,
				...rtExtra,
				pricingMode
			});
		}
		// Ahead of failKey, so a failed recheck doesn't replace the old answer.
		if (url.searchParams.get('stale') === '1') {
			const old = getCacheEntry<boolean>(emptyKey, MAX_STALE.FLIGHTS_EMPTY);
			if (old) {
				return json({
					flights: [],
					fetchedAt: new Date(old.expiresAt - TTL.FLIGHTS_EMPTY).toISOString(),
					stale: true,
					fallbackUrl,
					...rtExtra,
					pricingMode
				});
			}
		}
		if (getCache<boolean>(failKey)) {
			return apiError('SCRAPE_UNAVAILABLE', 'Flight data temporarily unavailable', 503, {
				fallbackUrl,
				...rtExtra,
				pricingMode
			});
		}
	}

	if (url.searchParams.get('cached') === 'only') {
		return apiError('NOT_CACHED', 'Not in the cache', 504);
	}

	try {
		const result = await withCoalesce(cacheKey, () =>
			isPairedReturn && outboundSegments && outboundDepartDate
				? flightProvider.searchFlights(
						destination,
						origin,
						outboundDepartDate,
						departDate,
						currency,
						{ selectedOutboundSegments: outboundSegments }
					)
				: flightProvider.searchFlights(origin, destination, departDate, returnDate, currency)
		);

		if (result.flights.length > 0) {
			setCache(cacheKey, result, TTL.FLIGHTS);
			deleteCache(emptyKey);
			deleteCache(failKey);
		} else {
			// Scrape succeeded but route has no inventory. Sticky — the client
			// reads this as `empty` and skips the route on later days.
			setCache(emptyKey, true, TTL.FLIGHTS_EMPTY);
			deleteCache(failKey);
		}

		return json({
			...result,
			flights: enrichFlights(result.flights),
			fallbackUrl,
			...rtExtra,
			pricingMode
		});
	} catch (err) {
		if (err instanceof QueueFullError) {
			return apiError('QUEUE_FULL', 'Too many flight requests. Try again later.', 429, undefined, {
				'Retry-After': '2'
			});
		}
		logger.error({ err }, 'flight search failed');
		// Transient — don't pollute the no-inventory signal.
		setCache(failKey, true, TTL.FLIGHT_FAILURE);
		return apiError('SCRAPE_UNAVAILABLE', 'Flight data temporarily unavailable', 503, {
			fallbackUrl,
			...rtExtra,
			pricingMode
		});
	}
};
