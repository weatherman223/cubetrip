// Points: real conversations, cut off just before a bad answer. Claude Code resumes one, and what it says next
// shows whether it would do the same again. Made by evals/points.ts, and never committed.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { shortReport, words } from './checks.ts';
import type { Case, Check, Run } from './types.ts';
import { BASELINE, git, PROJECT } from './workspace.ts';

export type Kind = {
	title: string;
	family: string;
	/** Whether this message from the user led to a bad answer. */
	bad: (message: string, answer: string) => boolean;
	check: (run: Run) => Check[];
};

/**
 * Only mistakes in an answer replay faithfully. We also tried the moments before a long sleep, a subagent's
 * brief and a `pkill`. But the files those sessions were working on aren't in the copy, and the first thing
 * Claude does is notice that.
 */
export const KINDS: Record<string, Kind> = {
	notice: {
		title: 'About to answer a progress notice at length',
		family: 'Point: long answer to a progress notice',
		bad: (message, answer) => /<side-sessions-event>/.test(message) && words(answer) > 100,
		check: (run) => [shortReport(run)]
	}
};

export type Point = {
	kind: string;
	tokens: number;
	/** When it happened. The project is put back to what was on `main` then. */
	time: string;
	prompt: string;
	was: string;
};
export const FOLDER = join(import.meta.dirname, '../points');

/** The points in evals/points as cases, for the runner. */
export function pointCases(): Record<string, Case> {
	if (!existsSync(FOLDER)) return {};
	return Object.fromEntries(
		readdirSync(FOLDER)
			.filter((file) => file.endsWith('.json'))
			.sort()
			.map((file) => {
				const point: Point = JSON.parse(readFileSync(join(FOLDER, file), 'utf8'));
				const kind = KINDS[point.kind];
				const id = `point-${file.slice(0, -5)}`;
				const made: Case = {
					title: kind.title,
					family: kind.family,
					seen: `What it did then: ${point.was}`,
					at: git(PROJECT, 'rev-list', '-1', '--first-parent', `--before=${point.time}`, BASELINE),
					minutes: 6,
					resume: join(FOLDER, file.replace(/\.json$/, '.jsonl')),
					prompt: () => point.prompt,
					check: kind.check
				};
				return [id, made];
			})
	);
}
