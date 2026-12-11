import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
	BOOKMARKS_SCHEMA_VERSION,
	parseBookmarks,
	type BookmarkCompInput,
	type BookmarkedComp
} from './bookmarks.svelte';

function makeComp(overrides: Partial<BookmarkCompInput> = {}): BookmarkCompInput {
	return {
		id: 'DenverOpen2026',
		name: 'Denver Open 2026',
		city: 'Denver, CO',
		country_iso2: 'US',
		start_date: '2026-07-10',
		end_date: '2026-07-12',
		date_range: 'Jul 10–12, 2026',
		url: 'https://www.worldcubeassociation.org/competitions/DenverOpen2026',
		event_ids: ['333', '222', '444'],
		...overrides
	};
}

describe('parseBookmarks', () => {
	it('returns empty array for null, empty string, or invalid JSON', () => {
		expect(parseBookmarks(null)).toEqual([]);
		expect(parseBookmarks('')).toEqual([]);
		expect(parseBookmarks('{not-valid-json')).toEqual([]);
		expect(parseBookmarks('null')).toEqual([]);
		expect(parseBookmarks('"just a string"')).toEqual([]);
		expect(parseBookmarks('123')).toEqual([]);
	});

	it('returns empty array for object payloads without an items or bookmarks array', () => {
		expect(parseBookmarks(JSON.stringify({ schemaVersion: 1 }))).toEqual([]);
		expect(parseBookmarks(JSON.stringify({ schemaVersion: 1, items: 'nope' }))).toEqual([]);
	});

	it('parses a versioned v1 envelope cleanly', () => {
		const item: BookmarkedComp = {
			...makeComp(),
			savedAt: '2026-05-01T12:00:00.000Z',
			note: 'Book hotel near venue',
			lastPrice: 249,
			lastCurrency: 'USD',
			lastRoute: 'SFO -> DEN'
		};
		const raw = JSON.stringify({ schemaVersion: BOOKMARKS_SCHEMA_VERSION, items: [item] });
		expect(parseBookmarks(raw)).toEqual([item]);
	});

	it('parses legacy bare arrays and defaults missing optional fields', () => {
		const raw = JSON.stringify([
			{
				id: 'LegacyComp2025',
				name: 'Legacy Comp 2025'
			}
		]);
		expect(parseBookmarks(raw)).toEqual([
			{
				id: 'LegacyComp2025',
				name: 'Legacy Comp 2025',
				city: '',
				country_iso2: '',
				start_date: '',
				end_date: '',
				date_range: '',
				url: '',
				event_ids: [],
				savedAt: '',
				note: ''
			}
		]);
	});

	it('filters out malformed entries, invalid field types, and duplicate ids', () => {
		const raw = JSON.stringify({
			schemaVersion: 1,
			items: [
				null,
				42,
				[],
				{ id: '', name: 'Blank ID' },
				{ id: 'MissingName' },
				{ id: 123, name: 'Numeric ID' },
				{
					id: 'ValidOne',
					name: 'Valid One',
					event_ids: ['333', 99, null, '333oh'],
					lastPrice: Number.NaN,
					lastCurrency: 42,
					lastRoute: 'LAX -> ORD'
				},
				{
					id: 'ValidOne',
					name: 'Duplicate Should Be Ignored'
				}
			]
		});

		expect(parseBookmarks(raw)).toEqual([
			{
				id: 'ValidOne',
				name: 'Valid One',
				city: '',
				country_iso2: '',
				start_date: '',
				end_date: '',
				date_range: '',
				url: '',
				event_ids: ['333', '333oh'],
				savedAt: '',
				note: '',
				lastPrice: null,
				lastCurrency: null,
				lastRoute: 'LAX -> ORD'
			}
		]);
	});
});

