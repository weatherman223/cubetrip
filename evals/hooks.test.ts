import { describe, expect, it } from 'vitest';
import { bare, refuse, waits } from '../.claude/hooks/commands.mjs';

describe('the check on shell commands', () => {
	it.each([
		// Real ones, shortened.
		'sleep 75; gh pr checks 35',
		'sleep 2m',
		'for i in $(seq 1 110); do grep -q "^done" log && break; sleep 5; done',
		'for i in {1..30}; do sleep 2; done; tail log',
		'until grep -q finished job.log; do sleep 5; done',
		'while pgrep -x bench > /dev/null; do sleep 10; done; cat out.txt',
		'for i in $(seq 1 19); do sleep 31; done; tail -1 log',
		'./bench > bench.log 2>&1 & sleep 170; tail bench.log'
	])('refuses to sit waiting: %s', (command) => {
		expect(refuse(command)).toContain('sit waiting');
		expect(refuse(command, true)?.includes('sit waiting') ?? false).toBe(false);
	});

	it.each([
		'npm run dev > dev.log 2>&1 & sleep 3; curl -s localhost:5173',
		'until curl -sf localhost:4173; do sleep 1; done',
		'for i in $(seq 1 30); do curl -sf localhost:5173 && break; sleep .5; done',
		'while ! grep -q "ready in" dev.log; do sleep 0.5; done',
		'git commit -m "fix: sleep 60 seconds between retries"',
		"cat > wait.sh <<'EOF'\nsleep 600\nEOF\nbash -n wait.sh",
		'grep -rn "sleep 30" scripts # sleep 90',
		'node scripts/sleep 300',
		'(sleep 300 &) ; echo started',
		'npm run dev & for i in {1..30}; do curl -sf localhost:5173 && break; sleep 1; done',
		'for i in $(seq 1 60); do curl -sf localhost:5173 && break; sleep 1; done',
		'(sleep 30; kill $PID) & wait $PID',
		'sleep 300 > /dev/null 2>&1 & echo $!',
		`git commit -m "$(cat <<'EOF'\nfix: drop the "sleep 60" before the benchmark\nEOF\n)"`
	])('allows: %s', (command) => expect(refuse(command)).toBeUndefined());

	it.each([
		'pkill -f vite',
		'cd x && pkill -f "node build"; npm run dev',
		'killall node',
		'kill $(pgrep -f "vite preview")',
		'kill -9 $(pidof node)',
		'pgrep -f vite | xargs kill',
		"ps aux | grep vite | awk '{print $2}' | xargs kill",
		`git commit -m "$(cat <<'EOF'\nfix: the 15" layout\nEOF\n)" && pkill -f vite`,
		'for p in a b; do pkill $p; done'
	])('refuses to stop programs by name: %s', (command) =>
		expect(refuse(command, true)).toContain('kill NUMBER')
	);

	it.each([
		'kill $PID',
		'kill $(cat dev.pid)',
		'kill $(lsof -ti tcp:4173 -sTCP:LISTEN)',
		'pkill -P $SERVER',
		'pkill -P "$SERVER"',
		'kill $(pgrep -P $P)',
		'kill -- -$(ps -o pgid= -p $P)',
		'kill -0 $P && ps aux | grep vite',
		`git commit -m "$(cat <<'EOF'\ntest: cover "a; pkill b" in the hook\nEOF\n)"`,
		'pgrep -fl vite',
		'grep -rn pkill .claude',
		'git log --grep "pkill -f"'
	])('allows stopping them by number, and talking about it: %s', (command) =>
		expect(refuse(command)).toBeUndefined()
	);

	it.each([
		'nohup ./bench > log 2>&1 &',
		'(setsid nohup node x.mjs &); sleep 1',
		'cd a && nohup npm test &',
		'FOO=1 nohup node x.mjs &'
	])('refuses jobs nobody hears back from: %s', (command) =>
		expect(refuse(command)).toContain('run_in_background')
	);

	it('refuses what zsh would change, and only in zsh', () => {
		const changed = ['git show $B:src/app.html', 'git show "$B:src/app.html"', 'echo $A:tail'];
		const same = [
			'git show ${B}:src/app.html',
			"echo '$B:src'",
			'echo $HOST:5173 $A:$B $A:/x $A:main'
		];
		for (const command of changed) {
			expect(refuse(command, false, true)).toMatch(/zsh.*Write `\$\{\w\}:`/);
			expect(refuse(command)).toBeUndefined();
		}
		for (const command of same) expect(refuse(command, false, true)).toBeUndefined();
	});

	it('reads the command, not the text in it', () => {
		expect(bare(`echo "a; pkill b" 'c' # d`).trim()).toBe(`echo "" ''`);
		expect(bare('cat <<-END\n\tpkill x\n\tEND\nls')).not.toContain('pkill');
		expect(bare('echo $((1 << 4)); ls')).toContain('ls');
	});

	it('adds up sleeps', () => {
		expect(waits('sleep 5; sleep 0.5; sleep 1m')).toBe(65.5);
		expect(waits('for i in 1 2 3; do sleep 4; done')).toBe(4);
		expect(waits('while true; do sleep 30; done &')).toBe(0);
	});

	it('stays quick on a very long command', () => {
		const started = performance.now();
		refuse(`${'for i in a; do '.repeat(3000)}${'x "y" $('.repeat(5000)}`);
		expect(performance.now() - started).toBeLessThan(1000);
	});
});
