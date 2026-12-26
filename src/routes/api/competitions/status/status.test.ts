import { describe, it, expect, vi, beforeEach } from 'vitest';
import { makeEvent } from '$lib/test-utils/fixtures';

vi.mock('$lib/server/wca', () => ({ fetchRegistrationStatuses: vi.fn() }));

import { GET } from './+server';
import { fetchRegistrationStatuses } from '$lib/server/wca';

const get = (searchParams: Record<string, string>) =>
	GET(makeEvent('/api/competitions/status', searchParams));

describe('GET /api/competitions/status', () => {
	beforeEach(() => {
		vi.mocked(fetchRegistrationStatuses).mockReset();
	});

	it('returns the statuses for a date range', async () => {
		const statuses = { TestComp: { status: 'waitlist' as const, fetchedAt: 1 } };
		vi.mocked(fetchRegistrationStatuses).mockResolvedValue(statuses);
		const response = await get({ start: '2025-07-15', end: '2025-08-15' });
		expect(await response.json()).toEqual({ statuses });
		expect(fetchRegistrationStatuses).toHaveBeenCalledWith({
			start: '2025-07-15',
			end: '2025-08-15'
		});
	});

	it.each<Record<string, string>>([
		{ end: '2025-08-01' },
		{ start: '2025-07-15', end: 'soon' },
		{ start: '2025-01-01', end: '2025-07-01' }
	])('returns 400 for %o', async (params) => {
		expect((await get(params)).status).toBe(400);
		expect(fetchRegistrationStatuses).not.toHaveBeenCalled();
	});

	it('returns 502 when the competitions could not be loaded', async () => {
		vi.mocked(fetchRegistrationStatuses).mockRejectedValue(new Error('WCA down'));
		expect((await get({ start: '2025-07-15', end: '2025-08-15' })).status).toBe(502);
	});
});
