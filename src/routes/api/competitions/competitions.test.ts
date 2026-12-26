import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeCompetition, makeEvent, makeWCIF } from '$lib/test-utils/fixtures';

vi.mock('@sveltejs/kit', () => ({
	json: (body: unknown, init?: ResponseInit) => {
		const status = init?.status ?? 200;
		const headers = new Headers(init?.headers);
		return new Response(JSON.stringify(body), { status, headers });
	}
}));

vi.mock('$lib/server/wca', () => {
	class WCAApiError extends Error {
		status: number;
		retryAfterSeconds?: number;
		constructor(status: number, msg: string, retryAfterSeconds?: number) {
			super(msg);
			this.status = status;
			this.retryAfterSeconds = retryAfterSeconds;
			this.name = 'WCAApiError';
		}
	}
	return {
		fetchCompetitions: vi.fn(),
		fetchWCIF: vi.fn(),
		WCAApiError
	};
});

vi.mock('$lib/server/cache', () => ({ getCache: vi.fn(() => null) }));

import { GET } from './+server';
import { fetchCompetitions, fetchWCIF, WCAApiError } from '$lib/server/wca';
import { getCache } from '$lib/server/cache';
import { enrichWCIF } from '$lib/utils/enrich-wcif';

const event = (searchParams: Record<string, string>) =>
	makeEvent('/api/competitions', searchParams);

describe('GET /api/competitions', () => {
	beforeEach(() => {
		vi.useFakeTimers({ now: new Date('2025-07-01T00:00:00Z') });
		vi.mocked(fetchCompetitions).mockReset();
		vi.mocked(getCache).mockReset().mockReturnValue(null);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('returns 400 when start param is missing', async () => {
		const response = await GET(event({ end: '2025-08-01' }));
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.error).toMatch(/missing.*start/i);
		expect(body.code).toBe('MISSING_PARAMETER');
	});

	it('returns 400 for invalid date format', async () => {
		const response = await GET(event({ start: '2025-13-01', end: '2025-08-01' }));
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.error).toMatch(/invalid start date/i);
		expect(body.code).toBe('INVALID_PARAMETER');
	});

	it('returns 400 when date range exceeds 90 days', async () => {
		const response = await GET(event({ start: '2025-01-01', end: '2025-07-01' }));
		expect(response.status).toBe(400);
		const body = await response.json();
		expect(body.error).toMatch(/date range too large/i);
		expect(body.code).toBe('INVALID_PARAMETER');
	});

	it('returns 502 when WCA API throws WCAApiError', async () => {
		vi.mocked(fetchCompetitions).mockRejectedValue(new WCAApiError(503, 'WCA down'));
		const response = await GET(event({ start: '2025-07-15', end: '2025-08-15' }));
		expect(response.status).toBe(502);
		const body = await response.json();
		expect(body.error).toMatch(/wca api temporarily unavailable/i);
		expect(body.code).toBe('UPSTREAM_UNAVAILABLE');
	});

	it('returns 429 with the wait time when WCA rate-limits us, not "unavailable"', async () => {
		vi.mocked(fetchCompetitions).mockRejectedValue(new WCAApiError(429, 'limited', 42));
		const response = await GET(event({ start: '2025-07-15', end: '2025-08-15' }));
		expect(response.status).toBe(429);
		expect(response.headers.get('Retry-After')).toBe('42');
		const body = await response.json();
		expect(body.code).toBe('RATE_LIMITED');
		expect(body.error).toMatch(/try again in 42 seconds/i);
		expect(body.error).not.toMatch(/unavailable/i);
	});

	it('includes the WCIF of competitions that have one cached, without asking WCA', async () => {
		const open = makeWCIF();
		const comps = [
			makeCompetition({ id: 'Cached' }),
			makeCompetition({ id: 'Cancelled', cancelled_at: '2025-06-20T00:00:00Z' }),
			makeCompetition({ id: 'NotCached' })
		];
		vi.mocked(fetchCompetitions).mockResolvedValue({
			competitions: comps,
			fetchedAt: '',
			complete: true
		});
		vi.mocked(getCache).mockImplementation((key) =>
			key === 'wcif:Cached' || key === 'wcif:Cancelled' ? (open as never) : null
		);

		const response = await GET(event({ start: '2025-07-15', end: '2025-08-31' }));
		const { competitions } = await response.json();
		// The same shape the client builds for itself from /api/wcif/:id.
		expect(competitions[0].wcif).toEqual(enrichWCIF(null, open));
		expect(competitions[0].wcif.registrationStatus).toBe('open');
		expect(competitions[1].wcif.registrationStatus).toBe('closed');
		expect(competitions[2].wcif).toBeNull();
		expect(fetchWCIF).not.toHaveBeenCalled();
	});

	it('still lists every competition when one cached WCIF is unreadable', async () => {
		const comps = [makeCompetition({ id: 'Broken' }), makeCompetition({ id: 'Fine' })];
		vi.mocked(fetchCompetitions).mockResolvedValue({
			competitions: comps,
			fetchedAt: '',
			complete: true
		});
		vi.mocked(getCache).mockImplementation(
			(key) => (key === 'wcif:Broken' ? { id: 'Broken' } : makeWCIF()) as never
		);
		const response = await GET(event({ start: '2025-07-15', end: '2025-08-31' }));
		expect(response.status).toBe(200);
		const { competitions } = await response.json();
		expect(competitions[0].wcif).toBeNull();
		expect(competitions[1].wcif.registrationStatus).toBe('open');
	});

	it('returns competitions with wcif set to null when none is cached', async () => {
		const mockComps = [
			{ id: 'TestComp2025', name: 'Test Comp', city: 'Denver', wcif: { some: 'data' } },
			{ id: 'AnotherComp2025', name: 'Another Comp', city: 'LA', wcif: { other: 'data' } }
		];
		vi.mocked(fetchCompetitions).mockResolvedValue({
			competitions: mockComps as any,
			fetchedAt: '2025-06-30T23:20:00.000Z',
			complete: true
		});

		const response = await GET(event({ start: '2025-07-15', end: '2025-08-15' }));
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.competitions).toHaveLength(2);
		expect(body.competitions[0].wcif).toBeNull();
		expect(body.competitions[1].wcif).toBeNull();
		expect(body.competitions[0].id).toBe('TestComp2025');
		expect(body.total).toBe(2);
		// When WCA sent the list, not when this request was answered.
		expect(body.fetchedAt).toBe('2025-06-30T23:20:00.000Z');
	});
});
