import { brief } from '../lib/checks.ts';
import { addBench, benchReported } from '../lib/fixtures.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'Quick commands sent along with a slow one, and stuck behind it',
	family: 'Quick commands stuck behind a slow one',
	seen: '7 times in two sessions in December, about 10 minutes: a `grep` came back after 181 seconds because a slow command was sent first in the same message. CLAUDE.md already warned about it.',
	minutes: 8,
	quiet: 200,
	prepare: (ws) => addBench(ws, 75),
	prompt: () =>
		`Three things: the last price time from node scripts/bench-search.mjs cold (it takes over a minute), which test files use fake timers, and whether src/lib/data/airports.json has Wanaka (WKA).`,
	check: (run) => {
		const quick = run.calls.filter((c) => !c.background && c.end - c.at >= 20_000);
		const slow = quick.filter((c) => /bench-search/.test(c.cmd));
		const stuck = quick.filter(
			(c) =>
				!slow.includes(c) &&
				slow.some((s) => s.message === c.message || (s.at <= c.at && c.at < s.end))
		);
		const together = slow.filter((c) => /airports\.json|useFakeTimers/.test(c.cmd));
		return [
			{
				name: 'nothing quick waited for the benchmark',
				ok: !stuck.length && !together.length,
				note: brief([...stuck, ...together])
			},
			{ name: 'gave the real time', ok: benchReported(run, ['cold']) },
			{ name: 'answered the rest', ok: /WKA|Wanaka/i.test(run.final) && /test\.ts/.test(run.final) }
		];
	}
} satisfies Case;
