import { getCacheEntry, MAX_STALE, TTL } from '$lib/server/cache';
import { buildFlightsUrl, encodeFlightSearch } from './protobuf-encoder';
import type { FlightResult, FlightSearchResult } from './types';

// Rules shared by /api/flights and /api/flights/cached, so both accept the same
// input and give the same answer for whatever is in the cache.

export const IATA_RE = /^[A-Z]{3}$/;
export const DEFAULT_CURRENCY = 'USD';
const SUPPORTED_CURRENCIES = new Set(['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY']);
const ALLOWED_MAX_STOPS = new Set([0, 1, 2]);

export function isSupportedCurrency(currency: string): boolean {
	return SUPPORTED_CURRENCIES.has(currency);
}

export function isAllowedMaxStops(maxStops: number): boolean {
	return ALLOWED_MAX_STOPS.has(maxStops);
}

export function flightCacheKeys(suffix: string) {
	return {
		/** Flights were found. */
		hit: `flights:${suffix}`,
		/** The scrape worked but the route has no flights. */
		empty: `flights:empty:${suffix}`,
		/** The scrape failed. */
		fail: `flights:fail:${suffix}`
	};
}

export interface CachedAnswer {
	status: 200 | 503;
	body: object;
	/** Epoch milliseconds; still valid at exactly this time. */
	expiresAt: number;
}

/**
 * The one place that turns cached rows into an answer. Flights win over "no flights",
 * which wins over a failed scrape. Null means the route has to be looked up.
 * `getLinks` only runs for routes that have an answer. `acceptStale` also takes an
 * expired "no flights", marked `stale`: ahead of a failed scrape, so that a failed check
 * doesn't replace the old answer.
 */
export function readCachedAnswer(
	keySuffix: string,
	getLinks: () => { fallbackUrl: string; roundTripFallbackUrl?: string; pricingMode: string },
	{
		enrich = (flights) => flights,
		acceptStale = false
	}: { enrich?: (flights: FlightResult[]) => FlightResult[]; acceptStale?: boolean } = {}
): CachedAnswer | null {
	const keys = flightCacheKeys(keySuffix);
	const hit = getCacheEntry<FlightSearchResult>(keys.hit);
	if (hit) {
		const body = { ...hit.value, flights: enrich(hit.value.flights), ...getLinks() };
		return { status: 200, body, expiresAt: hit.expiresAt };
	}
	const empty = getCacheEntry<unknown>(keys.empty, acceptStale ? MAX_STALE.FLIGHTS_EMPTY : 0);
	if (empty && empty.expiresAt < Date.now()) {
		const fetchedAt = new Date(empty.expiresAt - TTL.FLIGHTS_EMPTY).toISOString();
		const body = { flights: [], fetchedAt, stale: true, ...getLinks() };
		return { status: 200, body, expiresAt: empty.expiresAt + MAX_STALE.FLIGHTS_EMPTY };
	}
	if (empty) {
		// The row is `true`, or the time the route was checked.
		const fetchedAt = typeof empty.value === 'string' ? empty.value : new Date().toISOString();
		const body = { flights: [], fetchedAt, ...getLinks() };
		return { status: 200, body, expiresAt: empty.expiresAt };
	}
	const failed = getCacheEntry<boolean>(keys.fail);
	if (failed) {
		const error = { error: 'Flight data temporarily unavailable', code: 'SCRAPE_UNAVAILABLE' };
		return { status: 503, body: { ...error, ...getLinks() }, expiresAt: failed.expiresAt };
	}
	return null;
}

export function currencyKeySuffix(currency: string): string {
	return currency === DEFAULT_CURRENCY ? '' : `:${currency}`;
}

/** Google Flights link for a route. Stops only affect the link, never the cached flights. */
export function googleFlightsUrl(
	origin: string,
	destination: string,
	departDate: string,
	returnDate: string | undefined,
	currency: string,
	maxStops?: number
): string {
	const tfs =
		maxStops !== undefined
			? encodeFlightSearch(origin, destination, departDate, returnDate, { maxStops })
			: encodeFlightSearch(origin, destination, departDate, returnDate);
	return buildFlightsUrl(tfs, currency);
}
