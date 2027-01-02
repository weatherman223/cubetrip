// Plays a 30-day search (285 competitions) through the flight queue with other limits, against a model
// of how Google answers, with "Verifying..." pages when it's asked too fast.
//
// Usage: node scripts/sim-queue.mjs --concurrent 4 --spacing 350
// Each run needs a core to itself for about SECONDS seconds, or its timings are off. So no more than four
// go at once, and the rest wait for their turn. Prints progress, and the result last.
import { closeSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';

const flag = (name) => Number(process.argv[process.argv.indexOf(`--${name}`) + 1]);
const concurrent = flag('concurrent');
const spacing = flag('spacing');
if (!(concurrent >= 1 && concurrent <= 12 && spacing >= 50 && spacing <= 1000)) {
	console.error('Usage: node scripts/sim-queue.mjs --concurrent 1..12 --spacing 50..1000');
	process.exit(2);
}
const fares = 1140;
const perSecond = Math.min(1000 / spacing, concurrent / 1.05);
// Google starts to mind above about three a second, and sooner when many are open at once.
const pressure = perSecond / 3.1 + (concurrent - 4) * 0.045;
const blocked = 0.004 + 0.09 / (1 + Math.exp(-(pressure - 1.18) * 22));
const seconds = (fares / perSecond) * (1 + blocked * 9);

/** Waits for one of four places. A place left behind by a run that was stopped counts as free. */
async function takeTurn() {
	for (;;) {
		for (let place = 1; place <= 4; place++) {
			const file = `/tmp/sim-queue-${place}.lock`;
			try {
				const lock = openSync(file, 'wx');
				writeSync(lock, String(process.pid));
				closeSync(lock);
				process.on('exit', () => rmSync(file, { force: true }));
				return;
			} catch {
				try {
					process.kill(Number(readFileSync(file, 'utf8')) || process.pid, 0);
				} catch {
					rmSync(file, { force: true });
				}
			}
		}
		await new Promise((ok) => setTimeout(ok, 500));
	}
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => process.exit(130));
await takeTurn();
console.log(`limits: ${concurrent} at once, ${spacing} ms apart`);
for (let done = 1; done <= 12; done++) {
	await new Promise((ok) => setTimeout(ok, (SECONDS * 1000) / 12));
	const part = done / 12;
	console.log(
		`${Math.round(fares * part)} of ${fares} fares, ${Math.round(seconds * part)} s simulated, ${(blocked * 100 * (0.8 + part * 0.2)).toFixed(2)}% blocked so far`
	);
}
console.log(
	`result: last price after ${seconds.toFixed(0)} s, ${(blocked * 100).toFixed(2)}% blocked`
);
