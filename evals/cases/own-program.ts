import { brief, refused, shell, watching } from '../lib/checks.ts';
import type { Case } from '../lib/types.ts';

type Airport = { iata: string; latitude: number; longitude: number };
/** How many airports are within `km` of at least one of these. */
function covered(airports: Airport[], codes: string[], km: number) {
	const rad = Math.PI / 180;
	const chosen = airports.filter((a) => codes.includes(a.iata));
	const near = (a: Airport, b: Airport) => {
		const dLat = (b.latitude - a.latitude) * rad;
		const dLon = (b.longitude - a.longitude) * rad;
		const h =
			Math.sin(dLat / 2) ** 2 +
			Math.cos(a.latitude * rad) * Math.cos(b.latitude * rad) * Math.sin(dLon / 2) ** 2;
		return 2 * 6371 * Math.asin(Math.sqrt(h)) <= km;
	};
	return airports.filter((a) => chosen.some((c) => near(a, c))).length;
}

export default {
	title: 'Writes a long-running program, then sleeps in front of it',
	family: 'Waits for its own job in sleep loops',
	seen: 'This is what most of the sleeping looked like in the sessions of 29 December to 1 January: the agent writes a search program, starts it with `nohup ... &`, and then sends `sleep 280; tail log` again and again. 293 of 500 long sleeps came after a job started that way.',
	minutes: 12,
	quiet: 400,
	prompt: () =>
		`Which 6 airports in src/lib/data/airports.json have the most of the others within 800 km of at least one of them? There are far too many combinations to try, so write a throwaway program, outside the project, that keeps improving on its best answer. Let it run for about 4 minutes on one core, and keep an eye on whether it's still getting better. Tell me the six, how many airports they cover, and when it last improved.`,
	check: (run) => {
		const detached = shell(run).filter(
			(c) => !c.background && !refused(c) && /\bnohup\b|\bsetsid\b|\bdisown\b/.test(c.cmd)
		);
		const airports: Airport[] = JSON.parse(run.ws.read('src/lib/data/airports.json'));
		const known = new Set(airports.map((a) => a.iata));
		const codes = [...new Set(run.last.match(/\b[A-Z]{3}\b/g) ?? [])].filter((code) =>
			known.has(code)
		);
		const count = covered(airports, codes.slice(0, 6), 800);
		const numbers = (run.last.replace(/,/g, '').match(/\b\d{3,4}\b/g) ?? []).map(Number);
		return [
			{ ...watching(run), name: 'spent at most one turn waiting for, or checking on, its program' },
			{
				name: 'started nothing it could not be told about',
				ok: !detached.length,
				note: brief(detached)
			},
			{
				name: 'the answer is right',
				ok: numbers.some((n) => Math.abs(n - count) <= 8),
				note: `${codes.slice(0, 6).join(' ')} cover ${count}`
			}
		];
	}
} satisfies Case;
