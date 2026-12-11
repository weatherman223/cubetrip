import { describe, it, expect } from 'vitest';
import { ALL_EVENT_IDS, EVENT_NAMES } from './events';

describe('events', () => {
	it('includes fto in EVENT_NAMES and ALL_EVENT_IDS', () => {
		expect(EVENT_NAMES.fto).toBe('FTO');
		expect(ALL_EVENT_IDS).toContain('fto');
	});

	it('has 18 events and all have non-empty names', () => {
		expect(ALL_EVENT_IDS).toHaveLength(18);
		for (const eventId of ALL_EVENT_IDS) {
			const name = EVENT_NAMES[eventId];
			expect(typeof name).toBe('string');
			expect(name.trim().length).toBeGreaterThan(0);
		}
	});
});
