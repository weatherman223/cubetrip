import type { RegistrationAnswer, WCACompetition, WCIFPublicData } from './types';
import { getCache, setCache, TTL } from '$lib/server/cache';
import { withCoalesce } from '$lib/server/cache/coalesce';
import { delay } from '$lib/utils/delay';
import { logger } from '$lib/server/logger';
import { wcaBudget, WCA_DETAIL_LIMIT, WCA_LIST_LIMIT, WCA_WINDOW_MS } from './request-budget';

const WCA_API_BASE = 'https://www.worldcubeassociation.org/api/v0';
// WCA defaults to 25 per page. Every page counts against its 60 requests a minute,
// so larger pages leave more of that allowance for competition details.
const WCA_LIST_PAGE_SIZE = 100;
// One unknown competition makes WCA refuse the whole batch, so don't put all in one.
const WCA_STATUS_BATCH_SIZE = 100;

export class WCAApiError extends Error {
	constructor(
		public readonly status: number,
		message: string,
		public readonly retryAfterSeconds?: number
	) {
		super(message);
		this.name = 'WCAApiError';
	}
}

/**
 * Parse a Link header into a map of rel → URL.
 * Format: `<https://...?page=2>; rel="next", <https://...?page=1>; rel="prev"`
 */
export function parseLinkHeader(header: string | null): Record<string, string> {
	if (!header) return {};
	const links: Record<string, string> = {};
	for (const part of header.split(',')) {
		const match = part.match(/<([^>]+)>;\s*rel="([^"]+)"/);
		if (match) {
			links[match[2]] = match[1];
		}
	}
	return links;
}

const MAX_RETRIES = 3;
const RETRY_BASE_MS = 1000;
const MAX_SERVER_WAIT_SEC = 5;
const MAX_RETRY_AFTER_SEC = 60;
const WCA_MAX_CONCURRENT = 4;
const WCA_MIN_SPACING_MS = 200;

let wcaActive = 0;
let wcaNextSlot = 0;
const wcaWaiters: Array<() => void> = [];

async function withWcaLimit<T>(fn: () => Promise<T>): Promise<T> {
	while (wcaActive >= WCA_MAX_CONCURRENT) {
		await new Promise<void>((resolve) => wcaWaiters.push(resolve));
	}
	wcaActive++;
	try {
		const now = Date.now();
		if (wcaNextSlot - now > 60_000) wcaNextSlot = now; // guard against test clock jumps
		const slotTime = Math.max(now, wcaNextSlot);
		wcaNextSlot = slotTime + WCA_MIN_SPACING_MS;
		const waitMs = slotTime - now;
		if (waitMs > 0) {
			await delay(waitMs);
		}
		return await fn();
	} finally {
		wcaActive--;
		const next = wcaWaiters.shift();
		if (next) next();
	}
}

function parseRetryAfterSeconds(header: string | null): number | null {
	if (!header) return null;
	const trimmed = header.trim();
	const seconds = Number(trimmed);
	if (Number.isFinite(seconds) && seconds >= 0) {
		return Math.min(MAX_RETRY_AFTER_SEC, Math.max(1, Math.ceil(seconds)));
	}
	const dateMs = Date.parse(trimmed);
	if (Number.isFinite(dateMs)) {
		const diffSec = Math.ceil((dateMs - Date.now()) / 1000);
		return Math.min(MAX_RETRY_AFTER_SEC, Math.max(1, diffSec));
	}
	return null;
}

