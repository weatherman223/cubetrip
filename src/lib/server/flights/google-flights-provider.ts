import type { FlightProvider, FlightSearchRequestOptions, FlightSearchResult } from './types';
import { encodeFlightSearch } from './protobuf-encoder';
import { fetchFlightPage } from './http-client';
import { parseFlightResponse } from './response-parser';
import { flightQueue, QueueFullError } from './request-queue';
import { logger } from '$lib/server/logger';

export class GoogleFlightsProtobufProvider implements FlightProvider {
	async searchFlights(
		origin: string,
		destination: string,
		departDate: string,
		returnDate?: string,
		currency = 'USD',
		options?: FlightSearchRequestOptions
	): Promise<FlightSearchResult> {
		try {
			const tfs = options?.selectedOutboundSegments?.length
				? encodeFlightSearch(origin, destination, departDate, returnDate, {
						selectedOutboundSegments: options.selectedOutboundSegments
					})
				: encodeFlightSearch(origin, destination, departDate, returnDate);

			// Run both HTTP fetch and parse inside enqueue so HTTP 200 bot-check /
			// throttling pages (FlightParseError) trigger RequestQueue backoff.
			const flights = await flightQueue.enqueue(async () => {
				const html = await fetchFlightPage(tfs, currency);
				return parseFlightResponse(html, currency);
			});

			flights.sort((a, b) => a.price - b.price);

			return {
				flights,
				fetchedAt: new Date().toISOString()
			};
		} catch (err) {
			// All errors propagate: the route maps QueueFullError to 429 and
			// everything else (fetch failure, timeout, FlightParseError) to the
			// transient failKey + 503 path. Swallowing errors into {flights: []}
			// here would make a failed scrape indistinguishable from a genuinely
			// empty route and cache it as sticky no-inventory.
			if (!(err instanceof QueueFullError)) {
				logger.error({ err, origin, destination }, 'flight search failed');
			}
			throw err;
		}
	}
}
