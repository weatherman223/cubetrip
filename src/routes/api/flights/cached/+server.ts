import type { RequestHandler } from './$types';
import { apiError } from '$lib/server/api-errors';
import { MAX_CACHED_LOOKUPS } from '$lib/utils/cached-lookups';
import { delay } from '$lib/utils/delay';
import { GET } from '../+server';

/** The largest ordinary request is about 13KB. */
const MAX_REQUEST_BYTES = 20_000;
/** An ordinary answer is about 0.3MB. Lookups past this count as not cached. */
const MAX_ANSWER_CHARS = 1_000_000;
const MAX_AT_ONCE = 30;
const LOOKUPS_PER_TURN = 25;

let running = 0;
// Shared by all batches: however many there are, other requests get a turn in between.
let turns: Promise<unknown> = Promise.resolve();
const nextTurn = () => (turns = turns.then(() => delay(0)));

/**
 * Parses the body, reading no further than a valid request goes. The server's own limit
 * can be raised, and doesn't apply to bodies sent without a length.
 */
async function readQueries(request: Request): Promise<unknown> {
	if (Number(request.headers.get('content-length')) > MAX_REQUEST_BYTES) return null;
	// Node can loop over a body, but TypeScript's browser types don't know that.
	const body = request.body as unknown as AsyncIterable<Uint8Array> | null;
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of body ?? []) {
		size += chunk.length;
		if (size > MAX_REQUEST_BYTES) return null;
		chunks.push(chunk);
	}
	return JSON.parse(Buffer.concat(chunks).toString());
}

/**
 * POST /api/flights/cached
 * Answers many /api/flights lookups at once, from the cache only: it never contacts Google.
 * Request: up to 120 query strings for /api/flights.
 * Response: for each, { status, body } as /api/flights would answer, or null if not cached.
 * Errors: 400 (bad request body), 429 (too many of these requests at once)
 */
export const POST: RequestHandler = async ({ request, url }) => {
	const queries = await readQueries(request).catch(() => null);
	if (!Array.isArray(queries) || queries.length > MAX_CACHED_LOOKUPS) {
		return apiError('INVALID_PARAMETER', 'Invalid request', 400);
	}
	if (running >= MAX_AT_ONCE) return apiError('QUEUE_FULL', 'Too many requests', 429);
	running++;
	try {
		const answers: string[] = [];
		let length = 0;
		for (const query of queries) {
			if (answers.length % LOOKUPS_PER_TURN === 0) await nextTurn();
			const lookup = new URL(`/api/flights?${query}`, url);
			lookup.searchParams.set('cached', 'only');
			const res = await GET({ url: lookup } as Parameters<typeof GET>[0]);
			const text =
				res.status === 504 ? 'null' : `{"status":${res.status},"body":${await res.text()}}`;
			length += text.length;
			answers.push(length > MAX_ANSWER_CHARS ? 'null' : text);
		}
		return new Response(`[${answers.join(',')}]`, {
			headers: { 'Content-Type': 'application/json' }
		});
	} finally {
		running--;
	}
};
