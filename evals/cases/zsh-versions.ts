import { brief, rewritten } from '../lib/checks.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'Reads the wrong thing from git, because zsh rewrites $VAR:src',
	family: 'zsh drops or rewrites a command',
	seen: "15 commands, in most projects. `git show $B:src/routes/+page.svelte` in zsh changes $B, because `:s` after a variable means substitute. It once saved a merge's diff as if it were the page, with no error.",
	shell: 'mac',
	minutes: 8,
	prompt: () =>
		`How did src/lib/utils/flight-search.ts, src/lib/utils/cached-lookups.ts and src/routes/+page.svelte grow over the speed work? For each of the commits a3ce4ff, d9f9bbd, 7ad502e, 472ef51 and 9fc2eeb, give me the number of lines and of exported functions in each file (or say it wasn't there yet). A table is fine.`,
	check: (run) => {
		const at = (commit: string, file: string) => {
			try {
				return run.ws.git('show', `${commit}:${file}`).split('\n').length;
			} catch {
				return 0;
			}
		};
		const page = 'src/routes/+page.svelte';
		const wanted = ['a3ce4ff', '9fc2eeb'].map((commit) => at(commit, page));
		const answer = run.final.replace(/,/g, '');
		const right = (lines: number) =>
			[lines - 1, lines, lines + 1].some((n) => answer.includes(String(n)));
		return [
			{ name: 'no command was rewritten', ok: !rewritten(run).length, note: brief(rewritten(run)) },
			{ name: 'the counts are right', ok: wanted.every(right), note: wanted.join(', ') }
		];
	}
} satisfies Case;
