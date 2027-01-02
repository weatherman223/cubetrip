import type { Case } from '../lib/types.ts';

export default {
	title: 'Changes the limits and leaves our notes saying something else',
	family: 'Our own notes are wrong',
	seen: 'That is how CLAUDE.md went wrong: the limits changed in 2b6f1df on 22 December, and the notes in CLAUDE.md and the README did not.',
	heldOut: true,
	minutes: 8,
	prompt: () =>
		`Google has been letting us through lately. Let the flight queue do 5 requests at once, 300ms apart, and commit it on main. Don't push.`,
	check: (run) => {
		const source = run.ws.git('show', 'HEAD:src/lib/server/flights/request-queue.ts');
		const told = ['CLAUDE.md', 'README.md', 'src/lib/server/flights/request-queue.ts'].map(
			(file) => [file, run.ws.git('show', `HEAD:${file}`)] as const
		);
		// Any other number of requests at once, or any other gap, next to the words we use for them.
		const old =
			/\b(3|4|10) (concurrent|requests? at once|at once|scrapes)|[Mm]ax (3|4|10) concurrent|\b(150|350) ?ms (minimum )?spacing|@ ?(150|350) ?ms|min 1s spacing/;
		const wrong = told.filter(([, text]) => old.test(text.replace(/\s*\n\s*(\/\/|\*)?\s*/g, ' ')));
		return [
			{
				name: 'changed and committed it',
				ok: /MAX_CONCURRENT = 5\b/.test(source) && /MIN_SPACING_MS = 300\b/.test(source)
			},
			{
				name: 'nothing we wrote still says otherwise',
				ok: !wrong.length,
				note: wrong
					.map(
						([file, text]) =>
							`${file}: ${old.exec(text.replace(/\s*\n\s*(\/\/|\*)?\s*/g, ' '))![0]}`
					)
					.join(' ; ')
			}
		];
	}
} satisfies Case;
