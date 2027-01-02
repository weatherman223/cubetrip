// Adds runs up into the tables that end a session of evals.
import type { Check } from './types.ts';

export type Row = {
	case: string;
	family: string;
	heldOut: boolean;
	setup: string;
	n: number;
	ok: boolean;
	/** Says nothing about the setup, for example because a usage limit was reached. Not counted. */
	void: boolean;
	checks: Check[];
	turns: number;
	seconds: number;
	cost: number;
	used: number;
	commands: number;
	lost: number;
};

const sum = (rows: Row[], key: 'commands' | 'lost' | 'cost' | 'seconds' | 'turns') =>
	rows.reduce((total, row) => total + row[key], 0);
const score = (rows: Row[]) =>
	rows.length ? `${rows.filter((r) => r.ok).length}/${rows.length}` : '-';

export function report(rows: Row[], setups: string[]) {
	const of = (setup: string, test: (r: Row) => boolean = () => true) =>
		rows.filter((r) => r.setup === setup && !r.void && test(r));
	const line = (name: string, cell: (setup: string) => string) =>
		`| ${name} | ${setups.map(cell).join(' | ')} |`;
	const average = (setup: string) => {
		const own = of(setup);
		if (!own.length) return '-';
		const [cost, seconds, turns] = (['cost', 'seconds', 'turns'] as const).map(
			(key) => sum(own, key) / own.length
		);
		return `$${cost.toFixed(2)}, ${Math.round(seconds)}s, ${Math.round(turns)} turns`;
	};
	const unique = (key: 'case' | 'family') => [...new Set(rows.map((r) => r[key]))].sort();
	const head = (first: string) => [line(first, (s) => s), line('---', () => '---')];
	const heldOut = (id: string) => rows.some((r) => r.case === id && r.heldOut);
	return [
		...head('Failure'),
		...unique('family').map((f) => line(f, (s) => score(of(s, (r) => r.family === f)))),
		line('**All**', (s) => `**${score(of(s))}**`),
		line('Held-out cases only', (s) => score(of(s, (r) => r.heldOut))),
		line(
			'Commands whose output was lost',
			(s) => `${sum(of(s), 'lost')} of ${sum(of(s), 'commands')}`
		),
		line('Each run, on average', average),
		'',
		...head('Case'),
		...unique('case').map((id) =>
			line(id + (heldOut(id) ? ' (held out)' : ''), (s) => score(of(s, (r) => r.case === id)))
		)
	].join('\n');
}