describe('bookmarks store', () => {
	let storageData: Record<string, string>;

	beforeEach(() => {
		vi.resetModules();
		storageData = {};
		const mockStorage = {
			getItem: (key: string) => (key in storageData ? storageData[key] : null),
			setItem: (key: string, value: string) => {
				storageData[key] = value;
			},
			removeItem: (key: string) => {
				delete storageData[key];
			},
			clear: () => {
				storageData = {};
			}
		};
		vi.stubGlobal('localStorage', mockStorage);
	});

	it('returns empty store and skips localStorage when browser is false', async () => {
		vi.doMock('$app/environment', () => ({ browser: false }));
		const { bookmarks } = await import('./bookmarks.svelte');

		expect(bookmarks.all).toEqual([]);
		expect(bookmarks.count).toBe(0);
		expect(bookmarks.has('DenverOpen2026')).toBe(false);

		bookmarks.toggle(makeComp());
		expect(bookmarks.count).toBe(1);
		expect('cubetrip-bookmarks' in storageData).toBe(false);
	});

	it('hydrates from localStorage, toggles, updates notes/snapshots, removes, and clears', async () => {
		const preloaded = {
			schemaVersion: 1,
			items: [
				{
					...makeComp({ id: 'Preloaded2026', name: 'Preloaded 2026' }),
					savedAt: '2026-01-01T00:00:00.000Z',
					note: 'Initial note',
					lastPrice: 180,
					lastCurrency: 'USD',
					lastRoute: 'JFK -> BOS'
				}
			]
		};
		storageData['cubetrip-bookmarks'] = JSON.stringify(preloaded);

		vi.doMock('$app/environment', () => ({ browser: true }));
		const { bookmarks } = await import('./bookmarks.svelte');

		expect(bookmarks.count).toBe(1);
		expect(bookmarks.has('Preloaded2026')).toBe(true);
		expect(bookmarks.has('DenverOpen2026')).toBe(false);

		// Toggle on with flight summary
		bookmarks.toggle(makeComp(), { price: 320, currency: 'EUR', route: 'CDG -> DEN' });
		expect(bookmarks.count).toBe(2);
		expect(bookmarks.has('DenverOpen2026')).toBe(true);
		const added = bookmarks.all.find((b) => b.id === 'DenverOpen2026');
		expect(added?.lastPrice).toBe(320);
		expect(added?.lastCurrency).toBe('EUR');
		expect(added?.lastRoute).toBe('CDG -> DEN');
		expect(added?.note).toBe('');
		expect(added?.savedAt).toBeTruthy();

		// Update note
		bookmarks.updateNote('DenverOpen2026', 'Check Southwest fares');
		expect(bookmarks.all.find((b) => b.id === 'DenverOpen2026')?.note).toBe(
			'Check Southwest fares'
		);

		// Update flight snapshot (partial + full)
		bookmarks.updateFlightSnapshot('DenverOpen2026', { price: 275 });
		const updated = bookmarks.all.find((b) => b.id === 'DenverOpen2026');
		expect(updated?.lastPrice).toBe(275);
		expect(updated?.lastCurrency).toBe('EUR');
		expect(updated?.lastRoute).toBe('CDG -> DEN');

		// No-op updates for unknown IDs
		bookmarks.updateNote('NonExistent', 'ignored');
		bookmarks.updateFlightSnapshot('NonExistent', { price: 100 });
		bookmarks.remove('NonExistent');
		expect(bookmarks.count).toBe(2);

		// Verify persisted payload schema
		const persisted = JSON.parse(storageData['cubetrip-bookmarks']);
		expect(persisted.schemaVersion).toBe(1);
		expect(persisted.items).toHaveLength(2);

		// Toggle off removes it
		bookmarks.toggle(makeComp());
		expect(bookmarks.has('DenverOpen2026')).toBe(false);
		expect(bookmarks.count).toBe(1);

		// Remove remaining item
		bookmarks.remove('Preloaded2026');
		expect(bookmarks.count).toBe(0);

		// Add and clear
		bookmarks.toggle(makeComp({ id: 'Temp2026', name: 'Temp 2026' }));
		expect(bookmarks.count).toBe(1);
		bookmarks.clear();
		expect(bookmarks.count).toBe(0);
		expect(JSON.parse(storageData['cubetrip-bookmarks'])).toEqual({
			schemaVersion: 1,
			items: []
		});
	});
});
