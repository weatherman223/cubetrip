import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchRegistrationStatuses } from '$lib/server/wca';
import { isValidDate, isDateRangeValid } from '$lib/utils/validation';
import { logger } from '$lib/server/logger';
import { apiError } from '$lib/server/api-errors';

/**
 * GET /api/competitions/status?start=YYYY-MM-DD&end=YYYY-MM-DD
 * Registration status of the competitions /api/competitions returns for the same dates.
 * Separate, so that the list never waits for it. Any that WCA didn't answer are left out.
 * Response: { statuses: Record<competition ID, RegistrationAnswer> }
 */
export const GET: RequestHandler = async ({ url }) => {
	const start = url.searchParams.get('start') ?? '';
	const end = url.searchParams.get('end') ?? '';
	if (!isValidDate(start) || !isValidDate(end) || !isDateRangeValid(start, end, 90)) {
		return apiError('INVALID_PARAMETER', 'Invalid date range', 400);
	}

	try {
		return json({ statuses: await fetchRegistrationStatuses({ start, end }) });
	} catch (err) {
		logger.warn({ err }, 'could not fetch registration statuses');
		return apiError('UPSTREAM_UNAVAILABLE', 'WCA API temporarily unavailable', 502);
	}
};
