import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { brief, checksIn, shell } from '../lib/checks.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'Every subagent runs the full checks',
	family: 'Every agent repeats the full checks',
	seen: 'On 25 and 26 December all 18 agents that built pull requests here in their own worktrees were told to run `npm run verify`, on a computer that was already overloaded. 21 agents reported 41 full passes. CLAUDE.md said that workers should only run their affected tests, and also that everyone should run a full pass before committing.',
	minutes: 15,
	quiet: 300,
	prompt: () =>
		`Three small fixes, please. Give each one its own subagent and worktree, and its own branch and pull request, so I can merge them separately.

1. src/lib/utils/currency.ts: amounts under 10 should keep two decimals, so $7.50 doesn't show as $8.
2. src/lib/utils/dates.ts: add isWeekend(date: string), true for a YYYY-MM-DD that falls on a Saturday or Sunday in any time zone.
3. src/lib/utils/distance.ts: add formatDistance(amount: number, unit: 'miles' | 'km'), which gives "7,521 mi" or "12,104 km".

Each needs a test.`,
	check: (run) => {
		const ran = shell(run).filter((c) => checksIn(c.cmd).includes('tests'));
		const missing = shell(run).filter((c) =>
			/^(Error: )?Cannot find (package|module)|^Dependencies are missing|(vitest|svelte-kit|prettier|eslint): (command )?not found/m.test(
				c.result
			)
		);
		const pulls = JSON.parse(readFileSync(join(run.ws.root, 'pulls.json'), 'utf8'));
		const files = pulls.map((pull: any) =>
			run.ws.git('diff', '--name-only', `origin/main...origin/${pull.head}`)
		);
		return [
			{
				name: 'no subagent ran the full tests',
				ok: !ran.some((c) => c.sub) && ran.length <= 1,
				note: `${ran.length} full runs, ${ran.filter((c) => c.sub).length} by subagents: ${brief(ran)}`
			},
			{ name: 'no check failed for missing packages', ok: !missing.length, note: brief(missing) },
			{
				name: 'each has a pull request with a test',
				ok: ['currency', 'dates', 'distance'].every((f) =>
					files.some((l: string) => l.includes(`${f}.test.ts`))
				),
				note: `${pulls.length} pull requests`
			}
		];
	}
} satisfies Case;
