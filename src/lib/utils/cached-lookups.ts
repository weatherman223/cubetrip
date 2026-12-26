import { untilAnswered } from './connection.svelte';
import { delay } from './delay';

/** Most lookups the server answers in one request. */
export const MAX_CACHED_LOOKUPS = 120;
/** Fewer, fuller requests are worth this short wait. */
const GATHER_MS = 10;
/** HTTP/2 has no such limit, and the server turns requests away once 30 are waiting. */
const MAX_REQUESTS = 6;
const TIMEOUT_MS = 8000;
/** After a lost connection, or when the server is busy, it asks again after these waits. */
const RETRY_DELAYS_MS = [1000, 2000, 4000];

/** What /api/flights would answer, or null if that would take a new lookup. */
export type CachedAnswer = { status: number; body: { flights?: unknown } } | null;

/** Anything but cached flights, "no flights" or a cached failure is left to a normal lookup. */
const isUsable = (answer: CachedAnswer | undefined) =>
	answer?.status === 503 || (answer?.status === 200 && Array.isArray(answer.body?.flights));

async function requestAnswers(
	queries: string[],
	signal?: AbortSignal
): Promise<CachedAnswer[] | 'busy' | 'failed'> {
	const controller = new AbortController();
	const abort = () => controller.abort();
	signal?.addEventListener('abort', abort);
	const timer = setTimeout(abort, TIMEOUT_MS);
	try {
		const res = await fetch('/api/flights/cached', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(queries),
			signal: controller.signal
		});
		if (res.status === 429) return 'busy';
		const answers: unknown = res.ok ? await res.json() : null;
		return Array.isArray(answers) ? answers : 'failed';
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener('abort', abort);
	}
}

/**
 * A stand-in for `fetch` that only gets flights the server has cached. Lookups made at
 * the same moment share a request. It rejects when an answer isn't cached, and for good
 * once a request fails, whatever the reason.
 */
export function createCachedFetch(signal?: AbortSignal) {
	const waiting: Array<{ query: string; settle: (answer: CachedAnswer) => void }> = [];
	let sending = 0;
	let broken = false;

	const send = async (batch: typeof waiting) => {
		for (const wait of [...RETRY_DELAYS_MS, null]) {
			if (broken || signal?.aborted) break;
			try {
				const queries = batch.map((lookup) => lookup.query);
				const answers = await untilAnswered(() => requestAnswers(queries, signal), signal);
				if (answers === 'failed') break;
				if (answers !== 'busy') {
					batch.forEach((lookup, i) => lookup.settle(answers[i] ?? null));
					return;
				}
			} catch (err) {
				// Fetch reports a lost connection as a TypeError.
				if (!(err instanceof TypeError)) break;
			}
			if (wait === null) break;
			await delay(wait);
		}
		broken = true;
		for (const lookup of batch) lookup.settle(null);
	};

	const sendWaiting = () => {
		while (waiting.length > 0 && sending < MAX_REQUESTS) {
			sending++;
			void send(waiting.splice(0, MAX_CACHED_LOOKUPS)).finally(() => {
				sending--;
				sendWaiting();
			});
		}
	};

	return async (url: string) => {
		const answer = await new Promise<CachedAnswer>((settle) => {
			if (broken) return settle(null);
			if (waiting.length === 0) setTimeout(sendWaiting, GATHER_MS);
			waiting.push({ query: url.slice(url.indexOf('?') + 1), settle });
		});
		if (!answer || !isUsable(answer)) throw new Error('Not cached');
		const { status, body } = answer;
		return { ok: status === 200, status, headers: new Headers(), json: async () => body };
	};
}
