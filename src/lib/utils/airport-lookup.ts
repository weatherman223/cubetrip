import airports from '$lib/data/airports.json';
import type { Airport } from '$lib/types';
import { haversine } from './distance';

const airportList = airports as Airport[];

// Airport positions as points on a unit sphere: x, y, z for each airport in turn.
// Straight-line distance between points ranks airports exactly like great-circle
// distance does, without any trigonometry per airport.
const airportPoints = new Float64Array(airportList.length * 3);
airportList.forEach((a, i) => airportPoints.set(toPoint(a.latitude, a.longitude), i * 3));

function toPoint(lat: number, lng: number): [number, number, number] {
	const phi = (lat * Math.PI) / 180;
	const lambda = (lng * Math.PI) / 180;
	return [Math.cos(phi) * Math.cos(lambda), Math.cos(phi) * Math.sin(lambda), Math.sin(phi)];
}

// Memoize by rounded coordinates — competitions in the same area share results
const lookupCache = new Map<string, { airport: Airport; distanceKm: number }[]>();
const nearbyCache = new Map<string, Airport[]>();

function cacheKey(lat: number, lng: number, count: number): string {
	// Exact, unlike nearbyCache: with rounding, neighbours got the list of whichever was
	// looked up first, so airports and fares depended on the order competitions load in.
	return `${lat},${lng},${count}`;
}

/**
 * Rank airports for autocomplete: exact IATA match first, then IATA prefix,
 * then city/name substring. Case-insensitive; queries under 2 chars return [].
 */
export function searchAirports(query: string, limit = 10): Airport[] {
	const q = query.trim().toLowerCase();
	if (q.length < 2) return [];
	const exact: Airport[] = [];
	const prefix: Airport[] = [];
	const other: Airport[] = [];
	for (const a of airportList) {
		const iata = a.iata.toLowerCase();
		if (iata === q) exact.push(a);
		else if (iata.startsWith(q)) prefix.push(a);
		else if (a.city.toLowerCase().includes(q) || a.name.toLowerCase().includes(q)) other.push(a);
	}
	return [...exact, ...prefix, ...other].slice(0, limit);
}

/**
 * Find the N nearest airports to a given coordinate, sorted by distance.
 * Results are memoized by exact (lat, lng) to avoid redundant scans.
 */
export function findNearestAirports(
	lat: number,
	lng: number,
	count: number
): { airport: Airport; distanceKm: number }[] {
	const key = cacheKey(lat, lng, count);
	const cached = lookupCache.get(key);
	if (cached) return cached;

	// Keep only the closest `count` while scanning. Sorting all 4,000 airports instead
	// took over 1ms, for every competition in a search.
	const [x, y, z] = toPoint(lat, lng);
	const closest: number[] = [];
	const gaps: number[] = [];
	for (let i = 0; i < airportList.length; i++) {
		const dx = airportPoints[i * 3] - x;
		const dy = airportPoints[i * 3 + 1] - y;
		const dz = airportPoints[i * 3 + 2] - z;
		const gap = dx * dx + dy * dy + dz * dz;
		if (closest.length === count && !(gap < gaps[count - 1])) continue;
		let at = closest.length;
		while (at > 0 && gap < gaps[at - 1]) at--;
		closest.splice(at, 0, i);
		gaps.splice(at, 0, gap);
		if (closest.length > count) {
			closest.pop();
			gaps.pop();
		}
	}
	const result = closest.map((i) => ({
		airport: airportList[i],
		distanceKm: haversine(lat, lng, airportList[i].latitude, airportList[i].longitude)
	}));

	lookupCache.set(key, result);
	return result;
}

/**
 * Find all airports within `radiusKm` of a coordinate, sorted by distance ascending.
 * Excludes any IATA codes in `excludeIatas` (typically the primary home + airports
 * the user has already added as extra origins). Memoizes on rounded coordinates and
 * radius — the exclude set is applied after cache lookup so adding/removing a chip
 * doesn't invalidate the scan.
 */
export function findNearbyAirports(
	lat: number,
	lng: number,
	radiusKm: number,
	excludeIatas: string[] = []
): Airport[] {
	const key = `${lat.toFixed(1)},${lng.toFixed(1)},${radiusKm}`;
	let candidates = nearbyCache.get(key);
	if (!candidates) {
		candidates = airportList
			.map((a) => ({ airport: a, distanceKm: haversine(lat, lng, a.latitude, a.longitude) }))
			.filter((x) => x.distanceKm <= radiusKm)
			.sort((a, b) => a.distanceKm - b.distanceKm)
			.map((x) => x.airport);
		nearbyCache.set(key, candidates);
	}
	if (excludeIatas.length === 0) return candidates;
	const excluded = new Set(excludeIatas);
	return candidates.filter((a) => !excluded.has(a.iata));
}
