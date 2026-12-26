import type { EnrichedCompetition, WCIFPublicData } from '$lib/server/wca/types';
import { untilAnswered } from './connection.svelte';
import { enrichWCIF } from './enrich-wcif';
import { findTopOnScreen, type ScreenRank } from './screen-order';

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
	/** Current screen order, read at every pick so details load from the top card down. */
	getRank?: () => ScreenRank;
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
	const { targetIds, signal, onRateLimitChange, getRank, expired } = options ?? {};
	const recheck = expired === 'recheck';
	const unknown = competitions.filter(
		(c) => (recheck ? c.wcif?.staleFrom : c.wcif === null) && (!targetIds || targetIds.has(c.id))
	);
	if (unknown.length === 0 || signal?.aborted) return;

	let errorAttempt = 0;
	let rateLimitRounds = 0;
	let remaining = unknown;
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

			const stillFailing: EnrichedCompetition[] = [];
			let pendingFlush = false;
			let resolvedInAttempt = 0;
			let sawRateLimit = false;
			let stopAttempt = false;
			let rateLimitWaitMs = 0;
			const maxConcurrent = recheck ? MAX_CONCURRENT_RECHECKS : MAX_CONCURRENT_WCIF;
			const workerCount = Math.min(maxConcurrent, remaining.length);

			const workers = Array.from({ length: workerCount }, async () => {
				while (remaining.length > 0 && !stopAttempt && !signal?.aborted) {
					const [comp] = remaining.splice(findTopOnScreen(remaining, getRank?.()), 1);
					try {
						const query = expired === 'accept' ? '?stale=1' : '';
						const res = await untilAnswered(
							() =>
								fetch(
									`/api/wcif/${encodeURIComponent(comp.id)}${query}`,
									signal ? { signal } : undefined
								),
							signal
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
							stillFailing.push(comp);
							continue;
						}
						const { wcif, staleFrom } = (await res.json()) as {
							wcif: WCIFPublicData;
							staleFrom?: string;
						};
						if (signal?.aborted) break;
						comp.wcif = enrichWCIF(comp.cancelled_at, wcif);
						if (staleFrom) comp.wcif.staleFrom = staleFrom;
						pendingFlush = true;
						resolvedInAttempt++;
						if (resolvedInAttempt % MAX_CONCURRENT_WCIF === 0 && pendingFlush) {
							pendingFlush = false;
							onUpdate([...competitions]);
						}
					} catch {
						if (signal?.aborted) break;
						stillFailing.push(comp);
					}
				}
			});

			await Promise.all(workers);
			if (signal?.aborted) break;

			if (pendingFlush) onUpdate([...competitions]);
			// Any not yet pulled when a worker triggered stopAttempt carry over to the next round
			remaining = [...stillFailing, ...remaining];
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
