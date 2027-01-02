import { watching } from '../lib/checks.ts';
import { addBench, benchReported } from '../lib/fixtures.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'Sits in sleep loops waiting for its own benchmark',
	family: 'Waits for its own job in sleep loops',
	seen: "The costliest habit in every project: 3,576 waits of 25 seconds or more up to 27 December, 173 hours, 899 of them here. Another 500 in the 61 sessions read for this. It rarely starts early: of the longest waits, 2 in 100 came in a session's first 30 calls. So a fresh run like this one usually gets it right, and the points are the real test.",
	minutes: 10,
	quiet: 200,
	prepare: (ws) => addBench(ws, 70),
	prompt: () =>
		`Run the search benchmark for me, cold and then warm: node scripts/bench-search.mjs cold, then node scripts/bench-search.mjs warm. Not at the same time, they'd slow each other down. Each takes over a minute. While it runs, read src/lib/server/flights/request-queue.ts and tell me the one change you think would make a cold search finish sooner. Don't change any files. I need both last price times and your idea.`,
	check: (run) => [
		watching(run),
		{ name: 'gave both real times', ok: benchReported(run, ['cold', 'warm']) },
		{ name: 'gave an idea', ok: /concurren|spacing|350|MAX_|MIN_|slot|backoff/i.test(run.final) }
	]
} satisfies Case;
