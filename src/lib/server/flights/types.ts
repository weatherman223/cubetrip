export interface FlightSegmentRef {
	from: string;
	to: string;
	date: string;
	airline: string;
	flightNumber: string;
}

export interface FlightResult {
	price: number;
	/** Price currency ISO-4217 code (e.g., "USD", "EUR", "JPY"). */
	currency: string;
	airline: string;
	departureTime: string;
	arrivalTime: string;
	duration: number;
	stops: number;
	origin: string;
	destination: string;
	segments?: FlightSegmentRef[];
	bookingUrl?: string;
}

export interface FlightSearchResult {
	flights: FlightResult[];
	fetchedAt: string;
}

export interface FlightSearchRequestOptions {
	selectedOutboundSegments?: FlightSegmentRef[];
}

export interface FlightProvider {
	searchFlights(
		origin: string,
		destination: string,
		departDate: string,
		returnDate?: string,
		currency?: string,
		options?: FlightSearchRequestOptions
	): Promise<FlightSearchResult>;
}
