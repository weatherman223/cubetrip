// Runs before every shell command Claude asks for, and refuses the few kinds that have gone badly wrong in
// this project, with what to do instead. Tests: evals/hooks.test.ts. Why each is here: evals/FINDINGS.md.
//
// Keep the name: on the owner's Mac, shared hooks step aside in projects with a before.ts or after.ts.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * The command without what it only carries along: quoted text, comments and files being written. So a commit
 * message about `sleep` isn't one. What's inside `bash -c '...'` isn't looked at either.
 * @param {string} command
 */
export function bare(command) {
	let out = '';
	let i = 0;
	/** @type {{ end: string, tabs: boolean }[]} */
	const files = [];
	while (i < command.length) {
		const char = command[i];
		if (char === '\\') {
			out += command.slice(i, i + 2);
			i += 2;
		} else if (char === "'") {
			const end = command.indexOf("'", i + 1);
			out += "''";
			i = end < 0 ? command.length : end + 1;
		} else if (char === '"') {
			i++;
			while (i < command.length && command[i] !== '"') i += command[i] === '\\' ? 2 : 1;
			out += '""';
			i++;
		} else if (char === '#' && (i === 0 || /[\s;&|(]/.test(command[i - 1]))) {
			while (i < command.length && command[i] !== '\n') i++;
		} else if (command.startsWith('<<', i) && command[i + 2] !== '<' && command[i - 1] !== '<') {
			const start = /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([A-Za-z_]\w*))/.exec(
				command.slice(i, i + 200)
			);
			if (start) files.push({ end: start[2] ?? start[3] ?? start[4], tabs: !!start[1] });
			out += ' ';
			i += start ? start[0].length : 2;
		} else if (char === '\n' && files.length) {
			out += '\n';
			i++;
			for (const file of files.splice(0))
				while (i < command.length) {
					const stop = command.indexOf('\n', i);
					const line = command.slice(i, stop < 0 ? undefined : stop);
					i = stop < 0 ? command.length : stop + 1;
					if ((file.tabs ? line.replace(/^\t+/, '') : line) === file.end) break;
				}
		} else {
			out += char;
			i++;
		}
	}
	return out;
}

const UNITS = { '': 1, s: 1, m: 60, h: 3600 };
/** @param {string} text */
const slept = (text) =>
	[...text.matchAll(/(?<![\w./-])sleep\s+(\d*\.?\d+)([smh]?)(?![\w.])(?!\s*&(?!&))/g)].reduce(
		(sum, [, count, unit]) => sum + Number(count) * UNITS[/** @type {keyof UNITS} */ (unit)],
		0
	);

/**
 * About how many seconds the command would sleep. A loop with no end counts as for ever, unless it looks
 * every two seconds or more often, the way one waits for a server to start.
 * @param {string} command
 */
export function waits(command) {
	let total = 0;
	const rest = bare(command)
		.slice(0, 6000) // longer ones would take seconds to check
		.replace(/\{(\d+)\.\.(\d+)\}/g, (_, from, to) => ` TIMES${to - from + 1} `)
		.replace(
			/\$\(\s*seq\s+(?:(\d+)\s+)?(\d+)\s*\)/g,
			(_, from, to) => ` TIMES${to - (from ?? 1) + 1} `
		)
		.replace(
			/(?<![\w./-])(for|while|until)\s([\s\S]*?)(?<![\w./-])do\s([\s\S]*?)(?<![\w./-])done(?![\w./-])(\s*&(?!&))?/g,
			(_, kind, head, body, left) => {
				const each = slept(head + body);
				if (!each || left) return ' ';
				const times = Number(/TIMES(\d+)/.exec(head)?.[1] ?? NaN);
				if (kind === 'for') total += each * (times || 1);
				else if (each > 2) total += Infinity;
				return ' ';
			}
		);
	return total + slept(rest);
}

const AT_START = String.raw`(?:^|[;&|({\n]|\b(?:do|then|else|sudo|xargs|time)\s)\s*`;
const BY_NAME = new RegExp(`${AT_START}(pkill|killall)\\s(?!(-\\w+\\s+)*(-P\\s*[\\d$]|-0\\b))`);
const BY_SEARCH =
	/\bkill\b[^\n;&|]*\$\(\s*(pgrep|pidof|ps)\b|\b(pgrep|pidof)\b[^\n;&]*\|\s*xargs\s[^\n;&|]*\bkill\b/;
const DETACHED = new RegExp(`${AT_START}(nohup|setsid|disown)\\b`);

/**
 * Why the command shouldn't run, or nothing if it's fine.
 * @param {string} command
 * @param {boolean} [background]
 */
export function refuse(command, background = false) {
	const text = bare(command);
	if (BY_NAME.test(text) || BY_SEARCH.test(text))
		return `This stops every program with that in its command line, which has included other agents' work and the user's own apps. Stop a background task with TaskStop. For anything else, keep its number when you start it (\`cmd & echo $!\`), or find what listens on your port with \`lsof -ti tcp:PORT -sTCP:LISTEN\`, check that it's yours, and \`kill NUMBER\`.`;
	if (DETACHED.test(text))
		return `Nothing can tell you when a job started this way is done, so you'd have to keep looking. Run the same command with run_in_background: true and without nohup, setsid or disown. Put everything that depends on it in the same command. You're told when it ends.`;
	if (!background && waits(command) >= 20)
		return `This would sit waiting, and every look costs a turn.
- For a job that isn't running yet: run it with run_in_background: true, with whatever comes after it in the same command.
- For a background task of yours: you're told when it's done. Do something else, or end your turn with one line about what you're waiting for. In a subagent, ending your turn would stop it, so run it in the foreground instead, with timeout: 600000.
- For something you didn't start: wait for it in one run_in_background command that ends when it does, or stops moving.
- For a server to start: a loop that looks every second or two is fine.`;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const { tool_input: input } = JSON.parse(readFileSync(0, 'utf8'));
	const reason = refuse(input.command ?? '', input.run_in_background);
	if (reason)
		console.log(
			JSON.stringify({
				hookSpecificOutput: {
					hookEventName: 'PreToolUse',
					permissionDecision: 'deny',
					permissionDecisionReason: reason
				}
			})
		);
}
