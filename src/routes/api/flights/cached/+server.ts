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
import { isValidDate } from '$lib/utils/validation';

/** The largest valid request is under 8KB. */
const MAX_REQUEST_BYTES = 10_000;
/** An ordinary answer is about 1MB. Anything past this is left out and looked up as usual. */
const MAX_ANSWER_CHARS = 3_000_000;
/** Ordinary requests take about 30ms each, so the last in line waits about 0.6s. */
const MAX_IN_LINE = 20;

const isIata = (value: unknown): value is string =>
	typeof value === 'string' && IATA_RE.test(value);
const isDate = (value: unknown) => typeof value === 'string' && isValidDate(value);
const isDay = (value: unknown): value is number =>
	Number.isInteger(value) && (value as number) >= 0 && (value as number) < LIMITS.days;

function isList<T>(
	value: unknown,
	max: number,
	isItem: (item: unknown) => item is T
): value is T[] {
	return Array.isArray(value) && value.length > 0 && value.length <= max && value.every(isItem);
}

function isTrip(value: unknown): value is CachedFlightsTrip {
	const trip = value as Partial<CachedFlightsTrip> | null;
	return (
		isDate(trip?.startDate) &&
		isDate(trip?.returnDate) &&
		isList(trip?.airports, LIMITS.airports, isIata)
	);
}

/** Checks inputs as strictly as /api/flights, and that it's no more work than an ordinary search. */
function isValidRequest(body: unknown): body is CachedFlightsRequest {
	const { origins, firstDay, lastDay, currency, maxStops, trips } =
		(body as Partial<CachedFlightsRequest> | null) ?? {};
	return (
		isList(origins, LIMITS.origins, isIata) &&
		isList(trips, LIMITS.trips, isTrip) &&
		isDay(firstDay) &&
		isDay(lastDay) &&
		firstDay <= lastDay &&
		trips.length * origins.length * (lastDay - firstDay + 1) <= LIMITS.work &&
		(currency === undefined || isSupportedCurrency(currency)) &&
		(maxStops === undefined || isAllowedMaxStops(maxStops))
	);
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

		const getLinks = () => ({
			fallbackUrl: googleFlightsUrl(
				origin,
				destination,
				departDate,
				returnDate,
				currency,
				maxStops
			),
			pricingMode: 'round-trip-total'
		});
		const cached = readCachedAnswer(route + currencyKeySuffix(currency), getLinks, {
			acceptStale: true
		});
		if (!cached) continue;
		const { status, body, expiresAt } = cached;
		const expiresInMs = expiresAt - Date.now();
		const answer: CachedFlightsAnswer = { route, status, body, expiresInMs };
		const text = JSON.stringify(answer);
		length += text.length;
		if (length > MAX_ANSWER_CHARS) break;
		answers.set(route, text);
	}
	return `{"answers":[${[...answers.values()].join(',')}]}`;
}

/**
 * Parses the body, reading no further than a valid request goes. The server's own limit
 * can be raised, and doesn't apply to bodies sent without a length.
 */
async function readSearch(request: Request): Promise<unknown> {
	if (Number(request.headers.get('content-length')) > MAX_REQUEST_BYTES) return null;
	// Node can loop over a body, but TypeScript's browser types don't know that.
	const body = request.body as unknown as AsyncIterable<Uint8Array> | null;
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of body ?? []) {
		size += chunk.length;
		if (size > MAX_REQUEST_BYTES) return null;
		chunks.push(chunk);
	}
	return JSON.parse(Buffer.concat(chunks).toString());
}

const lane = createLane();

/**
 * POST /api/flights/cached
 * Answers many round-trip lookups at once, from the cache only: it never contacts
 * Google. Each answer is what /api/flights?stale=1 would return for that route right now.
 * Routes with nothing cached are left out, and the client asks /api/flights for them.
 * Request: CachedFlightsRequest. Response: { answers: CachedFlightsAnswer[] }
 * Errors: 400 (bad request body), 429 (too many of these requests waiting)
 */
export const POST: RequestHandler = async ({ request }) => {
	const search = await readSearch(request).catch(() => null);
	if (!isValidRequest(search)) return apiError('INVALID_PARAMETER', 'Invalid request', 400);
	if (lane.length > MAX_IN_LINE) {
		return apiError('QUEUE_FULL', 'Too many requests for cached flights', 429, undefined, {
			'Retry-After': '1'
		});
	}
	const text = await lane.run(answerAll(search));
	return new Response(text, { headers: { 'Content-Type': 'application/json' } });
};
