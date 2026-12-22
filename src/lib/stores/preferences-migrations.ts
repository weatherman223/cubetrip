export const PREFS_SCHEMA_VERSION = 6;

export const SUPPORTED_CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'JPY'] as const;
export type SupportedCurrency = (typeof SUPPORTED_CURRENCIES)[number];
export type EventMatchMode = 'any' | 'all';

const MAX_DISTANCE_KM = 20037;

function clampBufferMinutes(value: unknown, fallback: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
	const clamped = Math.round(Math.min(360, Math.max(0, value)));
	return clamped === 0 ? 0 : clamped;
}

type PrefsMigration = (data: Record<string, unknown>) => Record<string, unknown>;

const prefsMigrations: PrefsMigration[] = [
	// v0 -> v1: If homeAirport is set but coordinates are missing, clear all three
	// so the user re-selects (which sets all three atomically).
	(data) => {
		if (data.homeAirport != null && (data.homeLatitude == null || data.homeLongitude == null)) {
			data.homeAirport = null;
			data.homeLatitude = null;
			data.homeLongitude = null;
		}
		return data;
	},
	// v1 -> v2: Introduce maxDaysBeforeComp. Default is 3 so long-haul flights
	// (e.g. US -> Europe) have a chance to arrive before the competition starts.
	(data) => {
		if (
			typeof data.maxDaysBeforeComp !== 'number' ||
			data.maxDaysBeforeComp < 1 ||
			data.maxDaysBeforeComp > 7
		) {
			data.maxDaysBeforeComp = 3;
		}
		return data;
	},
	// v2 -> v3: Introduce maxDistanceKm and allowedCountries. Defaults preserve
	// existing behavior: max distance = no limit, no country allowlist.
	(data) => {
		if (typeof data.maxDistanceKm !== 'number' || data.maxDistanceKm <= 0) {
			data.maxDistanceKm = MAX_DISTANCE_KM;
		}
		if (!Array.isArray(data.allowedCountries)) {
			data.allowedCountries = [];
		}
		return data;
	},
	// v3 -> v4: Introduce flight pricing/stop filters, event match mode, and travel buffers.
	(data) => {
		if (
			typeof data.currency !== 'string' ||
			!(SUPPORTED_CURRENCIES as readonly string[]).includes(data.currency)
		) {
			data.currency = 'USD';
		}
		if (
			typeof data.maxPrice !== 'number' ||
			!Number.isFinite(data.maxPrice) ||
			data.maxPrice <= 0
		) {
			data.maxPrice = null;
		}
		if (data.maxStops !== 0 && data.maxStops !== 1) {
			data.maxStops = null;
		}
		if (data.eventMatchMode !== 'any' && data.eventMatchMode !== 'all') {
			data.eventMatchMode = 'any';
		}
		if (typeof data.allowSameDayReturn !== 'boolean') {
			data.allowSameDayReturn = false;
		}
		data.arrivalBufferMinutes = clampBufferMinutes(data.arrivalBufferMinutes, 90);
		data.departureBufferMinutes = clampBufferMinutes(data.departureBufferMinutes, 120);
		return data;
	},
	// v4 -> v5: Introduce allowSameDayArrival (off by default).
	(data) => {
		if (typeof data.allowSameDayArrival !== 'boolean') {
			data.allowSameDayArrival = false;
		}
		return data;
	},
	// v5 -> v6: Introduce hideWaitlist (off by default).
	(data) => {
		if (typeof data.hideWaitlist !== 'boolean') {
			data.hideWaitlist = false;
		}
		return data;
	}
];

export function migratePrefs(data: Record<string, unknown>): Record<string, unknown> {
	const version = typeof data.schemaVersion === 'number' ? data.schemaVersion : 0;
	let result = data;
	for (let v = version; v < PREFS_SCHEMA_VERSION; v++) {
		result = prefsMigrations[v](result);
	}
	result.schemaVersion = PREFS_SCHEMA_VERSION;
	return result;
}
