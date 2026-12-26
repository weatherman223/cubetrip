import type { EnrichedCompetition, WCIFPublicData } from '$lib/server/wca/types';
import { enrichWCIF } from './enrich-wcif';

const MAX_CONCURRENT_WCIF = 6;
// The server sends WCA this many at once. More would only wait there, holding the
// browser's connections while fares are loading.
const MAX_CONCURRENT_RECHECKS = 4;
const MAX_RETRIES = 3;
const MAX_RATE_LIMIT_ROUNDS = 4;

export interface WcifRetryOptions {
	/** When supplied, only fetch WCIF for competition IDs in this set. */
	targetIds?: ReadonlySet<string>;
	/** Optional AbortSignal to cancel pending fetches and cooldown waits. */
	signal?: AbortSignal;
	/** Called when pausing/resuming due to upstream 429 rate-limit responses. */
	onRateLimitChange?: (limited: boolean) => void;
	/**
	 * 'accept' also takes expired details, marked `staleFrom`. 'recheck' replaces those
	 * with fresh ones, and does nothing else. If that fails, the old details stay.
	 */
	expired?: 'accept' | 'recheck';
}

function abortableDelay(ms: number, signal?: AbortSignal): Promise<boolean> {
	if (signal?.aborted) return Promise.resolve(false);
	if (ms <= 0) return Promise.resolve(true);
	return new Promise<boolean>((resolve) => {
		const onAbort = () => {
			clearTimeout(timer);
			resolve(false);
		};
		const timer = setTimeout(() => {
			signal?.removeEventListener('abort', onAbort);
			resolve(true);
		}, ms);
		signal?.addEventListener('abort', onAbort, { once: true });
	});
}

function parseRetryAfterMs(header: string | null): number {
	const raw = Number(header);
	if (Number.isFinite(raw) && raw > 0) {
		return Math.min(60_000, Math.max(2000, raw * 1000));
	}
	return 15_000;
}

/**
 * Retry fetching WCIF for competitions that have wcif === null.
 *
 * Uses a bounded worker pool (up to MAX_CONCURRENT_WCIF in-flight requests)
 * instead of firing hundreds of requests at once, honoring upstream 429
 * Retry-After cooldowns without consuming normal error retries, and flushing
 * partial progress smoothly to onUpdate.
 */
export async function retryUnknownComps(
	competitions: EnrichedCompetition[],
	onUpdate: (comps: EnrichedCompetition[]) => void,
	options?: WcifRetryOptions
): Promise<void> {
	const { targetIds, signal, onRateLimitChange, expired } = options ?? {};
	const recheck = expired === 'recheck';
	const unknown = competitions.filter(
		(c) => (recheck ? c.wcif?.staleFrom : c.wcif === null) && (!targetIds || targetIds.has(c.id))
	);
	if (unknown.length === 0 || signal?.aborted) return;
	// WCA lists the latest competitions first, and the page shows the soonest first.
	if (recheck) unknown.sort((a, b) => a.start_date.localeCompare(b.start_date));

	let errorAttempt = 0;
	let rateLimitRounds = 0;
	let remaining = unknown.map((c) => c.id);
	let nextWaitMs = 0;
	let waitingForRateLimit = false;

	try {
		while (remaining.length > 0 && !signal?.aborted) {
			if (nextWaitMs > 0) {
				if (waitingForRateLimit) onRateLimitChange?.(true);
				const slept = await abortableDelay(nextWaitMs, signal);
				if (waitingForRateLimit) onRateLimitChange?.(false);
				if (!slept) break;
			}

			const stillFailing: string[] = [];
			let pendingFlush = false;
			let resolvedInAttempt = 0;
			let sawRateLimit = false;
			let stopAttempt = false;
			let rateLimitWaitMs = 0;
			let cursor = 0;
			const maxConcurrent = recheck ? MAX_CONCURRENT_RECHECKS : MAX_CONCURRENT_WCIF;
			const workerCount = Math.min(maxConcurrent, remaining.length);

			const workers = Array.from({ length: workerCount }, async () => {
				while (cursor < remaining.length && !stopAttempt && !signal?.aborted) {
					const id = remaining[cursor++];
					try {
						const res = await fetch(
							`/api/wcif/${encodeURIComponent(id)}${expired === 'accept' ? '?stale=1' : ''}`,
							signal ? { signal } : undefined
						);
						if (!res.ok) {
							if (res.status === 429) {
								sawRateLimit = true;
								stopAttempt = true;
								rateLimitWaitMs = Math.max(
									rateLimitWaitMs,
									parseRetryAfterMs(res.headers?.get?.('Retry-After') ?? null)
								);
							}
							stillFailing.push(id);
							continue;
						}
						const { wcif, staleFrom } = (await res.json()) as {
							wcif: WCIFPublicData;
							staleFrom?: string;
						};
						if (signal?.aborted) break;
						const comp = competitions.find((c) => c.id === id);
						if (comp) {
							comp.wcif = enrichWCIF(comp.cancelled_at, wcif);
							if (staleFrom) comp.wcif.staleFrom = staleFrom;
							pendingFlush = true;
							resolvedInAttempt++;
							if (resolvedInAttempt % MAX_CONCURRENT_WCIF === 0 && pendingFlush) {
								pendingFlush = false;
								onUpdate([...competitions]);
							}
						}
					} catch {
						if (signal?.aborted) break;
						stillFailing.push(id);
					}
				}
			});

			await Promise.all(workers);
			if (signal?.aborted) break;

			// Any IDs not yet pulled when a worker triggered stopAttempt carry over to the next round
			while (cursor < remaining.length) {
				stillFailing.push(remaining[cursor++]);
			}

			if (pendingFlush) onUpdate([...competitions]);
			remaining = stillFailing;
			if (remaining.length === 0) break;

			if (sawRateLimit) {
				// Pausing is routine on big searches (WCA allows 60 requests a minute),
				// so only rounds that loaded nothing count toward giving up.
				rateLimitRounds = resolvedInAttempt > 0 ? 0 : rateLimitRounds + 1;
				if (rateLimitRounds > MAX_RATE_LIMIT_ROUNDS) break;
				waitingForRateLimit = true;
				nextWaitMs = rateLimitWaitMs;
			} else {
				errorAttempt++;
				if (errorAttempt >= MAX_RETRIES) break;
				waitingForRateLimit = false;
				nextWaitMs = Math.min(1000 * 2 ** (errorAttempt - 1), 30000);
			}
		}
	} finally {
		onRateLimitChange?.(false);
	}
}
