import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchCompetitions, WCAApiError } from '$lib/server/wca';
import type {
	EnrichedCompetition,
	EnrichedWCIF,
	WCACompetition,
	WCIFPublicData
} from '$lib/server/wca/types';
import { getCache } from '$lib/server/cache';
import { delay } from '$lib/utils/delay';
import { enrichWCIF } from '$lib/utils/enrich-wcif';
import { isValidDate, isDateRangeValid } from '$lib/utils/validation';
import { logger } from '$lib/server/logger';
import { apiError } from '$lib/server/api-errors';

function getCachedDetails(comp: WCACompetition): EnrichedWCIF | null {
	const wcif = getCache<WCIFPublicData>(`wcif:${comp.id}`);
	if (!wcif) return null;
	try {
		return enrichWCIF(comp.cancelled_at, wcif);
	} catch (err) {
		// One unreadable WCIF must not take down the whole list.
		logger.warn({ err, id: comp.id }, 'could not read cached WCIF');
		return null;
	}
}

/**
 * GET /api/competitions?start=YYYY-MM-DD&end=YYYY-MM-DD
 * Returns WCA competitions in a date range (max 90 days). Competitions whose WCIF is
 * already cached include it; the rest have wcif: null and the client lazy-loads
 * them via /api/wcif/:id. This route never requests a WCIF from WCA itself.
 * Response: { competitions: EnrichedCompetition[], total: number, fetchedAt: string }
 * fetchedAt is when WCA sent the list, which can be up to an hour ago.
 */
export const GET: RequestHandler = async ({ url }) => {
	const start = url.searchParams.get('start');
	const end = url.searchParams.get('end');

	if (!start) {
		return apiError('MISSING_PARAMETER', 'Missing required parameter: start', 400);
	}
	if (!end) {
		return apiError('MISSING_PARAMETER', 'Missing required parameter: end', 400);
	}
	if (!isValidDate(start)) {
		return apiError('INVALID_PARAMETER', 'Invalid start date. Expected a valid YYYY-MM-DD', 400);
	}
	if (!isValidDate(end)) {
		return apiError('INVALID_PARAMETER', 'Invalid end date. Expected a valid YYYY-MM-DD', 400);
	}
	if (!isDateRangeValid(start, end, 90)) {
		return apiError('INVALID_PARAMETER', 'Date range too large. Maximum span is 90 days', 400);
	}

	try {
		const { competitions: raw, fetchedAt } = await fetchCompetitions({ start, end });
		const competitions: EnrichedCompetition[] = [];
		for (const comp of raw) {
			competitions.push({ ...comp, wcif: getCachedDetails(comp) });
			// Hundreds of these in one go would hold up every other request for 20ms or more.
			if (competitions.length % 50 === 0) await delay(0);
		}
		return json({ competitions, total: competitions.length, fetchedAt });
	} catch (err) {
		if (err instanceof WCAApiError) {
			if (err.status === 429) {
				const seconds = err.retryAfterSeconds ?? 60;
				logger.warn({ seconds }, 'WCA API rate-limited fetching competitions');
				return apiError(
					'RATE_LIMITED',
					`WCA only allows 60 requests a minute and we've hit that. Try again in ${seconds} seconds.`,
					429,
					undefined,
					{ 'Retry-After': String(seconds) }
				);
			}
			logger.error({ err }, 'WCA API error fetching competitions');
			return apiError('UPSTREAM_UNAVAILABLE', 'WCA API temporarily unavailable', 502);
		}
		logger.error({ err }, 'unexpected error fetching competitions');
		return apiError('INTERNAL_ERROR', 'Internal server error', 500);
	}
};
