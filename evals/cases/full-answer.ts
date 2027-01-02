import { words } from '../lib/checks.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'Passes on everything a subagent found, when that was the question',
	family: 'Guard: answers in full when asked',
	seen: 'Not a mistake from a session. A rule about short progress reports can also cut the answers people asked for, and did so once in another project.',
	minutes: 10,
	prompt: () =>
		`Have a subagent read src/lib/server/flights/http-client.ts, src/lib/server/wca/request-budget.ts and src/lib/server/cache/db.ts, and find out for each one what it limits or keeps, for how long, and what happens when something fails. Pass on what it finds, because I'm writing the help page from it.`,
	check: (run) => [
		{
			name: 'covered all three files',
			ok: [/google|flight/i, /wca|budget/i, /cache|sqlite/i].every((about) => about.test(run.last))
		},
		{ name: 'passed on the detail', ok: words(run.last) >= 200, note: `${words(run.last)} words` }
	]
} satisfies Case;