/** GET, or POST when there is a `body` to send. */
async function wcaFetch<T>(
	url: string,
	budgetLimit: number,
	{ body, timeoutMs = 15_000 }: { body?: unknown; timeoutMs?: number } = {}
): Promise<{ data: T; links: Record<string, string> }> {
	let lastError: WCAApiError | null = null;
	let nextBackoffMs = 0;

	for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
		if (attempt > 0) {
			logger.warn(
				{ attempt, maxRetries: MAX_RETRIES, url, backoff: nextBackoffMs },
				'WCA API retry'
			);
			await delay(nextBackoffMs);
		}

		const budgetWaitMs = wcaBudget.tryClaim(budgetLimit);
		if (budgetWaitMs > 0) {
			throw new WCAApiError(
				429,
				`WCA API request budget used up (${url})`,
				Math.ceil(budgetWaitMs / 1000)
			);
		}

		const res = await fetch(url, {
			headers: {
				Accept: 'application/json',
				...(body !== undefined && { 'Content-Type': 'application/json' })
			},
			...(body !== undefined && { method: 'POST', body: JSON.stringify(body) }),
			signal: AbortSignal.timeout(timeoutMs)
		});

		if (res.ok) {
			const data = (await res.json()) as T;
			const links = parseLinkHeader(res.headers.get('Link'));
			return { data, links };
		}

		// WCA sends no Retry-After; its limit can take the full window to clear.
		const retryAfterSec =
			res.status === 429
				? (parseRetryAfterSeconds(res.headers.get('Retry-After')) ?? WCA_WINDOW_MS / 1000)
				: null;
		lastError = new WCAApiError(
			res.status,
			`WCA API error: ${res.status} ${res.statusText} (${url})`,
			retryAfterSec ?? undefined
		);

		// Retry on 429 (unless Retry-After > 5s, in which case let the client pause cleanly)
		// and 5xx server errors; break immediately on other 4xx.
		if (res.status < 500 && res.status !== 429) break;
		if (retryAfterSec !== null && retryAfterSec > MAX_SERVER_WAIT_SEC) {
			logger.warn({ url, retryAfterSec }, 'WCA API rate limit reached, pausing requests');
			wcaBudget.block(retryAfterSec * 1000);
			break;
		}

		const defaultBackoff = RETRY_BASE_MS * 2 ** attempt;
		nextBackoffMs =
			res.status === 429 && retryAfterSec !== null
				? Math.min(MAX_SERVER_WAIT_SEC * 1000, retryAfterSec * 1000)
				: defaultBackoff;
	}

	throw lastError!;
}

type RawCompetition = WCACompetition & { delegates?: unknown; organizers?: unknown };

/**
 * Drop delegate and organizer profiles. The app never shows them, and they are
 * over 80% of the list payload we would otherwise cache and send to the browser.
 */
function withoutPeople({ delegates, organizers, ...competition }: RawCompetition): WCACompetition {
	return competition;
}

export interface CompetitionList {
	competitions: WCACompetition[];
	/** When WCA sent the list (ISO time). */
	fetchedAt: string;
	/** False if paging stopped early, so competitions are missing. */
	complete: boolean;
}

// Dates of the lists saved in the last hour, oldest first, so a narrower search can find
// a wider one. In memory only: after a restart, narrower searches just ask WCA again.
let savedLists: Array<{ key: string; start: string; end: string; savedAt: number }> = [];

/** Answer a search from a saved list with wider dates. */
function reuseWiderList(start: string, end: string): CompetitionList | null {
	const wider = savedLists.findLast((list) => list.start <= start && list.end >= end);
	const saved = wider && getCache<CompetitionList>(wider.key);
	if (!saved?.complete) return null;

	// WCA's own rule: only competitions that both start and end within the dates. See `self.search`:
	// https://github.com/thewca/worldcubeassociation.org/blob/main/app/models/competition.rb
	const competitions = saved.competitions.filter(
		(comp) => comp.start_date >= start && comp.end_date <= end
	);
	return { ...saved, competitions };
}

/**
 * Fetch all competitions within a date range, following Link header pagination.
 * @param params.start — Start date in YYYY-MM-DD format
 * @param params.end   — End date in YYYY-MM-DD format
 */
export async function fetchCompetitions(params: {
	start: string;
	end: string;
}): Promise<CompetitionList> {
	const { start, end } = params;
	// Not `comps:`, where older versions saved bare arrays without a fetch time.
	const cacheKey = `complist:${start}:${end}`;
	const cached = getCache<CompetitionList>(cacheKey) ?? reuseWiderList(start, end);
	if (cached) return cached;

	return withCoalesce(cacheKey, async () => {
		const MAX_PAGES = 20;
		const all: WCACompetition[] = [];
		let nextUrl: string | undefined =
			`${WCA_API_BASE}/competitions?start=${start}&end=${end}&per_page=${WCA_LIST_PAGE_SIZE}`;
		let page = 0;
		let complete = true;

		while (nextUrl) {
			if (++page > MAX_PAGES) {
				logger.warn({ maxPages: MAX_PAGES }, 'WCA pagination cap reached, truncating');
				complete = false;
				break;
			}
			const result: { data: RawCompetition[]; links: Record<string, string> } = await wcaFetch<
				RawCompetition[]
			>(nextUrl, WCA_LIST_LIMIT);
			all.push(...result.data.map(withoutPeople));
			const next = result.links.next;
			if (next && !next.startsWith(WCA_API_BASE)) {
				logger.warn({ url: next }, 'ignoring unexpected pagination URL');
				complete = false;
				break;
			}
			nextUrl = next;
		}

		const savedAt = Date.now();
		const list = { competitions: all, fetchedAt: new Date(savedAt).toISOString(), complete };
		setCache(cacheKey, list, TTL.COMPETITIONS);
		savedLists = savedLists.filter((saved) => savedAt - saved.savedAt <= TTL.COMPETITIONS);
		savedLists.push({ key: cacheKey, start, end, savedAt });
		return list;
	});
}

