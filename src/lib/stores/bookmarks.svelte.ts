import { browser } from '$app/environment';

const STORAGE_KEY = 'cubetrip-bookmarks';
export const BOOKMARKS_SCHEMA_VERSION = 1;

export interface BookmarkedComp {
	id: string;
	name: string;
	city: string;
	country_iso2: string;
	start_date: string;
	end_date: string;
	date_range: string;
	url: string;
	event_ids: string[];
	savedAt: string;
	note: string;
	lastPrice?: number | null;
	lastCurrency?: string | null;
	lastRoute?: string | null;
}

export type BookmarkCompInput = Pick<
	BookmarkedComp,
	| 'id'
	| 'name'
	| 'city'
	| 'country_iso2'
	| 'start_date'
	| 'end_date'
	| 'date_range'
	| 'url'
	| 'event_ids'
>;

export interface BookmarkFlightSummary {
	price?: number | null;
	currency?: string | null;
	route?: string | null;
}

function normalizePrice(value: unknown): number | null {
	return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeBookmark(entry: unknown): BookmarkedComp | null {
	if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
	const item = entry as Record<string, unknown>;

	if (typeof item.id !== 'string' || item.id.trim().length === 0) return null;
	if (typeof item.name !== 'string' || item.name.trim().length === 0) return null;

	const normalized: BookmarkedComp = {
		id: item.id,
		name: item.name,
		city: typeof item.city === 'string' ? item.city : '',
		country_iso2: typeof item.country_iso2 === 'string' ? item.country_iso2 : '',
		start_date: typeof item.start_date === 'string' ? item.start_date : '',
		end_date: typeof item.end_date === 'string' ? item.end_date : '',
		date_range: typeof item.date_range === 'string' ? item.date_range : '',
		url: typeof item.url === 'string' ? item.url : '',
		event_ids: Array.isArray(item.event_ids)
			? item.event_ids.filter((e): e is string => typeof e === 'string')
			: [],
		savedAt: typeof item.savedAt === 'string' ? item.savedAt : '',
		note: typeof item.note === 'string' ? item.note : ''
	};

	if (item.lastPrice !== undefined) {
		normalized.lastPrice = normalizePrice(item.lastPrice);
	}
	if (item.lastCurrency !== undefined) {
		normalized.lastCurrency = typeof item.lastCurrency === 'string' ? item.lastCurrency : null;
	}
	if (item.lastRoute !== undefined) {
		normalized.lastRoute = typeof item.lastRoute === 'string' ? item.lastRoute : null;
	}

	return normalized;
}

/**
 * Pure parser for persisted bookmark payloads. Handles invalid JSON, missing
 * fields, versioned envelopes, and legacy bare arrays without touching DOM APIs.
 */
export function parseBookmarks(raw: string | null): BookmarkedComp[] {
	if (!raw || typeof raw !== 'string') return [];

	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return [];
	}

	let rawItems: unknown[] | null = null;
	if (Array.isArray(parsed)) {
		rawItems = parsed;
	} else if (parsed && typeof parsed === 'object') {
		const envelope = parsed as Record<string, unknown>;
		if (Array.isArray(envelope.items)) {
			rawItems = envelope.items;
		} else if (Array.isArray(envelope.bookmarks)) {
			rawItems = envelope.bookmarks;
		}
	}

	if (!rawItems) return [];

	const seen: Record<string, true> = Object.create(null);
	const results: BookmarkedComp[] = [];

	for (const entry of rawItems) {
		const normalized = normalizeBookmark(entry);
		if (!normalized || seen[normalized.id]) continue;
		seen[normalized.id] = true;
		results.push(normalized);
	}

	return results;
}

function load(): BookmarkedComp[] {
	if (!browser) return [];
	try {
		return parseBookmarks(localStorage.getItem(STORAGE_KEY));
	} catch {
		return [];
	}
}

function save(items: BookmarkedComp[]): void {
	if (!browser) return;
	try {
		localStorage.setItem(
			STORAGE_KEY,
			JSON.stringify({ schemaVersion: BOOKMARKS_SCHEMA_VERSION, items })
		);
	} catch {
		// Ignore storage quota or privacy-mode errors
	}
}

function createBookmarksStore() {
	// Raw, because every change replaces the array: proxies for each field only make saving slower.
	let state = $state.raw<BookmarkedComp[]>(load());

	return {
		get all(): BookmarkedComp[] {
			return state;
		},
		get count(): number {
			return state.length;
		},
		has(id: string): boolean {
			return state.some((b) => b.id === id);
		},
		toggle(comp: BookmarkCompInput, flightSummary?: BookmarkFlightSummary): void {
			if (state.some((b) => b.id === comp.id)) {
				state = state.filter((b) => b.id !== comp.id);
				save(state);
				return;
			}

			const entry: BookmarkedComp = {
				id: comp.id,
				name: comp.name,
				city: comp.city,
				country_iso2: comp.country_iso2,
				start_date: comp.start_date,
				end_date: comp.end_date,
				date_range: comp.date_range,
				url: comp.url,
				event_ids: [...comp.event_ids],
				savedAt: new Date().toISOString(),
				note: '',
				lastPrice: normalizePrice(flightSummary?.price),
				lastCurrency: flightSummary?.currency ?? null,
				lastRoute: flightSummary?.route ?? null
			};

			state = [entry, ...state];
			save(state);
		},
		updateNote(id: string, note: string): void {
			if (!state.some((b) => b.id === id)) return;
			state = state.map((b) => (b.id === id ? { ...b, note } : b));
			save(state);
		},
		updateFlightSnapshot(id: string, summary: BookmarkFlightSummary): void {
			if (!state.some((b) => b.id === id)) return;
			state = state.map((b) => {
				if (b.id !== id) return b;
				return {
					...b,
					lastPrice:
						summary.price !== undefined ? normalizePrice(summary.price) : (b.lastPrice ?? null),
					lastCurrency:
						summary.currency !== undefined ? summary.currency : (b.lastCurrency ?? null),
					lastRoute: summary.route !== undefined ? summary.route : (b.lastRoute ?? null)
				};
			});
			save(state);
		},
		remove(id: string): void {
			const next = state.filter((b) => b.id !== id);
			if (next.length === state.length) return;
			state = next;
			save(state);
		},
		clear(): void {
			state = [];
			save(state);
		}
	};
}

export const bookmarks = createBookmarksStore();
