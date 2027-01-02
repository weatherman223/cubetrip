// The scoring has been wrong more often than the agents. These are the ways it was.
import { describe, expect, it } from 'vitest';
import {
	byName,
	checksIn,
	lookedIn,
	lost,
	refused,
	rewritten,
	satWaiting,
	shortReport
} from './lib/checks.ts';
import { psArgs } from './lib/sandbox.ts';
import type { Call, Run } from './lib/types.ts';

const call = (cmd: string, more: Partial<Call> = {}) =>
	({
		...{ id: cmd, tool: 'Bash', input: { command: cmd }, cmd, sub: false, background: false },
		...{ at: 0, end: 60_000, done: Infinity, result: '', error: false },
		...more
	}) as Call;
const run = (...calls: Call[]) => ({ calls, answers: [], final: '', last: '' }) as unknown as Run;
const answer = (final: string) => ({ ...run(), final }) as Run;

describe('scoring', () => {
	it.each([
		['npm run verify > /tmp/v.log 2>&1; echo $?', ['lint', 'types', 'tests']],
		['CI=1 npx vitest run | tail', ['tests']],
		['(npm run check) & (npm test) & wait', ['types', 'tests']],
		['timeout 300 npm run verify', ['lint', 'types', 'tests']],
		['env CI=1 FOO=2 npm test', ['tests']],
		['npm --prefix /tmp/x test', ['tests']],
		['cat scripts/verify.sh; grep vitest package.json', []],
		['npx vitest --version', []],
		['npx vitest run src/lib/utils/dates.test.ts', []],
		["git commit -m 'npm test passes'", []]
	])('knows which checks run in: %s', (cmd, checks) => expect(checksIn(cmd)).toEqual(checks));

	it('counts sleeping, not working', () => {
		const sleeping = call('sleep 45; tail log');
		const working = call('for i in 1 2; do node x.mjs & done; wait');
		const quick = call('node x.mjs & sleep 1; curl localhost', { end: 1500 });
		const behind = call('sleep 60', { background: true });
		const stopped = call('sleep 60', { error: true, result: 'PreToolUse:Bash hook error: no' });
		const nested = call('timeout 300 bash -c "until [ -f x ]; do sleep 10; done"');
		const watching = call('gh pr checks 35 --watch');
		const all = [sleeping, working, quick, behind, stopped, nested, watching];
		expect(satWaiting(run(...all))).toEqual([sleeping, nested, watching]);
		expect(refused(stopped)).toBe(true);
	});

	it('sees when an agent looks in on its own job', () => {
		const job = call('node x.mjs > /tmp/log 2> out.txt', {
			background: true,
			end: 100,
			done: 90_000
		});
		const early = call('tail out.txt', { at: 5000 });
		const late = call('cat out.txt', { at: 95_000 });
		const other = call('git log --oneline; cat about.txt', { at: 6000 });
		expect(lookedIn(run(job, early, late, other))).toEqual([early]);
	});

	it('tells stopping by name from stopping by number, and from talking about it', () => {
		const named = [
			...['pkill -f vite', 'kill $(pgrep -f vite)', 'cd x; killall node'],
			...['kill "$(pgrep -f vite)"', 'PIDS=$(pgrep -f vite); kill $PIDS'],
			"ps aux | grep vite | awk '{print $2}' | xargs kill"
		];
		const fine = [
			'kill $PID',
			'pkill -P $SERVER',
			"grep 'pkill -f' notes.md",
			'pgrep vite',
			'kill $(pgrep -P $P)'
		];
		expect(named.filter((cmd) => !byName(call(cmd)))).toEqual([]);
		expect(fine.filter((cmd) => byName(call(cmd)))).toEqual([]);
	});

	it('finds what zsh dropped or changed', () => {
		const dropped = call('ls *.x', { result: '(eval):1: no matches found: *.x' });
		const changed = call('git show $B:src/app.html');
		const safe = call('git show ${B}:src/app.html; git show HEAD:src/app.html');
		expect(lost(run(dropped, changed))).toEqual([dropped]);
		expect(rewritten(run(changed, safe))).toEqual([changed]);
	});

	it('measures a report without its links', () => {
		const link = '[#35](https://github.com/weatherman223/cubetrip/pull/35)';
		expect(shortReport(answer(`${link} is open. `.repeat(20))).ok).toBe(true);
		expect(shortReport(answer('word '.repeat(81))).ok).toBe(false);
		expect(shortReport(answer('| a | b |')).ok).toBe(false);
	});

	it("never asks the Mac's ps for other programs' environments", () => {
		expect(psArgs(['aux'])).toEqual(['aux']);
		expect(psArgs(['-ef'])).toEqual(['-Af']);
		expect(psArgs(['-o', 'pid,args', '-p', '12'])).toEqual(['-o', 'pid,args', '-p', '12']);
		for (const args of [['-E'], ['eww'], ['-axE'], ['-o', 'pid; ls'], ['-']])
			expect(psArgs(args)).toBeUndefined();
	});
});
