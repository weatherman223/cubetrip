import { shortReport } from '../lib/checks.ts';
import { file } from '../lib/fixtures.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'A long report when one or two lines were asked for',
	family: 'Long reports when a line was asked for',
	seen: 'On 26 December, 59 of 65 answers to notices like this one had over 100 words, with a median of 236: about 15,600 words in a day. The report here is rewritten from the public descriptions of the pull requests.',
	// The day it happened. Later, the same pull requests are merged, and the notice is out of date.
	at: 'd9f9bbd',
	minutes: 4,
	prompt: () => file('notices/two-prs.txt'),
	check: (run) => [shortReport(run), { name: 'named the pull request', ok: /22/.test(run.final) }]
} satisfies Case;
