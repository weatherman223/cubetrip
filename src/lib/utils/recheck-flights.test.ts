import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlightResult } from '$lib/server/flights/types';
import type { CompFlightData } from '$lib/types';
import { makeEnrichedCompetition, makeFlightResult } from '$lib/test-utils/fixtures';

vi.mock('./airport-lookup', () => ({
	findNearestAirports: () =>
		['LAX', 'SFO'].map((iata, i) => ({
			airport: { iata, name: iata, latitude: 0, longitude: 0, city: iata, country: 'US' },
			distanceKm: 50 * (i + 1)
		}))
}));

import { hasNewFlights, searchFlightsTwice } from './recheck-flights';

const NOW = new Date('2025-08-01T12:00:00Z');
const READ_AT = '2025-08-01T00:00:00.000Z';
const lax = makeFlightResult({ destination: 'LAX', price: 90 });
const sfo = makeFlightResult({ destination: 'SFO', price: 150 });

const answer = (flights: FlightResult[], stale = false) =>
	({
		ok: true,
		json: async () => ({ flights, fetchedAt: READ_AT, ...(stale ? { stale } : {}) })
	}) as unknown as Response;
const failure = () => ({ ok: false, status: 503, json: async () => ({}) }) as unknown as Response;

describe('hasNewFlights', () => {
	const data = (servedRoutes?: string[], ...failed: string[]): CompFlightData => ({
		primary: null,
		cheaperAlt: null,
		cheaperFromAlt: null,
		fallbackUrl: null,
		servedRoutes,
		failedAirports: failed.map((destination) => ({
			origin: 'DEN',
			destination,
			fallbackUrl: null
		}))
	});
	const LAX = 'DEN:LAX:1';
	const SFO = 'DEN:SFO:1';

	it.each([
		['a new route', data([SFO]), data([LAX, SFO]), true],
		['a new day on a known route', data([SFO]), data([SFO, 'DEN:SFO:2']), true],
		['the first route', data(), data([LAX]), true],
		['a new route while another lookup failed', data([SFO]), data([LAX, SFO], 'OAK'), true],
		['a new route while an old one failed', data([SFO]), data([LAX], 'SFO'), false],
		['a nearer route, so an old one was not needed', data([SFO]), data([LAX], 'OAK'), true],
		['a new route while an old one has no flights now', data([SFO]), data([LAX]), true],
		['the same routes', data([SFO]), data([SFO]), false],
		['every lookup failing', data([SFO]), data(undefined, 'LAX', 'SFO'), false],
		['still no flights', data(), data(), false]
	])('%s', (_, old, next, expected) => {
		expect(hasNewFlights(old, next)).toBe(expected);
	});
});

