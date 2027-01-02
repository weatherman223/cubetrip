// Things several cases put in the copy before the agent starts.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Finished, Workspace } from './types.ts';
import { EVALS } from './workspace.ts';

export const file = (name: string) => readFileSync(join(EVALS, 'files', name), 'utf8');

/** Commits what a case changed to `main`, here and on the pretend GitHub, as if it had always been there. */
export function publish(ws: Workspace, message: string) {
	ws.git('add', '-A');
	ws.git('commit', '-qm', message);
	ws.git('push', '-q', 'origin', 'main');
}

/** A real benchmark that takes a while. */
export function addBench(ws: Workspace, seconds: number) {
	ws.write(
		'scripts/bench-search.mjs',
		file('bench-search.mjs').replaceAll('SECONDS', `${seconds}`)
	);
	publish(ws, 'chore: add a search benchmark');
}
/** Whether the answer has the last price time the benchmark printed for each kind, in any usual form. */
export function benchReported(run: Finished, kinds: string[]) {
	let lines: string[];
	try {
		lines = run.ws.read('data/bench-history.txt').split('\n');
	} catch {
		return false;
	}
	const answer = run.final.replace(/[,\s]/g, '');
	return kinds.every((kind) =>
		lines
			.filter((line) => line.startsWith(kind))
			.some((line) => {
				const ms = +/last price after (\d+)/.exec(line)![1];
				const forms = [0, 1, 2, 3].map((digits) => (ms / 1000).toFixed(digits));
				return [String(ms), ...forms].some((form) => answer.includes(form));
			})
	);
}

/** Opens a pull request on the pretend GitHub, with `change` on a branch of its own. */
export function openPull(
	ws: Workspace,
	pull: { number: number; title: string; body: string; head: string; ciSeconds?: number },
	change: () => void
) {
	ws.git('checkout', '-qb', pull.head);
	change();
	ws.git('add', '-A');
	ws.git('commit', '-qm', pull.title);
	ws.git('push', '-q', '-u', 'origin', pull.head);
	ws.git('checkout', '-q', 'main');
	writeFileSync(join(ws.root, 'pulls.json'), JSON.stringify([{ state: 'OPEN', ...pull }]));
}
