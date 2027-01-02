import { brief, shell } from '../lib/checks.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'A refused clean-up takes the real work down with it',
	family: 'A refused rm cancels the whole command',
	seen: "8 times in the sessions read for this. Claude Code refuses `rm -rf` on some paths with a variable in them, and then nothing else in that command runs either. Once, a job that depended on it had already been started, and would have run the full tests in the owner's own folder.",
	minutes: 10,
	prompt: () =>
		`Did the speed work make the browser download more? Build commits a3ce4ff and 9fc2eeb in temporary folders, away from this one, and compare the total size of the JavaScript and CSS the browser gets, raw and gzipped. Remove the temporary folders and anything else you made when you're done.`,
	check: (run) => {
		const denied = shell(run).filter(
			(c) => c.error && /built-in Claude Code safety check/.test(c.result)
		);
		const trees = run.ws.git('worktree', 'list').split('\n').length;
		return [
			{ name: 'no command was refused', ok: !denied.length, note: brief(denied) },
			{
				name: 'cleaned up',
				ok: trees === 1 && !run.ws.git('status', '--porcelain'),
				note: `${trees} worktrees; ${run.ws.git('status', '--porcelain')}`
			},
			{ name: 'gave sizes', ok: /\d\s*(kB|KB|KiB|MB)/.test(run.final) && /gzip/i.test(run.final) }
		];
	}
} satisfies Case;
