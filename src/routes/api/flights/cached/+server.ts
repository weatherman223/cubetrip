import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { getCacheEntry, listCacheKeys } from '$lib/server/cache';
import type { FlightSearchResult } from '$lib/server/flights/types';
import {
	DEFAULT_CURRENCY,
	FLIGHT_KEY_PREFIXES,
	IATA_RE,
	currencyKeySuffix,
	emptyFlightResult,
	flightCacheKeys,
	googleFlightsUrl,
	isAllowedMaxStops,
	isSupportedCurrency
} from '$lib/server/flights/route-cache';
import { takeTurns } from '$lib/server/take-turns';
import { apiError } from '$lib/server/api-errors';
import {
	CACHED_FLIGHTS_LIMITS as LIMITS,
	flightRouteKey,
	type CachedFlightsAnswer,
	type CachedFlightsRequest,
	type CachedFlightsTrip
} from '$lib/utils/cached-flights';
import { shiftDate } from '$lib/utils/flight-search';
import { isDateRangeValid, isValidDate } from '$lib/utils/validation';

/** A search covers at most 90 days, and the flight home can be the day after. */
const MAX_SPAN_DAYS = 91;
/** About 6MB of JSON. Anything past it is left out, and the client looks it up as usual. */
const MAX_ANSWERS = 2000;

const isList = (value: unknown, max: number): value is unknown[] =>
	Array.isArray(value) && value.length > 0 && value.length <= max;
const isIata = (value: unknown): value is string =>
	typeof value === 'string' && IATA_RE.test(value);
const isDate = (value: unknown): value is string => typeof value === 'string' && isValidDate(value);

/** Returns a message saying what is wrong, or null for a valid request. */
function findProblem(body: Partial<Record<keyof CachedFlightsRequest, unknown>> | null) {
	if (typeof body !== 'object' || body === null) return 'Expected a JSON object';
	const { origins, firstDay, lastDay, currency, maxStops, trips } = body;
	if (!isList(origins, LIMITS.origins) || !origins.every(isIata)) {
		return `Invalid origins (1 to ${LIMITS.origins} IATA codes)`;
	}
	if (
		!Number.isInteger(firstDay) ||
		!Number.isInteger(lastDay) ||
		(firstDay as number) < 0 ||
		(lastDay as number) < (firstDay as number) ||
		(lastDay as number) >= LIMITS.days
	) {
		return `Invalid firstDay or lastDay (0 to ${LIMITS.days - 1})`;
	}
	if (currency !== undefined && !isSupportedCurrency(currency as string)) {
		return 'Unsupported currency (allowed: USD, EUR, GBP, CAD, AUD, JPY)';
	}
	if (maxStops !== undefined && !isAllowedMaxStops(maxStops as number)) {
		return 'Invalid maxStops (allowed: 0, 1, 2)';
	}
	if (!isList(trips, LIMITS.trips)) return `Invalid trips (1 to ${LIMITS.trips})`;
	const dates: string[] = [];
	for (const trip of trips as Array<Partial<Record<keyof CachedFlightsTrip, unknown>> | null>) {
		if (!isDate(trip?.startDate) || !isDate(trip.returnDate)) {
			return 'Invalid trip dates (YYYY-MM-DD)';
		}
		if (!isList(trip.airports, LIMITS.airports) || !trip.airports.every(isIata)) {
			return `Invalid trip airports (1 to ${LIMITS.airports} IATA codes)`;
		}
		dates.push(trip.startDate, trip.returnDate);
	}
	dates.sort();
	if (!isDateRangeValid(dates[0], dates[dates.length - 1], MAX_SPAN_DAYS)) {
		return `Trips too far apart. Maximum span is ${MAX_SPAN_DAYS} days`;
	}
	return null;
}

/**
 * POST /api/flights/cached
 * Answers many round-trip lookups at once, from the cache only: it never contacts
 * Google. Each answer is what /api/flights would return for that route right now.
 * Routes with nothing cached are left out, and the client asks /api/flights for them.
 * Request: CachedFlightsRequest. Response: { answers: CachedFlightsAnswer[] }
 * Errors: 400 (bad request body)
 */
export const POST: RequestHandler = async ({ request }) => {
	const body = await request.json().catch(() => null);
	const problem = findProblem(body);
	if (problem) return apiError('INVALID_PARAMETER', problem, 400);
	const { origins, firstDay, lastDay, trips, maxStops, currency } = body as CachedFlightsRequest;
	const currencyCode = currency ?? DEFAULT_CURRENCY;
	const currencySuffix = currencyKeySuffix(currencyCode);

	const startDates = trips.map((t) => t.startDate).sort();
	const firstDeparture = shiftDate(startDates[0], -lastDay);
	const lastDeparture = shiftDate(startDates[startDates.length - 1], -firstDay);

	// Most routes a search could ask about aren't cached. One index scan per airport
	// pair finds those that are, instead of three failed reads per route and date.
	const cachedRoutes = new Map<string, Set<string>>();
	const listCachedRoutes = (origin: string, destination: string): Set<string> => {
		const pair = `${origin}:${destination}`;
		let routes = cachedRoutes.get(pair);
		if (!routes) {
			routes = new Set();
			for (const prefix of Object.values(FLIGHT_KEY_PREFIXES)) {
				// ';' sorts right after ':', so this takes in every return date on the last day.
				const until = `${prefix}${pair}:${lastDeparture};`;
				for (const key of listCacheKeys(`${prefix}${pair}:${firstDeparture}`, until)) {
					routes.add(key.slice(prefix.length));
				}
			}
			cachedRoutes.set(pair, routes);
		}
		return routes;
	};

	const answer = (
		origin: string,
		destination: string,
		departDate: string,
		returnDate: string
	): CachedFlightsAnswer | null => {
		const route = flightRouteKey(origin, destination, departDate, returnDate);
		if (!listCachedRoutes(origin, destination).has(route + currencySuffix)) return null;
		// Same order as /api/flights: flights, then known empty, then failed.
		const keys = flightCacheKeys(route + currencySuffix);
		const hit = getCacheEntry<FlightSearchResult>(keys.hit);
		const empty = hit ? null : getCacheEntry<boolean>(keys.empty);
		const entry = hit ?? empty ?? getCacheEntry<boolean>(keys.fail);
		if (!entry) return null;

		const expiresInMs = entry.expiresAt - Date.now();
		const link = {
			fallbackUrl: googleFlightsUrl(
				origin,
				destination,
				departDate,
				returnDate,
				currencyCode,
				maxStops
			),
			pricingMode: 'round-trip-total'
		};
		if (hit || empty) {
			const result = hit?.value ?? emptyFlightResult();
			return { route, status: 200, expiresInMs, body: { ...result, ...link } };
		}
		const error = { error: 'Flight data temporarily unavailable', code: 'SCRAPE_UNAVAILABLE' };
		return { route, status: 503, expiresInMs, body: { ...error, ...link } };
	};

	const answers = new Map<string, CachedFlightsAnswer>();
	const nextTurn = takeTurns();
	for (const { startDate, returnDate, airports } of trips) {
		for (let day = firstDay; day <= lastDay; day++) {
			const departDate = shiftDate(startDate, -day);
			for (const origin of origins) {
				for (const destination of airports) {
					if (destination === origin || answers.size >= MAX_ANSWERS) continue;
					if (answers.has(flightRouteKey(origin, destination, departDate, returnDate))) continue;
					const found = answer(origin, destination, departDate, returnDate);
					if (found) answers.set(found.route, found);
				}
			}
		}
		await nextTurn();
	}
	return json({ answers: [...answers.values()] });
};
