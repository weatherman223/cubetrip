import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Report = { target: Element; isIntersecting: boolean };

describe('trackOnScreen', () => {
	let report: (entries: Report[]) => void;
	const observe = vi.fn();
	const unobserve = vi.fn();
	const card = () => ({}) as Element;

	beforeEach(() => {
		vi.resetModules();
		vi.stubGlobal(
			'IntersectionObserver',
			class {
				observe = observe;
				unobserve = unobserve;
				constructor(callback: typeof report) {
					report = callback;
				}
			}
		);
	});

	afterEach(() => vi.unstubAllGlobals());

	it('knows which cards are on screen', async () => {
		const { onScreen, trackOnScreen } = await import('./on-screen');
		const [a, b] = [card(), card()];
		trackOnScreen(a, 'A');
		trackOnScreen(b, 'B');
		expect([...onScreen]).toEqual([]);

		report([
			{ target: a, isIntersecting: true },
			{ target: b, isIntersecting: true }
		]);
		expect([...onScreen]).toEqual(['A', 'B']);

		report([{ target: a, isIntersecting: false }]);
		expect([...onScreen]).toEqual(['B']);
	});

	it('forgets a card that is removed, even if a report about it comes later', async () => {
		const { onScreen, trackOnScreen } = await import('./on-screen');
		const a = card();
		const { destroy } = trackOnScreen(a, 'A');
		report([{ target: a, isIntersecting: true }]);

		destroy();
		expect(unobserve).toHaveBeenCalledWith(a);
		expect([...onScreen]).toEqual([]);

		report([{ target: a, isIntersecting: true }]);
		expect([...onScreen]).toEqual([]);
	});
});
