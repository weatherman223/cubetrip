import { buildFlightsUrl, encodeFlightSearch } from './protobuf-encoder';
import type { FlightSearchResult } from './types';

// Rules shared by /api/flights and /api/flights/cached, so both accept the same
// input, read the same cache rows and hand out the same Google Flights link.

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

export const FLIGHT_KEY_PREFIXES = {
	/** Flights were found. */
	hit: 'flights:',
	/** The scrape worked but the route has no flights. */
	empty: 'flights:empty:',
	/** The scrape failed. */
	fail: 'flights:fail:'
} as const;

/** The part after the prefix is the same for all three kinds of row. */
export function flightCacheKeys(suffix: string) {
	return {
		hit: FLIGHT_KEY_PREFIXES.hit + suffix,
		empty: FLIGHT_KEY_PREFIXES.empty + suffix,
		fail: FLIGHT_KEY_PREFIXES.fail + suffix
	};
}

/** What a cached "no flights" row answers with. */
export function emptyFlightResult(): FlightSearchResult {
	return { flights: [], fetchedAt: new Date().toISOString() };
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
