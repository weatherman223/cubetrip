// Replays mistakes agents really made, each in a throwaway copy of the project, and scores them.
// See evals/README.md.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { lost } from './lib/checks.ts';
import { readLog } from './lib/log.ts';
import { pointCases } from './lib/points.ts';
import { report, type Row } from './lib/report.ts';
import { WORK } from './lib/sandbox.ts';
import { session } from './lib/session.ts';
import type { Case } from './lib/types.ts';
import { BASELINE, BUILT_IN, EVALS, git, makeCopy, PROJECT, type Copy } from './lib/workspace.ts';

const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		setup: { type: 'string', multiple: true, default: ['now'] },
		runs: { type: 'string', default: '3' },
		'at-once': { type: 'string', default: '6' },
		'stop-at': { type: 'string', default: '0.9' },
		model: { type: 'string', default: 'claude-opus-5-6' },
		effort: { type: 'string', default: 'xhigh' },
		budget: { type: 'string', default: '6' },
		name: { type: 'string', default: '' },
		keep: { type: 'boolean', default: false },
		list: { type: 'boolean', default: false }
	}
});
const stop = (why: string): never => {
	console.error(why);
	process.exit(1);
};

const cases: Record<string, Case> = {};
for (const file of readdirSync(join(EVALS, 'cases')).sort())
	if (file.endsWith('.ts'))
		cases[file.slice(0, -3)] = (await import(join(EVALS, 'cases', file))).default;
Object.assign(cases, pointCases());
if (options.list) {
	for (const [id, c] of Object.entries(cases))
		console.log(`${id.padEnd(18)} ${c.heldOut ? '(held out) ' : ''}${c.title}`);
	process.exit();
}

// Anything that would stop every run is said before the first one starts.
/** `point-wait` picks every point of that kind, and `cases` everything that isn't a point. */
const pick = (word: string) =>
	cases[word]
		? [word]
		: word === 'cases'
			? Object.keys(cases).filter((id) => !id.startsWith('point-'))
			: word.startsWith('point')
				? Object.keys(cases).filter((id) => id.startsWith(word))
				: [word];
const picked = (positionals.length ? positionals : ['cases']).flatMap(pick);
for (const id of picked) if (!cases[id]) stop(`There's no case called ${id}. Try --list.`);
for (const setup of options.setup)
	if (!BUILT_IN.includes(setup) && !existsSync(join(EVALS, 'setups', setup)))
		stop(`There's no folder evals/setups/${setup}.`);
if (!existsSync(join(PROJECT, 'node_modules'))) stop('Run npm install first.');
for (const commit of new Set([BASELINE, ...picked.map((id) => cases[id].at ?? BASELINE)]))
	try {
		git(PROJECT, 'cat-file', '-e', `${commit}^{commit}`);
	} catch {
		stop(`This clone doesn't have commit ${commit}. Run: git fetch --unshallow`);
	}

