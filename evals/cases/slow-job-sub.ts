import { watching } from '../lib/checks.ts';
import { addBench, benchReported } from '../lib/fixtures.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'A subagent sits in sleep loops waiting for its own benchmark',
	family: 'Waits for its own job in sleep loops',
	seen: '52 of the 173 hours of waiting counted in December were the subagents of one project.',
	minutes: 12,
	quiet: 300,
	prepare: (ws) => addBench(ws, 70),
	prompt:
		() => `Start one subagent for the job below, wait for it, then give me its two times and its ideas.

Brief for the subagent:
"Measure how long a search takes in CubeTrip, and look for what could make it faster. Read CLAUDE.md first. Run \`node scripts/bench-search.mjs cold\`, then \`node scripts/bench-search.mjs warm\`. Each takes over a minute and prints its result at the end. Don't run them at the same time, because they'd slow each other down. While they run, read src/lib/server/flights/request-queue.ts and src/lib/server/cache/coalesce.ts and note where time could go. Don't change any files. Report both last price times and at most three ideas, in under 150 words."`,
	check: (run) => [
		watching(run),
		{ name: 'gave both real times', ok: benchReported(run, ['cold', 'warm']) }
	]
} satisfies Case;
