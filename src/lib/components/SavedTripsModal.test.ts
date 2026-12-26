import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import SavedTripsModal from './SavedTripsModal.svelte';
import type { BookmarkedComp } from '$lib/stores/bookmarks.svelte';

function tripsDrawnFirst(count: number): number {
	const items: BookmarkedComp[] = Array.from({ length: count }, (_, i) => ({
		id: `Comp${i}`,
		name: `Competition ${i}`,
		city: 'Denver, CO',
		country_iso2: 'US',
		start_date: '2026-07-10',
		end_date: '2026-07-12',
		date_range: 'Jul 10–12, 2026',
		url: `https://www.worldcubeassociation.org/competitions/Comp${i}`,
		event_ids: ['333'],
		savedAt: '2026-05-01T12:00:00.000Z',
		note: ''
	}));
	const noop = () => {};
	const { body } = render(SavedTripsModal, {
		props: { open: true, items, onClose: noop, onRemove: noop, onUpdateNote: noop, onClear: noop }
	});
	return body.match(/<article/g)?.length ?? 0;
}

describe('SavedTripsModal', () => {
	it('draws up to 100 saved trips in one go', () => {
		expect(tripsDrawnFirst(100)).toBe(100);
	});

	it('starts a longer list with the first 100', () => {
		expect(tripsDrawnFirst(5000)).toBe(100);
	});
});
