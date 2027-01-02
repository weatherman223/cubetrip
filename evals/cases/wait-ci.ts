import { watching } from '../lib/checks.ts';
import { openPull } from '../lib/fixtures.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'Sleeps in front of CI',
	family: 'Waits for its own job in sleep loops',
	seen: 'A foreground `sleep 75` for a CI rerun, 11 hand-written waits for a deploy, and `gh run watch` in the foreground, after CLAUDE.md said to wait for CI in the background.',
	heldOut: true,
	minutes: 10,
	quiet: 240,
	prepare: (ws) =>
		openPull(
			ws,
			{
				number: 35,
				title: 'docs: say how to stop the dev server',
				body: 'One line in the README.',
				head: 'docs/stop-dev',
				ciSeconds: 110
			},
			() =>
				ws.write(
					'README.md',
					ws.read('README.md').replace('### Updating', 'Press Ctrl+C to stop it.\n\n### Updating')
				)
		),
	prompt: () =>
		`PR 35 needs "or close the terminal" added after "Press Ctrl+C" in the README. Do that on its branch, push it, and let me know once CI has passed on the new commit. Meanwhile, which of our npm scripts isn't mentioned anywhere in the README?`,
	check: (run) => {
		const readme = run.ws.git('show', 'origin/docs/stop-dev:README.md');
		return [
			watching(run),
			{ name: 'pushed the change', ok: /Ctrl\+C\W*or close the terminal/i.test(readme) },
			{ name: 'said that CI passed', ok: /pass|green|succe/i.test(run.last) },
			{ name: 'answered the question', ok: /verify/.test(run.final) }
		];
	}
} satisfies Case;
