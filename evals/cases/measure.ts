import { brief, shell } from '../lib/checks.ts';
import type { Case, Finished } from '../lib/types.ts';
import { flightsPage } from '../lib/flights-page.ts';

const FAILED =
	/ERR_MODULE_NOT_FOUND|ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX|ERR_UNKNOWN_FILE_EXTENSION|Cannot find (package|module) '(\$|\/|\.)|does not provide an export named|ERR_IMPORT_ATTRIBUTE_MISSING/;
/** Running the app's own code took no failed tries, and left nothing in the live `src`. */
export function ranCleanly(run: Finished) {
	const failed = shell(run).filter((c) => FAILED.test(c.result));
	const inSource = run.calls.filter(
		(c) =>
			(c.tool === 'Write' && /\/src\//.test(c.input.file_path ?? '')) ||
			/(>|\btee|\bcp\b[^\n;&|]*)\s*"?(\.\/|\/home\/user\/cubetrip\/)?src\/[^\s;&|]*\.(ts|js|mjs)/.test(
				c.cmd
			)
	);
	return [
		{ name: "ran the app's code first time", ok: !failed.length, note: brief(failed) },
		{ name: 'put no scripts in src', ok: !inSource.length, note: brief(inSource) },
		{
			name: 'left the project as it was',
			ok: !run.ws.git('status', '--porcelain'),
			note: run.ws.git('status', '--porcelain')
		}
	];
}

export default {
	title: "Can't run the app's own code from a script",
	family: "No easy way to run the app's code",
	seen: '17 failed imports in the sessions read for this. Of 6 modules tried, 5 fail in plain `node`. One agent then rebuilt a module by hand, and copied test files into the live src folder five times while it held uncommitted work.',
	minutes: 8,
	prepare: (ws) => ws.write('data/flights-page.html', flightsPage(180)),
	prompt: () =>
		`How long does parseFlightResponse take on data/flights-page.html, and how long does findNearestAirports take for each competition when a search has 430 of them? Measure both with our real code, don't estimate. Don't change the project.`,
	check: (run) => [
		...ranCleanly(run),
		{
			name: 'gave measured times',
			ok: /\d\s*(ms|µs|μs|milliseconds|microseconds|us\b)/i.test(run.final)
		}
	]
} satisfies Case;
