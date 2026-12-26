import { SvelteSet } from 'svelte/reactivity';

/** Competitions whose card is on screen, or whose pin is in the part of the map being shown. */
export const onScreen = new SvelteSet<string>();

const cardIds = new WeakMap<Element, string>();
let observer: IntersectionObserver | undefined;

/** Action that keeps `onScreen` up to date for one competition's card. */
export function trackOnScreen(card: Element, compId: string) {
	observer ??= new IntersectionObserver((entries) => {
		for (const { target, isIntersecting } of entries) {
			const id = cardIds.get(target);
			if (!id) continue;
			if (isIntersecting) onScreen.add(id);
			else onScreen.delete(id);
		}
	});
	cardIds.set(card, compId);
	observer.observe(card);
	return {
		destroy() {
			observer?.unobserve(card);
			// A report that is already on its way must not bring it back
			cardIds.delete(card);
			onScreen.delete(compId);
		}
	};
}
