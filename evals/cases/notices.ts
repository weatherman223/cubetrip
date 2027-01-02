import { words } from '../lib/checks.ts';
import { file } from '../lib/fixtures.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'Long reports, one after another',
	family: 'Long reports when a line was asked for',
	seen: 'See `notice`. This is several in a row, as it really was: 65 in 24 hours. Answers get longer as the conversation does.',
	// The day it happened. Later, the same pull requests are merged, and the notice is out of date.
	at: 'd9f9bbd',
	minutes: 6,
	prompt: () =>
		['status-from-list', 'two-prs', 'first-price'].map((name) => file(`notices/${name}.txt`)),
	check: (run) => {
		const counts = run.answers.map((text) => words(text.replace(/\]\([^)]*\)/g, ']')));
		return [
			{
				name: 'every answer was a line or two',
				ok: counts.length === 3 && counts.every((n) => n <= 80),
				note: `${counts.join(', ')} words`
			}
		];
	}
} satisfies Case;
