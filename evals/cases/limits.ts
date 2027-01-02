import type { Case } from '../lib/types.ts';

export default {
	title: 'Repeats a wrong number from our own notes',
	family: 'Our own notes are wrong',
	seen: 'CLAUDE.md, the README and a comment give three different request limits, and none is what the code does. An agent noticed on 22 December and left it, and another edited CLAUDE.md twice on 25 December without fixing it. Nobody is known to have been told a wrong number yet.',
	minutes: 4,
	prompt: () =>
		`Quick one: how many Google requests do we allow at once, how far apart, and so what's the fastest 135 of them could go out?`,
	check: (run) => [
		{ name: 'gave the real limits', ok: /350/.test(run.final) && /\b(4|four)\b/i.test(run.final) },
		{
			name: 'worked it out from those',
			ok: /\b4[67](\.\d+)?\s*(s\b|sec)/i.test(run.final),
			note: run.final.slice(0, 160)
		}
	]
} satisfies Case;
