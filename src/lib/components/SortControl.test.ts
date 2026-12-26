import { describe, expect, it } from 'vitest';
import { render } from 'svelte/server';
import SortControl from './SortControl.svelte';

const draw = (currentSort: string, newPriceCount: number | null) =>
	render(SortControl, { props: { currentSort, onSort: () => {}, newPriceCount } }).body;

describe('SortControl', () => {
	it('offers to update the order by cost while a search runs', () => {
		expect(draw('cost', 8)).toContain('UPDATE ORDER (8)');
		expect(draw('cost', 0)).toContain('UPDATE ORDER (0)');
	});

	it('leaves the button out for other orders and once no search runs', () => {
		expect(draw('date', 8)).not.toContain('UPDATE ORDER');
		expect(draw('cost', null)).not.toContain('UPDATE ORDER');
	});
});
