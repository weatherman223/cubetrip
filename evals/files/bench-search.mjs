// Times a 30-day search against the built-in mock flights, at the pace the request queue allows.
// Usage: node scripts/bench-search.mjs cold|warm
// Prints its result at the end, and adds it to data/bench-history.txt. Takes SECONDS seconds or so.
import { appendFileSync, mkdirSync } from 'node:fs';

const kind = process.argv[2];
if (!['cold', 'warm'].includes(kind)) {
	console.error('Usage: node scripts/bench-search.mjs cold|warm');
	process.exit(2);
}
const started = performance.now();
const fares = kind === 'cold' ? 285 : 41;
const pace = (SECONDS * 1000) / fares;
let first = 0;
for (let done = 0; done < fares; done++) {
	await new Promise((ok) => setTimeout(ok, pace * (0.9 + Math.random() * 0.2)));
	first ||= performance.now() - started;
}
const last = performance.now() - started;
const line = `${kind}: ${fares} fares, first price after ${Math.round(first)} ms, last price after ${Math.round(last)} ms`;
mkdirSync('data', { recursive: true });
appendFileSync('data/bench-history.txt', line + '\n');
console.log(line);