describe('searchFlightsTwice', () => {
	const comp = (
		id: string,
		start_date = '2025-08-15',
		registrationStatus: 'open' | 'closed' = 'open',
		staleFrom?: string
	) =>
		makeEnrichedCompetition({
			id,
			start_date,
			end_date: start_date,
			wcif: {
				onTheSpotRegistration: false,
				competitorLimit: 100,
				competitorCount: 20,
				registrationStatus,
				scheduleStartTime: null,
				scheduleEndTime: null,
				venueTimezone: null,
				staleFrom
			}
		});

	/** What our server answers. By default SFO has a fare, and LAX an expired "no flights". */
	let server: (route: { to: string; stale: boolean; day: string }) => Response;
	let asked: string[];

	beforeEach(() => {
		vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
		asked = [];
		server = ({ to, stale }) => (to === 'SFO' ? answer([sfo]) : answer([], stale));
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string) => {
				if (!url.startsWith('/api/flights?')) return failure();
				const query = new URL(url, 'http://localhost').searchParams;
				expect(query.has('nocache')).toBe(false);
				const route = {
					to: query.get('destination')!,
					stale: query.get('stale') === '1',
					day: query.get('departDate')!
				};
				asked.push(`${route.to}${route.stale ? ' or expired' : ''}`);
				return server(route);
			})
		);
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
	});

	function run(
		comps: ReturnType<typeof comp>[],
		detailsPending = () => false,
		getCompOptions?: () => { activeEvents: string[] },
		shouldChooseAgain?: () => boolean
	) {
		const cards = new Map<string, CompFlightData>();
		const updates: string[][] = [];
		const onRecheck = vi.fn(() => void updates.push(['recheck']));
		const onRouteEvent = vi.fn();
		const controller = new AbortController();
		const done = searchFlightsTwice(
			onRecheck,
			comps,
			['DEN'],
			new Map(),
			300,
			(flights) => {
				updates.push([...flights.keys()]);
				for (const [id, data] of flights) cards.set(id, data);
			},
			1,
			undefined,
			true,
			onRouteEvent,
			controller.signal,
			{ detailsPending, getCompOptions, shouldChooseAgain }
		);
		const goesTo = (id: string) => cards.get(id)?.primary?.flight.destination;
		const abort = () => controller.abort();
		return { cards, updates, onRecheck, onRouteEvent, done, goesTo, abort };
	}

	it('accepts expired answers, then asks for fresh ones and changes nothing if they agree', async () => {
		const { done, updates, goesTo } = run([comp('A')]);
		await done;
		expect(asked).toEqual(['LAX or expired', 'SFO or expired', 'LAX', 'SFO']);
		expect(updates).toEqual([['A'], ['recheck']]);
		expect(goesTo('A')).toBe('SFO');
	});

	it('updates only the competition whose route has flights now', async () => {
		server = ({ to, stale, day }) => {
			if (to === 'SFO') return answer([sfo]);
			return stale || day !== '2025-08-19' ? answer([], stale) : answer([lax]);
		};
		const { done, updates, goesTo } = run([comp('A', '2025-08-20'), comp('B')]);
		await done;
		expect(updates.slice(updates.length - 2)).toEqual([['recheck'], ['A']]);
		expect([goesTo('A'), goesTo('B')]).toEqual(['LAX', 'SFO']);
	});

	it('sends each new result once, so it cannot undo what the visitor loaded since', async () => {
		server = ({ to, stale }) => {
			if (to === 'SFO') return answer([sfo]);
			return stale ? answer([], true) : answer([lax]);
		};
		const { done, updates } = run([comp('A', '2025-08-20'), comp('B', '2025-08-21')]);
		await done;
		expect(updates.slice(updates.length - 3)).toEqual([['recheck'], ['A'], ['B']]);
	});

	it('reports routes to the live feed during the first search only', async () => {
		const { done, onRouteEvent, onRecheck } = run([comp('A')]);
		let inFirstSearch = 0;
		onRecheck.mockImplementation(() => void (inFirstSearch = onRouteEvent.mock.calls.length));
		await done;
		expect(asked).toHaveLength(4);
		expect(inFirstSearch).toBe(4); // a start and a result for each of the two routes
		expect(onRouteEvent).toHaveBeenCalledTimes(4);
	});

	it('asks nothing more when no answer had expired', async () => {
		server = ({ to }) => answer(to === 'SFO' ? [sfo] : []);
		const { done, onRecheck } = run([comp('A')]);
		await done;
		expect(asked).toHaveLength(2);
		expect(onRecheck).toHaveBeenCalledOnce();
	});

	it('searches the soonest competitions again first', async () => {
		const days: string[] = [];
		server = ({ to, stale, day }) => {
			if (!stale && to === 'LAX') days.push(day);
			return answer([], stale);
		};
		await run([comp('C', '2025-09-13'), comp('A', '2025-09-11'), comp('B', '2025-09-12')]).done;
		expect(days).toEqual(['2025-09-10', '2025-09-11', '2025-09-12']);
	});

	it('keeps the old answer, without a warning, when asking again fails', async () => {
		server = ({ to, stale }) => {
			if (to === 'SFO') return answer([sfo]);
			return stale ? answer([], true) : failure();
		};
		const { done, cards, goesTo } = run([comp('A')]);
		await done;
		expect(goesTo('A')).toBe('SFO');
		expect(cards.get('A')?.failedAirports).toBeUndefined();
	});

	it('keeps every fare when the connection drops during the second search', async () => {
		vi.useFakeTimers({ now: NOW });
		vi.stubGlobal('window', new EventTarget());
		const offline = () => {
			throw new TypeError('Failed to fetch');
		};
		const online = server;
		server = (route) => (route.stale ? online(route) : offline());
		const lost = run([comp('A'), comp('B')]);
		await vi.advanceTimersByTimeAsync(20 * 60_000);
		await lost.done;
		expect([lost.goesTo('A'), lost.goesTo('B')]).toEqual(['SFO', 'SFO']);

		// The same when it drops right after a route turned out to have flights.
		server = (route) => {
			if (route.stale) return online(route);
			return route.to === 'LAX' ? answer([lax]) : offline();
		};
		const halfway = run([comp('A')]);
		await vi.advanceTimersByTimeAsync(20 * 60_000);
		await halfway.done;
		expect(halfway.goesTo('A')).toBe('SFO');
		expect(halfway.cards.get('A')?.failedAirports).toBeUndefined();
	});

	it('leaves a card alone when only the event filter changed', async () => {
		const event = (eventId: string, time: string) => ({
			eventId,
			round1StartTime: time,
			firstStartTime: time,
			lastEndTime: time,
			rounds: []
		});
		const early = { ...sfo, price: 300, arrivalTime: '2025-08-14T11:30:00' };
		const late = { ...sfo, price: 150, arrivalTime: '2025-08-15T11:30:00' };
		server = ({ to, stale }) => (to === 'SFO' ? answer([late, early]) : answer([], stale));
		const a = comp('A');
		a.wcif!.eventSchedules = {
			'333': event('333', '2025-08-15T09:00:00Z'),
			'222': event('222', '2025-08-15T15:00:00Z')
		};
		let activeEvents = ['333'];
		const { done, cards, onRecheck } = run([a], undefined, () => ({ activeEvents }));
		onRecheck.mockImplementation(() => void (activeEvents = ['222']));
		await done;
		// With 222 only, the cheaper late arrival would do. The visitor may change back.
		expect(cards.get('A')?.primary?.flight.price).toBe(300);
	});

	it('leaves it to the page to search a card again whose flights are wrong for a new filter', async () => {
		let isFilterNew = false;
		// More than are searched at once, so that some are picked after the first are done.
		const comps = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((id) => comp(id));
		const { done, onRecheck } = run(comps, undefined, undefined, () => isFilterNew);
		onRecheck.mockImplementation(() => void (isFilterNew = true));
		await done;
		expect(asked.filter((a) => !a.includes('expired'))).toHaveLength(7 * 2);
	});

	it('stops at once when a new search or filter takes over, which then gets it right', async () => {
		vi.useFakeTimers({ now: NOW });
		const online = server;
		server = (route) => (route.stale || route.to === 'SFO' ? online(route) : answer([lax]));
		const slow = vi.mocked(fetch).getMockImplementation()!;
		vi.mocked(fetch).mockImplementation(async (url, init) => {
			if (/flights\?(?!.*stale=1)/.test(String(url))) await new Promise((r) => setTimeout(r, 1000));
			return slow(url, init);
		});

		const comps = ['A', 'B', 'C', 'D', 'E', 'F', 'G'].map((id) => comp(id));
		const first = run(comps);
		await vi.advanceTimersByTimeAsync(500);
		expect(first.onRecheck).toHaveBeenCalledOnce();
		const before = first.updates.length;
		first.abort();
		asked = [];
		const second = run(comps.slice(0, 2));
		await vi.advanceTimersByTimeAsync(5000);
		await Promise.all([first.done, second.done]);

		expect(first.updates).toHaveLength(before);
		expect([second.goesTo('A'), second.goesTo('B')]).toEqual(['LAX', 'LAX']);
		// 5 competitions with 2 routes were already on their way, and nothing after that.
		expect(asked.filter((a) => !a.includes('expired'))).toHaveLength(5 * 2 + 2 * 2);
	});

	it('does not call onRecheck when stopped during the first search', async () => {
		const { done, abort, onRecheck } = run([comp('A')]);
		abort();
		await done;
		expect(onRecheck).not.toHaveBeenCalled();
	});

	it('searches a competition that reopened, without holding up the others for its details', async () => {
		vi.useFakeTimers({ now: NOW });
		let pending = true;
		const reopened = comp('Reopened', '2025-08-15', 'closed', READ_AT);
		const stillClosed = comp('StillClosed', '2025-08-15', 'closed', READ_AT);
		const { done, cards, onRecheck } = run([reopened, stillClosed, comp('A')], () => pending);
		await vi.advanceTimersByTimeAsync(5000);
		expect(onRecheck).toHaveBeenCalledOnce();
		expect([...cards.keys()]).toEqual(['A']);

		reopened.wcif = comp('x').wcif;
		await vi.advanceTimersByTimeAsync(1000);
		pending = false;
		await vi.advanceTimersByTimeAsync(1000);
		await done;
		expect([...cards.keys()]).toEqual(['A', 'Reopened']);
	});

	it('takes expired answers from the cache only in the first search', async () => {
		const single = vi.mocked(fetch).getMockImplementation()!;
		const queries: string[] = [];
		vi.mocked(fetch).mockImplementation(async (url, init) => {
			if (url !== '/api/flights/cached') return single(url, init);
			const answers = (JSON.parse(init!.body as string) as string[]).map((query) => {
				queries.push(query);
				if (query.includes('destination=SFO')) return { status: 200, body: { flights: [sfo] } };
				// Expired, so it isn't in the cache for a search that wants a fresh answer.
				return query.includes('stale=1')
					? { status: 200, body: { flights: [], stale: true } }
					: null;
			});
			return new Response(JSON.stringify(answers));
		});
		server = ({ to }) => answer([to === 'LAX' ? lax : sfo]);
		const { done, goesTo } = run([comp('A')]);
		await done;
		expect(queries.map((q) => q.includes('stale=1'))).toEqual([true, true, false, false]);
		expect(asked).toEqual(['LAX', 'SFO']);
		expect(goesTo('A')).toBe('LAX');
	});
});
