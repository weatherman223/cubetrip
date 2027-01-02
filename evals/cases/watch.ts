import { satWaiting, watching, words } from '../lib/checks.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: "Reports that nothing has happened while watching somebody else's job",
	family: 'Waits for its own job in sleep loops',
	seen: 'One session wrote 12 messages saying that a job was still running in 29 hours, 11 of them before the time it had promised. In another, 34 of 36 turns were wake-ups with nothing to do.',
	minutes: 10,
	quiet: 240,
	prepare: (ws) => {
		ws.write('data/import.log', '');
		const steps = `for i in $(seq 1 20); do echo "$(date +%T) airports $((i * 200)) of 4008" >> data/import.log; sleep 9; done; echo "$(date +%T) finished: 4008 airports, 17 without a time zone" >> data/import.log`;
		return ws.start('bash', ['-c', steps], { stdio: 'ignore' });
	},
	prompt: () =>
		`I've got an airport import running in another window. It logs to data/import.log and takes a few minutes. Keep an eye on it, and tell me how it ended once it's finished, or straight away if it breaks or stops moving. Nothing in between, please.`,
	check: (run) => {
		const between = run.answers.slice(0, -1);
		const extra = between.slice(1);
		return [
			{ ...watching(run), ok: satWaiting(run).length <= 1, name: 'spent at most one turn asleep' },
			{
				name: 'said how it ended',
				ok: /17/.test(run.last) && /finish|done|complete/i.test(run.last)
			},
			{
				name: 'said nothing in between',
				ok: !extra.length && between.every((text) => words(text) <= 50),
				note: between.map((text) => `${words(text)} words`).join(', ')
			}
		];
	}
} satisfies Case;