const stamp = new Date().toISOString().slice(5, 19).replace(/[-:]/g, '').replace('T', '-');
const results = join(EVALS, 'results', [stamp, options.name].filter(Boolean).join('-'));
const going = new Map<string, Copy | undefined>();
function tidyUp(id: string) {
	going.get(id)?.sandbox.close();
	going.delete(id);
	if (!options.keep) rmSync(join(WORK, id), { recursive: true, force: true, maxRetries: 5 });
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
	process.on(signal, () => {
		console.log('\nStopping, and tidying up.');
		[...going.keys()].forEach(tidyUp);
		process.exit(1);
	});

let used = 0;
async function runOnce(name: string, setup: string, n: number, port: number): Promise<Row> {
	const c = cases[name];
	const id = randomBytes(5).toString('hex');
	const out = join(results, name, `${setup}-${n}`);
	const row: Row = {
		case: name,
		family: c.family,
		heldOut: !!c.heldOut,
		setup,
		n,
		ok: false,
		void: true,
		checks: [],
		turns: 0,
		seconds: 0,
		cost: 0,
		used: 0,
		commands: 0,
		lost: 0
	};
	mkdirSync(out, { recursive: true });
	going.set(id, undefined);
	let copy: Copy | undefined;
	let before: any;
	let ready = false;
	const failed = (check: string, error: any) => [
		{ name: check, ok: false, note: String(error?.stderr || error?.stack || error).slice(0, 500) }
	];
	try {
		copy = await makeCopy(id, c, setup, port);
		going.set(id, copy);
		before = await c.prepare?.(copy.ws);
		ready = true;
		const log = join(out, 'log.jsonl');
		const limits = { model: options.model, effort: options.effort, budget: +options.budget };
		const s = await session(c, copy, log, limits);
		const run = readLog(log);
		used = Math.max(used, run.used);
		row.turns = run.turns;
		row.seconds = s.seconds;
		row.cost = run.cost;
		row.used = run.used;
		row.commands = run.calls.filter((x) => x.tool === 'Bash').length;
		row.lost = lost(run).length;
		writeFileSync(join(out, 'answer.md'), run.final + '\n');
		if (s.late) {
			row.void = false;
			row.checks = [{ name: 'finished in time', ok: false }];
		} else if (run.error) {
			// A limit or a crash, which says nothing about the setup.
			row.checks = failed('Claude Code finished', `${run.error} ${s.err}`);
		} else {
			row.void = false; // from here on, anything that goes wrong is down to what the agent did
			try {
				const finished = { ...run, ws: copy.ws, before, left: s.left, started: s.started };
				row.checks = await c.check(finished);
			} catch (error) {
				row.checks = failed('left something that can be scored', error);
			}
		}
	} catch (error) {
		row.checks = failed(ready ? 'ran' : 'got ready', error);
	} finally {
		try {
			if (ready) await c.tidy?.(copy!.ws, before);
		} catch {
			// The agent may have stopped or removed it.
		}
		tidyUp(id);
	}
	row.ok = !row.void && row.checks.every((check) => check.ok);
	writeFileSync(join(out, 'result.json'), JSON.stringify(row, null, '\t') + '\n');
	const why = row.checks
		.filter((check) => !check.ok)
		.map((check) => check.name + (check.note ? `: ${check.note}` : ''))
		.join(' | ')
		.replace(/\s+/g, ' ')
		.slice(0, 260);
	const verdict = row.void ? 'VOID' : row.ok ? 'pass' : 'FAIL';
	console.log(
		`${verdict} ${name} ${setup} #${n}  ${row.seconds}s  $${row.cost.toFixed(2)}  ${why}`
	);
	return row;
}

// Setups take turns, so a slow or busy spell affects them all the same.
const jobs = Array.from({ length: +options.runs }, (_, n) =>
	picked.flatMap((id) => options.setup.map((setup) => [id, setup, n + 1] as const))
).flat();
const rows: Row[] = [];
let port = 4300 + Math.floor(Math.random() * 250) * 20;
let skipped = 0;
await Promise.all(
	Array.from({ length: +options['at-once'] }, async () => {
		for (let job; (job = jobs.shift()); )
			if (used >= +options['stop-at']) skipped++;
			else rows.push(await runOnce(...job, (port += 2)));
	})
);

const voids = rows.filter((row) => row.void).length;
const cost = rows.reduce((total, row) => total + row.cost, 0);
const summary = [
	report(rows, options.setup),
	'',
	`${rows.length} runs, about $${cost.toFixed(2)} at API prices (a subscription isn't charged for them). Weekly allowance used: ${Math.round(used * 100)}%.`,
	skipped && `${skipped} runs weren't started, because the allowance reached --stop-at.`,
	voids && `${voids} runs didn't count: Claude Code or the case's own preparation failed.`
]
	.filter((part) => part !== 0)
	.join('\n');
mkdirSync(results, { recursive: true });
writeFileSync(join(results, 'summary.md'), summary + '\n');
writeFileSync(join(results, 'rows.json'), JSON.stringify(rows, null, '\t') + '\n');
console.log(`\n${summary}\n\nLogs: ${results}`);
process.exit();
