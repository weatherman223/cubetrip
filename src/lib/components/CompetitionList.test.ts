import { describe, it, expect } from 'vitest';
import { render } from 'svelte/server';
import CompetitionList from './CompetitionList.svelte';
import { makeEnrichedCompetition } from '$lib/test-utils/fixtures';

function cardsDrawnFirst(count: number): number {
	const competitions = Array.from({ length: count }, (_, i) =>
		makeEnrichedCompetition({ id: `Comp${i}` })
	);
	const { body } = render(CompetitionList, {
		props: { competitions, loading: false, error: null, onRetry: () => {} }
	});
	return body.match(/<article/g)?.length ?? 0;
}

describe('CompetitionList', () => {
	it('draws a short list in one go', () => {
		expect(cardsDrawnFirst(5)).toBe(5);
	});

	it('starts a long list with the first screen only', () => {
		expect(cardsDrawnFirst(285)).toBe(8);
	});
});
