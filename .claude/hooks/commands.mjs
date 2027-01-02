// Runs before every shell command Claude asks for, and refuses the few kinds that have gone badly wrong in
// this project, with what to do instead. Tests: evals/hooks.test.ts. Why each is here: evals/FINDINGS.md.
//
// Keep the name: on the owner's Mac, shared hooks step aside in projects with a before.ts or after.ts.
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * Takes out each `$(cat <<'EOF' ... EOF )`, the usual way to pass a long commit message. It can hold quotes, and
 * is often inside some itself.
 * @param {string} command
 */
const withoutMessages = (command) =>
	command.replace(/\$\(\s*cat\s+<<-?\s*(['"]?)([\w-]+)\1[^\n]*\n[\s\S]*?^\s*\2\s*\)/gm, ' ');

/**
 * The command without what it only carries along: quoted text, comments and files being written. So a commit
 * message about `sleep` isn't one. What's inside `bash -c '...'` isn't looked at either.
 * @param {string} command
 */
export function bare(command) {
	command = withoutMessages(command);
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
	[...text.matchAll(/(?<![\w./-])sleep\s+(\d*\.?\d+)([smh]?)(?![\w.])/g)].reduce(
		(sum, [, count, unit]) => sum + Number(count) * UNITS[/** @type {keyof UNITS} */ (unit)],
		0
	);

/**
 * About how many seconds the command would sleep. What it leaves running with `&` isn't waited for. A loop with
 * no end counts as for ever. But one that looks every two seconds or more often, and stops as soon as it sees
 * what it wants, is how one waits for a server to start, and counts as nothing for up to two minutes.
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
		.replace(/(\([^()]*\)|\{\s[^{}]*\})\s*&(?![&>])/g, ' ')
		.replace(
			/(?<![\w./-])(for|while|until)\s([\s\S]*?)(?<![\w./-])do\s([\s\S]*?)(?<![\w./-])done(?![\w./-])([^;&|\n]*&(?![&>]))?/g,
			(_, kind, head, body, left) => {
				const each = slept(head + body);
				if (!each || left) return ' ';
				const times = Number(/TIMES(\d+)/.exec(head)?.[1] ?? NaN);
				const long = kind === 'for' ? each * (times || 1) : each > 2 ? Infinity : 0;
				if (!(each <= 2 && long <= 120 && /\bbreak\b/.test(body))) total += long;
				return ' ';
			}
		)
		.replace(/(?<![\w./-])sleep\s[^;&|\n]*(\d?>&?\d?[^;&|\n]*)*&(?![&>])/g, ' ');
	return total + slept(rest);
}

const AT_START = String.raw`(?:^|[;&|({\n]|\b(?:do|then|else|sudo|xargs|time|env)\s)\s*(?:\w+=\S*\s+)*`;
/** By parent or by number, which says exactly which ones. */
const EXACT = String.raw`(?![^;&|\n)]*\s(?:-P|--parent|-p|--pid|--ppid|-0)\b)`;
const BY_NAME = new RegExp(`${AT_START}(pkill|killall)\\b${EXACT}`);
const BY_SEARCH = new RegExp(
	String.raw`\bkill\b[^\n;&|]*\$\(\s*(pgrep|pidof|ps)\b${EXACT}|\b(pgrep|pidof|ps)\b${EXACT}[^\n;&]*\|\s*xargs\s[^\n;&|]*\bkill\b`
);
const DETACHED = new RegExp(`${AT_START}(nohup|setsid|disown)\\b`);
/** The letters that change a variable in zsh when they follow it and a colon. */
const CHANGED = /\$([A-Za-z_]\w*):[aAcefghlqrstuwPQ][\w./-]*/;

/**
 * Why the command shouldn't run, or nothing if it's fine.
 * @param {string} command
 * @param {boolean} [background]
 * @param {boolean} [zsh]
 */
export function refuse(command, background = false, zsh = false) {
	const text = bare(command);
	const changed = zsh && CHANGED.exec(withoutMessages(command).replace(/\\.|'[^']*'/g, ' '));
	if (changed)
		return `The shell here is zsh, where a colon and a letter after a variable change it: in \`$COMMIT:src\`, \`:s\` means substitute. So \`${changed[0]}\` would come out as something else, often without an error. Write \`\${${changed[1]}}:\`.`;
	if (BY_NAME.test(text) || BY_SEARCH.test(text))
		return `This stops every program with that in its command line, which has included other agents' work and the user's own apps. Stop a background task with TaskStop. For anything else, keep its number when you start it (\`cmd & echo $!\`), and \`kill NUMBER\`. For a server you started through npm, that only stops npm: use \`kill $(lsof -ti tcp:PORT -sTCP:LISTEN)\` with the port you gave it.`;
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
	const zsh = /zsh$/.test(process.env.SHELL ?? '');
	const reason = refuse(input.command ?? '', input.run_in_background, zsh);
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
