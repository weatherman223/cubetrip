import type { FlightResult } from '$lib/server/flights/types';

export interface Airport {
	iata: string;
	name: string;
	latitude: number;
	longitude: number;
	city: string;
	country: string;
}

export interface AirportFlight {
	flight: FlightResult;
	fetchedAt: string;
	fallbackUrl: string | null;
	/** Days before the competition start date that the outbound flight departs (1 = day before, 2 = two days before, ...). */
	daysBefore: number;
}

export interface FailedAirportProbe {
	origin: string;
	destination: string;
	fallbackUrl: string | null;
	daysBefore?: number[];
}

export interface CompFlightData {
	/** Flight from the nearest airport to the competition with availability */
	primary: AirportFlight | null;
	/** A different (typically farther) destination airport with a cheaper flight */
	cheaperAlt: AirportFlight | null;
	/** Same destination as primary but cheaper from a secondary home airport */
	cheaperFromAlt: AirportFlight | null;
	fallbackUrl: string | null;
	/** Nearest airport IATA when primary flight uses a farther fallback airport */
	nearestAirportIata?: string;
	/** Routes that errored during search (so user can manually refresh) */
	failedAirports?: FailedAirportProbe[];
	/**
	 * Every lookup that errored, one per route and day. Unlike `failedAirports` this includes
	 * days whose route worked on another day: the fare shown may then be too high.
	 */
	failedLookups?: FailedAirportProbe[];
	itineraries?: AirportFlight[];
	/** Of all fares found: the latest arrival that counted as in time, and the earliest as late */
	decidingArrivals?: { inTime?: string; late?: string };
	/** Every route and departure day with flights, also those left out of `itineraries` */
	servedRoutes?: string[];
	returnDateUsed?: string;
	returnItineraries?: FlightResult[];
	returnRoute?: { origin: string; destination: string } | null;
	returnOutboundKey?: string | null;
	returnPricingMode?: 'round-trip-total' | 'one-way' | null;
	returnFallbackUrl?: string | null;
	returnRoundTripUrl?: string | null;
	returnError?: string | null;
	currency?: string;
}
