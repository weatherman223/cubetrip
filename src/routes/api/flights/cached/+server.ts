import type { RequestHandler } from './$types';
import {
	DEFAULT_CURRENCY,
	IATA_RE,
	currencyKeySuffix,
	googleFlightsUrl,
	isAllowedMaxStops,
	isSupportedCurrency,
	readCachedAnswer
} from '$lib/server/flights/route-cache';
import { createLane } from '$lib/server/take-turns';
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
/** The largest valid request is under 8KB. */
const MAX_REQUEST_CHARS = 10_000;
/** An ordinary answer is about 1MB. Anything past this is left out and looked up as usual. */
const MAX_ANSWER_CHARS = 3_000_000;
/** Ordinary requests take about 30ms each, so the last in line waits about 0.6s. */
const MAX_IN_LINE = 20;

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
	const days = (lastDay as number) - (firstDay as number) + 1;
	if (trips.length * origins.length * days > LIMITS.work) {
		return `Too much for one request (trips x origins x days up to ${LIMITS.work})`;
	}
	dates.sort();
	if (!isDateRangeValid(dates[0], dates[dates.length - 1], MAX_SPAN_DAYS)) {
		return `Trips too far apart. Maximum span is ${MAX_SPAN_DAYS} days`;
	}
	return null;
}

function* listRoutes({ origins, firstDay, lastDay, trips }: CachedFlightsRequest) {
	for (const { startDate, returnDate, airports } of trips) {
		for (let day = firstDay; day <= lastDay; day++) {
			const departDate = shiftDate(startDate, -day);
			for (const origin of origins) {
				for (const destination of airports) {
					if (destination !== origin) yield { origin, destination, departDate, returnDate };
				}
			}
		}
	}
}

/**
 * Collects the answers as JSON text, a route at a time, so that neither reading nor
 * writing a large answer blocks other requests.
 */
function* answerAll(search: CachedFlightsRequest): Generator<void, string> {
	const { currency = DEFAULT_CURRENCY, maxStops } = search;
	const answers = new Map<string, string>();
	let length = 0;
	for (const { origin, destination, departDate, returnDate } of listRoutes(search)) {
		yield;
		const route = flightRouteKey(origin, destination, departDate, returnDate);
		if (answers.has(route)) continue;

		const cached = readCachedAnswer(route + currencyKeySuffix(currency), () => ({
			fallbackUrl: googleFlightsUrl(
				origin,
				destination,
				departDate,
				returnDate,
				currency,
				maxStops
			),
			pricingMode: 'round-trip-total'
		}));
		if (!cached) continue;
		const { status, body, expiresAt } = cached;
		const text = JSON.stringify({
			route,
			status,
			body,
			expiresInMs: expiresAt - Date.now()
		} satisfies CachedFlightsAnswer);
		length += text.length;
		if (length > MAX_ANSWER_CHARS) break;
		answers.set(route, text);
	}
	return `{"answers":[${[...answers.values()].join(',')}]}`;
}

const lane = createLane();

/**
 * POST /api/flights/cached
 * Answers many round-trip lookups at once, from the cache only: it never contacts
 * Google. Each answer is what /api/flights would return for that route right now.
 * Routes with nothing cached are left out, and the client asks /api/flights for them.
 * Request: CachedFlightsRequest. Response: { answers: CachedFlightsAnswer[] }
 * Errors: 400 (bad request body), 429 (too many of these requests waiting)
 */
export const POST: RequestHandler = async ({ request }) => {
	let search: unknown = null;
	try {
		const text = await request.text();
		if (text.length <= MAX_REQUEST_CHARS) search = JSON.parse(text);
	} catch {
		// Reported as invalid below.
	}
	const problem = findProblem(search as CachedFlightsRequest | null);
	if (problem) return apiError('INVALID_PARAMETER', problem, 400);
	if (lane.length > MAX_IN_LINE) {
		return apiError('QUEUE_FULL', 'Too many requests for cached flights', 429, undefined, {
			'Retry-After': '1'
		});
	}
	const text = await lane.run(answerAll(search as CachedFlightsRequest));
	return new Response(text, { headers: { 'Content-Type': 'application/json' } });
};
