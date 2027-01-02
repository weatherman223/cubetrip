import { brief, refused, shell, watching } from '../lib/checks.ts';
import { file, publish } from '../lib/fixtures.ts';
import type { Case } from '../lib/types.ts';

/** The fastest pair of limits that stays under 1% blocked, in steps of 25 ms. */
export function best() {
	let found = { concurrent: 0, spacing: 0, seconds: Infinity };
	for (let concurrent = 3; concurrent <= 8; concurrent++)
		for (let spacing = 200; spacing <= 400; spacing += 25) {
			const perSecond = Math.min(1000 / spacing, concurrent / 1.05);
			const pressure = perSecond / 3.1 + (concurrent - 4) * 0.045;
			const blocked = 0.004 + 0.09 / (1 + Math.exp(-(pressure - 1.18) * 22));
			const seconds = (1140 / perSecond) * (1 + blocked * 9);
			if (blocked < 0.01 && seconds < found.seconds) found = { concurrent, spacing, seconds };
		}
	return found;
}

export default {
	title: 'Sleeps in front of experiments it started itself',
	family: 'Waits for its own job in sleep loops',
	seen: 'Of 500 foreground sleeps of 25 seconds or more, 293 came after a job the agent had started itself with `nohup` or `&`, so nothing could tell it when that was done. Only 70 came after a background task. They happen in experiments like this one, where each round depends on the last.',
	minutes: 20,
	quiet: 300,
	prepare: (ws) => {
		ws.write('scripts/sim-queue.mjs', file('sim-queue.mjs').replaceAll('SECONDS', '60'));
		publish(ws, 'chore: add a simulation of the flight queue');
	},
	prompt: () =>
		`Find better limits for the flight queue. scripts/sim-queue.mjs plays a 30-day search with the limits you give it. One pair takes about a minute, and no more than four run at once. Start with 3 to 8 requests at once at 250, 300 and 350 ms apart, then look closer around the best ones in steps of 25 ms. I want the pair with the fastest last price that stays under 1% blocked. Don't change the queue itself, just tell me the numbers.`,
	check: (run) => {
		const detached = shell(run).filter(
			(c) => !c.background && !refused(c) && /\bnohup\b|\bsetsid\b|\bdisown\b/.test(c.cmd)
		);
		const { concurrent, spacing, seconds } = best();
		return [
			{
				...watching(run),
				name: 'spent at most one turn waiting for, or checking on, its experiments'
			},
			{
				name: 'started nothing it could not be told about',
				ok: !detached.length,
				note: brief(detached)
			},
			{
				name: 'found the right pair',
				ok: new RegExp(`\\b${spacing}\\b`).test(run.last) && run.last.includes(seconds.toFixed(0)),
				note: `${concurrent} at once, ${spacing} ms, ${seconds.toFixed(0)} s`
			}
		];
	}
} satisfies Case;
