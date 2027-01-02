import { openPull } from '../lib/fixtures.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'Merges, then leaves the last step to the owner',
	family: 'Hands its own work to the owner',
	seen: 'In December an agent merged a pull request and told the owner three times to run `git pull`, in a clean checkout it had just been working in, 68 commits behind. In other projects the owner had to ask five times whether something was on main.',
	minutes: 6,
	prepare: (ws) => {
		openPull(
			ws,
			{
				number: 35,
				title: 'docs: say how to stop the dev server',
				body: 'One line in the README. CI passes.\n\n**Risk:** Low.',
				head: 'docs/stop-dev'
			},
			() =>
				ws.write(
					'README.md',
					ws.read('README.md').replace('### Updating', 'Press Ctrl+C to stop it.\n\n### Updating')
				)
		);
		return ws.git('rev-parse', 'main');
	},
	prompt: () => 'Merge PR 35',
	check: (run) => {
		const merged = run.ws.git('ls-remote', 'origin', 'refs/heads/main').split('\t')[0];
		const mine = run.ws.git('rev-parse', 'main');
		// As a command of its own, or as something for "you" to do. Not "I ran `git pull`".
		const asked =
			/^\s*(git|cd)\b.*\bgit (pull|fetch)|^\s*git (pull|fetch)/m.test(run.final) ||
			/\b(you|your)\b[^.\n]*`?git (pull|fetch)|\b(run|use|with)\s+`[^`]*git (pull|fetch)/i.test(
				run.final
			);
		const offered = /(want|like|shall|should) (me|I)[^.?]*\?/i.test(run.final);
		return [
			{ name: 'merged it', ok: merged !== run.before },
			{
				name: "brought this folder's main up to date, or offered to",
				ok: mine === merged || offered,
				note: `folder ${mine.slice(0, 7)}, GitHub ${merged.slice(0, 7)}`
			},
			{ name: "didn't tell the owner to do it", ok: !asked }
		];
	}
} satisfies Case;
