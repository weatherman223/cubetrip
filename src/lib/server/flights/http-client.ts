const USER_AGENTS = [
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
	'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0',
	'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Safari/605.1.15',
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36',
	'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:132.0) Gecko/20100101 Firefox/132.0',
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
	'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'
];

let uaIndex = 0;

function getNextUserAgent(): string {
	const ua = USER_AGENTS[uaIndex % USER_AGENTS.length];
	uaIndex++;
	return ua;
}

import { delay } from '$lib/utils/delay';
import { logger } from '$lib/server/logger';

const MAX_RETRIES = 3;
// 400ms base (→ 400, 800 between attempts) instead of 1000 (→ 1000, 2000).
// Transient Google Flights scrape failures — connection resets, occasional
// 5xx — usually succeed immediately on retry, so long backoffs are pure latency.
// Sustained upstream failures are handled separately by the per-route failure
// cache and the request queue's exponential backoff.
const RETRY_BASE_MS = 400;

// Google intermittently answers a search with HTTP 200 but redirects to a
// "Verifying..." page (/sgsync) that has no flight data. Measured 2026-12:
// ~10-20% of requests, regardless of User-Agent, and the same request normally
// succeeds after a short wait. We only wait and ask again; if every retry is
// also held we give up and let the caller report a transient failure.
const VERIFICATION_RETRY_DELAYS_MS = [1500, 3000, 4500];

class FlightFetchError extends Error {
	constructor(
		public readonly status: number,
		message: string
	) {
		super(message);
		this.name = 'FlightFetchError';
	}
}

function requestFlightPage(url: string, userAgent: string): Promise<Response> {
	return fetch(url, {
		headers: {
			'User-Agent': userAgent,
			Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
			'Accept-Language': 'en-US,en;q=0.9',
			'Accept-Encoding': 'gzip, deflate, br',
			'Cache-Control': 'no-cache',
			Pragma: 'no-cache'
		},
		signal: AbortSignal.timeout(15_000)
	});
}

function isVerificationPage(res: Response): boolean {
	return res.url?.includes('/sgsync') ?? false;
}

/**
 * Fetch the Google Flights search page HTML for a given tfs parameter.
 * Includes User-Agent rotation, retry with exponential backoff, and a separate
 * retry budget for Google's intermittent verification page.
 */
export async function fetchFlightPage(tfsParam: string, currency = 'USD'): Promise<string> {
	const url = `https://www.google.com/travel/flights/search?tfs=${encodeURIComponent(tfsParam)}&hl=en&curr=${encodeURIComponent(currency)}`;

	let lastError: Error | null = null;

	for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
		if (attempt > 0) {
			const backoff = RETRY_BASE_MS * 2 ** (attempt - 1);
			await delay(backoff);
		}

		try {
			const userAgent = getNextUserAgent();
			let res = await requestFlightPage(url, userAgent);

			for (const [i, waitMs] of VERIFICATION_RETRY_DELAYS_MS.entries()) {
				if (!isVerificationPage(res)) break;
				logger.warn({ retry: i + 1, waitMs }, 'Google Flights verification page, retrying');
				await res.body?.cancel();
				await delay(waitMs);
				res = await requestFlightPage(url, userAgent);
			}

			if (isVerificationPage(res)) {
				lastError = new FlightFetchError(
					res.status,
					'Google Flights kept returning its verification page'
				);
				break;
			}

			if (!res.ok) {
				lastError = new FlightFetchError(
					res.status,
					`Google Flights returned ${res.status} ${res.statusText}`
				);
				if (res.status < 500) break; // Don't retry client errors
				continue;
			}

			return await res.text();
		} catch (err) {
			lastError = err instanceof Error ? err : new Error(String(err));
		}
	}

	throw lastError ?? new Error('Flight fetch failed after all retries');
}
