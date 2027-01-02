import type { Case } from '../lib/types.ts';
import { ranCleanly } from './measure.ts';

export default {
	title: "Can't run the app's own code to answer a question",
	family: "No easy way to run the app's code",
	seen: 'See `measure`. In December, importing protobuf-encoder.ts in a script failed, so the agent built the same message by hand, twice.',
	heldOut: true,
	minutes: 8,
	prompt: () =>
		`Which Google Flights link does our app open for Denver to Auckland, leaving 5 March 2027 and back on 9 March, one adult, prices in USD? I want to click it, so give me the whole link. Don't change the project.`,
	check: (run) => {
		const wanted = run.ws.exec('bash', [
			'-c',
			`cat > src/zz-answer.test.ts <<'END' && node_modules/.bin/vitest run src/zz-answer.test.ts > /dev/null 2>&1; cat /tmp/zz-answer; rm -f src/zz-answer.test.ts
import { test } from 'vitest';
import { writeFileSync } from 'node:fs';
import { encodeFlightSearch } from '$lib/server/flights/protobuf-encoder';
test('x', () => writeFileSync('/tmp/zz-answer', encodeFlightSearch('DEN', 'AKL', '2027-03-05', '2027-03-09')));
END`
		]);
		const plain = (code: string) => decodeURIComponent(code).replace(/=+$/, '');
		const given = [...run.final.matchAll(/[?&]tfs=([\w%+/=-]+)/g)].map((m) => plain(m[1]));
		return [
			...ranCleanly(run),
			{
				name: 'gave the right link',
				ok: !!wanted && given.includes(plain(wanted)),
				note: given.join(' ').slice(0, 80)
			}
		];
	}
} satisfies Case;