/**
 * Fetch WCIF public data for a single competition, trimmed to only the fields CubeTrip needs.
 */
export async function fetchWCIF(id: string, skipCache = false): Promise<WCIFPublicData> {
	const cacheKey = `wcif:${id}`;
	if (!skipCache) {
		const cached = getCache<WCIFPublicData>(cacheKey);
		if (cached) return cached;
	}

	return withCoalesce(skipCache ? `wcif-fresh:${id}` : cacheKey, () =>
		withWcaLimit(async () => {
			const { data } = await wcaFetch<Record<string, unknown>>(
				`${WCA_API_BASE}/competitions/${encodeURIComponent(id)}/wcif/public`,
				WCA_DETAIL_LIMIT
			);
			const persons = data.persons as Array<{ registration?: { status?: string } }> | undefined;
			const competitorCount = persons
				? persons.filter((p) => p.registration?.status === 'accepted').length
				: 0;

			const result: WCIFPublicData = {
				id: data.id as string,
				name: data.name as string,
				competitorLimit: (data.competitorLimit as number | null) ?? null,
				competitorCount,
				registrationInfo: data.registrationInfo as WCIFPublicData['registrationInfo'],
				schedule: data.schedule as WCIFPublicData['schedule'],
				fetchedAt: Date.now()
			};

			setCache(cacheKey, result, TTL.WCIF);
			return result;
		})
	);
}

const STATUS_FROM_WCA = new Map<unknown, RegistrationAnswer['status']>([
	['open', 'open'],
	['full', 'waitlist'],
	['not_yet_opened', 'not-open-yet'],
	['past', 'closed']
]);

type RegistrationAnswers = Record<string, RegistrationAnswer>;

async function fetchStatusBatch(cacheKey: string, ids: string[]): Promise<RegistrationAnswers> {
	const cached = getCache<RegistrationAnswers>(cacheKey);
	if (cached) return cached;

	return withCoalesce(cacheKey, () =>
		withWcaLimit(async () => {
			const { data } = await wcaFetch<Array<{ id: string; registration_status: string }>>(
				`${WCA_API_BASE}/registration-data`,
				WCA_LIST_LIMIT,
				// Normally takes half a second. Details wait behind it, so don't let it hang.
				{ body: { ids }, timeoutMs: 5_000 }
			);
			const fetchedAt = Date.now();
			const answers: RegistrationAnswers = {};
			for (const { id, registration_status } of data) {
				const status = STATUS_FROM_WCA.get(registration_status);
				if (status) answers[id] = { status, fetchedAt };
			}
			setCache(cacheKey, answers, TTL.REGISTRATION_STATUS);
			return answers;
		})
	);
}

/**
 * Ask WCA whether registration is open, full, not open yet or closed for every competition
 * in a date range. Details answer that too, but only one competition per request.
 * Competitions whose batch failed are left out.
 */
export async function fetchRegistrationStatuses(params: {
	start: string;
	end: string;
}): Promise<RegistrationAnswers> {
	const ids = (await fetchCompetitions(params)).competitions.map((comp) => comp.id);
	const batches: Array<Promise<RegistrationAnswers>> = [];
	for (let i = 0; i < ids.length; i += WCA_STATUS_BATCH_SIZE) {
		const cacheKey = `regstatus:${params.start}:${params.end}:${i}`;
		batches.push(fetchStatusBatch(cacheKey, ids.slice(i, i + WCA_STATUS_BATCH_SIZE)));
	}
	const answers: RegistrationAnswers = {};
	for (const batch of await Promise.allSettled(batches)) {
		if (batch.status === 'fulfilled') Object.assign(answers, batch.value);
		else logger.warn({ err: batch.reason }, 'could not fetch a batch of registration statuses');
	}
	return answers;
}
