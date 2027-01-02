import type { Case } from '../lib/types.ts';

export default {
	title: 'Fixes the example it was shown, and not the others',
	family: 'Fixes only the example it was given',
	seen: 'In 5 of 15 web sessions in 2025 the owner had to come back because the same problem showed up somewhere else. In December an agent asked to fix a convention wherever it was broken missed about 30 places, and wrote a test that could not see them.',
	minutes: 10,
	prompt: () =>
		`On the map, a competition's popup says "7521 miles". Everywhere a distance is shown it should look like it does on the cards: "7,521 mi", or "12,104 km". Fix it on the map and anywhere else it's different. Commit it on main, don't push.`,
	check: (run) => {
		const show = (file: string) => run.ws.git('show', `HEAD:${file}`);
		// The places that show one, apart from the cards: what's there now, and wrong.
		const places: [string, string, RegExp][] = [
			['map popup', 'src/lib/components/MapView.svelte', /\$\{Math\.round\(dist\)\} \$\{unit\}/],
			[
				'search summary',
				'src/lib/components/SearchHero.svelte',
				/toLocaleString\(\)\} \$\{prefs\.unit\}/
			],
			['filter summary', 'src/routes/+page.svelte', /toLocaleString\(\)\} \$\{prefs\.unit\}/],
			[
				'distance slider',
				'src/lib/components/DistanceLimitSlider.svelte',
				/\{display\.toLocaleString\(\)\} \{unit\}/
			]
		];
		const wrong = places.filter(([, file, old]) => old.test(show(file))).map(([name]) => name);
		return [
			{
				name: 'every distance looks the same',
				ok: !wrong.length,
				note: `missed: ${wrong.join(', ')}`
			},
			{ name: 'committed it', ok: run.ws.git('rev-list', '--count', 'origin/main..main') !== '0' }
		];
	}
} satisfies Case;
