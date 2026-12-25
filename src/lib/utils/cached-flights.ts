/**
 * Loads flights the server already has cached, many competitions per request,
 * so repeating a search doesn't take one request per route.
 *
 * Strictly a shortcut: any route missing here is looked up through /api/flights,
 * so a failed, slow or incomplete batch only costs time, never results.
 */

/** One competition's lookups: every airport on every departure day, all sharing a return date. */
export interface CachedFlightsTrip {
	startDate: string;
	returnDate: string;
	airports: string[];
}

/** Body of POST /api/flights/cached. */
export interface CachedFlightsRequest {
	origins: string[];
	/** Days before each startDate to look at, inclusive. */
	firstDay: number;
	lastDay: number;
	currency?: string;
	maxStops?: number;
	trips: CachedFlightsTrip[];
}

/** What /api/flights would answer for one route right now, and for how much longer. */
export interface CachedFlightsAnswer<Body = unknown> {
	route: string;
	status: 200 | 503;
	body: Body;
	expiresInMs: number;
}

/** Most the server accepts per request. */
export const CACHED_FLIGHTS_LIMITS = { trips: 40, origins: 10, airports: 20, days: 8 } as const;

export function flightRouteKey(
	origin: string,
	destination: string,
	departDate: string,
	returnDate: string
): string {
	return `${origin}:${destination}:${departDate}:${returnDate}`;
}

// More homes mean more flights per competition, so batches shrink to keep each
// response about the same size.
const TRIPS_PER_BATCH = CACHED_FLIGHTS_LIMITS.trips;
const MIN_TRIPS_PER_BATCH = 5;
/** Batches requested beyond the one being searched, so only the first is ever waited for. */
const BATCHES_AHEAD = 2;
/** A healthy server answers in milliseconds. Past this, look routes up one by one. */
const RESPONSE_TIMEOUT_MS = 3000;
/** Generous, because on a slow connection the flights themselves take a while to arrive. */
const DOWNLOAD_TIMEOUT_MS = 15_000;

// When each route was last refreshed on demand. A batch requested before that
// holds the old flights and must not bring them back.
const refreshedAt = new Map<string, number>();

export function noteRouteRefreshed(route: string): void {
	refreshedAt.set(route, Date.now());
}

export interface CachedFlights<Comp, Body = unknown> {
	/** Resolves when this competition's cached flights are in, or aren't coming. Never rejects. */
	ready(comp: Comp): Promise<void>;
	/** The cached answer for a route, or undefined if it has to be looked up. */
	get(route: string): Pick<CachedFlightsAnswer<Body>, 'status' | 'body'> | undefined;
}

export function loadCachedFlights<Comp extends { id: string }, Body = unknown>(
	comps: Comp[],
	search: Omit<CachedFlightsRequest, 'trips'>,
	options: {
		describeTrip: (comp: Comp) => CachedFlightsTrip;
		/** Leave out competitions that won't be searched. Checked when each batch is requested. */
		isSkipped?: (comp: Comp) => boolean;
		signal?: AbortSignal;
	}
): CachedFlights<Comp, Body> {
	const { describeTrip, isSkipped, signal } = options;
	const origins = search.origins.slice(0, CACHED_FLIGHTS_LIMITS.origins);
	const batchSize = Math.max(MIN_TRIPS_PER_BATCH, Math.floor(TRIPS_PER_BATCH / origins.length));

	const answers = new Map<
		string,
		CachedFlightsAnswer<Body> & { requestedAt: number; expiresAt: number }
	>();
	const unrequested = new Map(comps.map((c) => [c.id, c]));
	const batchOf = new Map<string, { index: number; done: Promise<void> }>();
	let batchCount = 0;

	const load = async (trips: CachedFlightsTrip[]): Promise<void> => {
		const controller = new AbortController();
		const abort = () => controller.abort();
		signal?.addEventListener('abort', abort, { once: true });
		let timer = setTimeout(abort, RESPONSE_TIMEOUT_MS);
		try {
			const requestedAt = Date.now();
			const res = await fetch('/api/flights/cached', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ ...search, origins, trips } satisfies CachedFlightsRequest),
				signal: controller.signal
			});
			clearTimeout(timer);
			if (!res.ok) return;
			timer = setTimeout(abort, DOWNLOAD_TIMEOUT_MS);
			const data = (await res.json()) as { answers: CachedFlightsAnswer<Body>[] };
			for (const answer of data.answers) {
				answers.set(answer.route, {
					...answer,
					requestedAt,
					expiresAt: requestedAt + answer.expiresInMs
				});
			}
		} catch {
			// Offline, timed out, or not our JSON: those routes are looked up one by one.
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener('abort', abort);
		}
	};

	/** Request the next competitions in line, starting with `first` if given. */
	const requestBatch = (first?: Comp) => {
		const batch: Comp[] = first ? [first] : [];
		if (first) unrequested.delete(first.id);
		for (const [id, comp] of unrequested) {
			if (batch.length >= batchSize) break;
			unrequested.delete(id);
			if (!isSkipped?.(comp)) batch.push(comp);
		}
		const entry = {
			index: batchCount++,
			done: batch.length > 0 ? load(batch.map(describeTrip)) : Promise.resolve()
		};
		for (const comp of batch) batchOf.set(comp.id, entry);
		return entry;
	};

	return {
		ready(comp) {
			if (signal?.aborted) return Promise.resolve();
			const batch = batchOf.get(comp.id) ?? requestBatch(comp);
			while (unrequested.size > 0 && batchCount <= batch.index + BATCHES_AHEAD) requestBatch();
			return batch.done;
		},
		get(route) {
			const answer = answers.get(route);
			if (!answer || Date.now() > answer.expiresAt) return undefined;
			if ((refreshedAt.get(route) ?? 0) >= answer.requestedAt) return undefined;
			return answer;
		}
	};
}
