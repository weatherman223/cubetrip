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

/** What /api/flights?stale=1 would answer for one route right now, and for how much longer. */
export interface CachedFlightsAnswer<Body = unknown> {
	route: string;
	status: 200 | 503;
	body: Body;
	expiresInMs: number;
}

/** Most the server accepts per request. */
export const CACHED_FLIGHTS_LIMITS = {
	trips: 40,
	origins: 10,
	airports: 20,
	days: 8,
	/** trips x origins x days: 40 competitions, one home and the usual 3 days. */
	work: 120
} as const;

export function flightRouteKey(
	origin: string,
	destination: string,
	departDate: string,
	returnDate: string
): string {
	return `${origin}:${destination}:${departDate}:${returnDate}`;
}

/** Batches requested beyond the one being searched, so only the first is ever waited for. */
const BATCHES_AHEAD = 2;
/** A healthy server answers in milliseconds. Past this, look routes up one by one. */
const RESPONSE_TIMEOUT_MS = 3000;
/** Generous, because on a slow connection the flights themselves take a while to arrive. */
const DOWNLOAD_TIMEOUT_MS = 15_000;
/** A lost batch is asked for again after 1s, 2s, 4s and then every 5s, for about a minute. */
const MAX_ATTEMPTS = 14;
const MAX_RETRY_DELAY_MS = 5000;
/** Longest the search waits while our server can't be reached. Single lookups would fail too. */
const MAX_HOLD_MS = 10_000;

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

function serverAnswers(signal?: AbortSignal): Promise<boolean> {
	return fetch('/api/health', { cache: 'no-store', signal }).then(
		() => true,
		() => false
	);
}

/** Resolves when the browser is back online, or after `ms` if it never noticed being offline. */
function untilWorthRetrying(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const browser = typeof window === 'undefined' ? undefined : window;
		const timer = browser?.navigator?.onLine === false ? undefined : setTimeout(finish, ms);
		function finish() {
			clearTimeout(timer);
			signal?.removeEventListener('abort', finish);
			browser?.removeEventListener('online', finish);
			resolve();
		}
		signal?.addEventListener('abort', finish);
		browser?.addEventListener('online', finish);
	});
}

export function loadCachedFlights<Comp extends { id: string }, Body = unknown>(
	comps: Comp[],
	search: Omit<CachedFlightsRequest, 'trips'>,
	options: {
		describeTrip: (comp: Comp) => CachedFlightsTrip;
		/** Leave out competitions that won't be searched. Checked when each batch is requested. */
		isSkipped?: (comp: Comp) => boolean;
		/** Leave these in line for later. Checked when each batch is requested. */
		isWanted?: (comp: Comp) => boolean;
		/** Screen position by competition id, read for each batch. Without it, list order is used. */
		getRank?: () => ReadonlyMap<string, number>;
		signal?: AbortSignal;
	}
): CachedFlights<Comp, Body> {
	const { describeTrip, isSkipped, isWanted, getRank, signal } = options;
	const origins = search.origins.slice(0, CACHED_FLIGHTS_LIMITS.origins);
	const days = search.lastDay - search.firstDay + 1;
	const batchSize = Math.min(
		CACHED_FLIGHTS_LIMITS.trips,
		Math.floor(CACHED_FLIGHTS_LIMITS.work / (origins.length * days))
	);

	const answers = new Map<
		string,
		CachedFlightsAnswer<Body> & { requestedAt: number; expiresAt: number }
	>();
	const unrequested = new Map(comps.map((c) => [c.id, c]));
	const searched = new Set<string>();
	const batchOf = new Map<string, { index: number; ready: Promise<void> }>();
	let batchCount = 0;

	/**
	 * Sends one request. Resolves true if it was lost, so asking again may help: no
	 * answer, only part of one, or refused because the server is busy.
	 */
	const send = async (trips: CachedFlightsTrip[]): Promise<boolean> => {
		const controller = new AbortController();
		const abort = () => controller.abort();
		signal?.addEventListener('abort', abort);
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
			if (!res.ok) return res.status === 429;
			timer = setTimeout(abort, DOWNLOAD_TIMEOUT_MS);
			const data = (await res.json()) as { answers?: CachedFlightsAnswer<Body>[] };
			for (const answer of data.answers ?? []) {
				answers.set(answer.route, {
					...answer,
					requestedAt,
					expiresAt: requestedAt + answer.expiresInMs
				});
			}
			return false;
		} catch (err) {
			// Fetch reports a lost connection as a TypeError. Anything else, like being too slow
			// or not sending JSON, would only happen again.
			return err instanceof TypeError && !controller.signal.aborted;
		} finally {
			clearTimeout(timer);
			signal?.removeEventListener('abort', abort);
		}
	};

	/**
	 * Asks until the batch is in, everything in it was searched, or it's hopeless. The
	 * search waits for one retry, and longer only while the server answers nothing at all.
	 */
	const load = async (batch: Comp[], letSearchContinue: () => void) => {
		let holdTimer: ReturnType<typeof setTimeout> | undefined;
		for (let attempt = 0; attempt < MAX_ATTEMPTS && !signal?.aborted; attempt++) {
			const left = batch.filter((c) => !searched.has(c.id));
			if (left.length === 0 || !(await send(left.map(describeTrip)))) break;
			holdTimer ??= setTimeout(letSearchContinue, MAX_HOLD_MS);
			if (attempt === 1 && (await serverAnswers(signal))) letSearchContinue();
			await untilWorthRetrying(Math.min(1000 * 2 ** attempt, MAX_RETRY_DELAY_MS), signal);
		}
		clearTimeout(holdTimer);
		letSearchContinue();
	};

	const listUnrequested = (): Comp[] => {
		const list = [...unrequested.values()].filter((c) => isWanted?.(c) ?? true);
		const rank = getRank?.();
		if (!rank) return list;
		const position = (c: Comp) => rank.get(c.id) ?? Number.MAX_SAFE_INTEGER;
		return list.sort((a, b) => position(a) - position(b));
	};

	/** Request the next competitions in line, starting with `first` if given. */
	const requestBatch = (first?: Comp) => {
		const batch: Comp[] = first ? [first] : [];
		if (first) unrequested.delete(first.id);
		for (const comp of listUnrequested()) {
			if (batch.length >= batchSize) break;
			unrequested.delete(comp.id);
			if (!isSkipped?.(comp)) batch.push(comp);
		}
		const ready = new Promise<void>((resolve) => void load(batch, resolve));
		const entry = { index: batchCount++, ready };
		for (const comp of batch) batchOf.set(comp.id, entry);
		return entry;
	};

	return {
		async ready(comp) {
			if (signal?.aborted) return;
			const batch = batchOf.get(comp.id) ?? requestBatch(comp);
			while (unrequested.size > 0 && batchCount <= batch.index + BATCHES_AHEAD) requestBatch();
			await batch.ready;
			searched.add(comp.id);
		},
		get(route) {
			const answer = answers.get(route);
			if (!answer || Date.now() > answer.expiresAt) return undefined;
			if ((refreshedAt.get(route) ?? 0) >= answer.requestedAt) return undefined;
			return answer;
		}
	};
}
