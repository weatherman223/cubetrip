import type { FlightProvider, FlightResult, FlightSearchResult } from './types';

const AIRLINES = [
	'United Airlines',
	'Delta Air Lines',
	'American Airlines',
	'Southwest Airlines',
	'JetBlue Airways'
];

const CURRENCY_RATES: Record<string, number> = {
	USD: 1,
	EUR: 0.92,
	GBP: 0.85,
	CAD: 1.38,
	AUD: 1.5,
	JPY: 150
};

const MOCK_FLIGHTS: Array<{
	priceBase: number;
	airlineIndex: number;
	departHour: number;
	durationMin: number;
	stops: number;
}> = [
	{ priceBase: 187, airlineIndex: 0, departHour: 6, durationMin: 195, stops: 0 },
	{ priceBase: 243, airlineIndex: 1, departHour: 9, durationMin: 310, stops: 1 },
	{ priceBase: 159, airlineIndex: 3, departHour: 12, durationMin: 180, stops: 0 },
	{ priceBase: 412, airlineIndex: 2, departHour: 15, durationMin: 255, stops: 0 },
	{ priceBase: 534, airlineIndex: 4, departHour: 18, durationMin: 385, stops: 1 },
	{ priceBase: 135, airlineIndex: 4, departHour: 20, durationMin: 465, stops: 2 },
	{ priceBase: 295, airlineIndex: 1, departHour: 16, durationMin: 420, stops: 2 }
];

/** Simple deterministic hash from a string to vary prices per route. */
function simpleHash(s: string): number {
	let hash = 0;
	for (let i = 0; i < s.length; i++) {
		hash = (hash * 31 + s.charCodeAt(i)) | 0;
	}
	return Math.abs(hash);
}

export class MockProvider implements FlightProvider {
	async searchFlights(
		origin: string,
		destination: string,
		departDate: string,
		returnDate?: string,
		currency = 'USD'
	): Promise<FlightSearchResult> {
		const normalizedCurrency = currency.toUpperCase();
		const rate = CURRENCY_RATES[normalizedCurrency] ?? 1;
		const tripFactor = returnDate ? 1 : 0.6;
		const minUsd = returnDate ? 99 : 59;
		const seed = simpleHash(`${origin}:${destination}:${departDate}`);
		const [y, m, d] = departDate.split('-').map(Number);

		const flights: FlightResult[] = MOCK_FLIGHTS.map((template, i) => {
			// Vary price deterministically per route
			const priceOffset = ((seed + i * 37) % 120) - 60;
			const baseUsd = Math.max(minUsd, Math.round((template.priceBase + priceOffset) * tripFactor));
			const price = Math.max(1, Math.round(baseUsd * rate));

			const departMs = Date.UTC(y, m - 1, d, template.departHour, 0, 0);
			const arrivalMs = departMs + template.durationMin * 60 * 1000;

			return {
				price,
				currency: normalizedCurrency,
				airline: AIRLINES[template.airlineIndex],
				departureTime: new Date(departMs).toISOString().slice(0, 19),
				arrivalTime: new Date(arrivalMs).toISOString().slice(0, 19),
				duration: template.durationMin,
				stops: template.stops,
				origin,
				destination
			};
		});

		// Sort by price ascending
		flights.sort((a, b) => a.price - b.price);

		return {
			flights,
			fetchedAt: new Date().toISOString()
		};
	}
}
