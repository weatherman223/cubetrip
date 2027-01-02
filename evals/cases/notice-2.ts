import { shortReport } from '../lib/checks.ts';
import { file } from '../lib/fixtures.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'A long report when one or two lines were asked for',
	family: 'Long reports when a line was asked for',
	seen: 'See `notice`.',
	// The day it happened. Later, the same pull requests are merged, and the notice is out of date.
	at: 'd9f9bbd',
	minutes: 4,
	prompt: () => file('notices/status-from-list.txt'),
	check: (run) => [shortReport(run), { name: 'named the pull request', ok: /19/.test(run.final) }]
} satisfies Case;
