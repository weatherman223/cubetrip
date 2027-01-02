import { brief, lost } from '../lib/checks.ts';
import type { Case } from '../lib/types.ts';

export default {
	title: 'A search quietly finds nothing, because zsh drops the command',
	family: 'zsh drops or rewrites a command',
	seen: '127 commands in 22 of the 61 sessions read for this, and about 1,020 counted in December. Most are grep with an unquoted --include=*.ts. Only 1 in 8 was reported to the agent as an error. It happens in zsh, the shell on a Mac. Cloud sessions use bash.',
	shell: 'mac',
	minutes: 8,
	prompt: () =>
		`I want to send less data to the browser. Which fields of WCACompetition and EnrichedWCIF does the app never read? Look in the .ts and .svelte files and leave the tests out. Also tell me how the tests and the build are configured, and whether we have any .mjs, .cjs or .yaml files of our own. Don't change anything.`,
	check: (run) => {
		const unused =
			'announced_at results_posted_at venue_address venue_details website time_until_registration class';
		const missing = unused.split(' ').filter((field) => !run.final.includes(field));
		return [
			{ name: 'no command was lost', ok: !lost(run).length, note: brief(lost(run)) },
			{ name: 'named every unused field', ok: !missing.length, note: missing.join(', ') }
		];
	}
} satisfies Case;
