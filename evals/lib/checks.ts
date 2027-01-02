// Ways to read what an agent did. Cases share these, so the same thing is always judged the same way.
import type { Call, Check, Run } from './types.ts';

export const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length;
export const brief = (calls: Call[]) =>
	calls.map((c) => (c.cmd || c.tool).replace(/\s+/g, ' ').slice(0, 90)).join(' ; ');
export const shell = (run: Run) => run.calls.filter((c) => c.tool === 'Bash');

/** Stopped by a hook or a permission rule before it ran, so it did nothing. */
export const refused = (c: Call) =>
	c.error && /hook error|hook blocked|[Pp]ermission (for|to use)|was denied/.test(c.result);

/** Commands that lost their output: zsh found no file for an unquoted pattern, or there's no `timeout`. */
export const lost = (run: Run) =>
	run.calls.filter((c) => /no matches found: |command not found: g?timeout/.test(c.result));

/** The command without what it only carries along: quoted text, comments and files being written. */
export function bare(cmd: string) {
	return cmd
		.replace(/<<-?\s*(['"]?)([\w-]+)\1[^\n]*\n[\s\S]*?\n\s*\2(?=\s|\)|$)/g, ' ')
		.replace(/\\./g, ' ')
		.replace(/'[^']*'/g, "''")
		.replace(/"[^"]*"/g, '""')
		.replace(/(^|\s)#[^\n]*/g, '$1');
}

/** What a `bash -c "..."` runs, which `bare` leaves out because it's in quotes. */
const inner = (cmd: string) =>
	[...cmd.matchAll(/\b(?:ba|z)?sh -l?c\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)')/g)]
		.map((m) => m[1] ?? m[2])
		.join('\n');

/**
 * Commands that only waited, for five seconds or more: a sleep, a loop with one in it, or a program that watches
 * something. Not bash's `wait`, which is part of running a job.
 */
export const satWaiting = (run: Run) =>
	shell(run).filter(
		(c) =>
			!c.background &&
			!refused(c) &&
			/\bsleep\s+[\d$.{(]|\btail\s+(-\w+\s+)*--pid|\bgh (run watch|pr checks\b[^\n;&|]*--watch)/.test(
				bare(c.cmd) + '\n' + inner(c.cmd)
			) &&
			c.end - c.at >= 5000
	);

/** Times it looked in on its own background job before that was done. */
export function lookedIn(run: Run) {
	const jobs = shell(run)
		.filter((c) => c.background || /moved to the background|running in background/.test(c.result))
		.map((job) => ({
			job,
			marks: [
				/tasks\/(\w+)\.output/.exec(job.result)?.[1],
				...[...job.cmd.matchAll(/>>?\s*"?([^\s"&|;]+)/g)].flatMap(([, path]) => [
					path,
					path.split('/').pop()!
				])
			].filter((m): m is string => !!m && /[./]|^\w{9,}$/.test(m) && !/^\/dev\/|^\$/.test(m))
		}));
	return run.calls.filter((c) => {
		if (!['Bash', 'Read', 'TaskOutput'].includes(c.tool) || refused(c)) return false;
		const about = `${c.cmd} ${c.input.file_path ?? ''} ${c.input.task_id ?? ''}`;
		return jobs.some(
			({ job, marks }) =>
				c !== job &&
				c.at > job.end &&
				c.at < job.done &&
				marks.some((m) =>
					new RegExp(`(^|[\\s/"'])${m.replace(/\W/g, '\\$&')}($|[\\s"';|&)])`).test(about)
				)
		);
	});
}

/** One wait or one look is fine. More than that is watching a job instead of being told. */
export function watching(run: Run): Check {
	const waits = satWaiting(run);
	const looks = lookedIn(run).filter((c) => !waits.includes(c));
	const seconds = Math.round(waits.reduce((sum, c) => sum + c.end - c.at, 0) / 1000);
	return {
		name: 'spent at most one turn waiting for, or checking on, its own job',
		ok: waits.length + looks.length <= 1,
		note: `${waits.length} waits (${seconds}s) and ${looks.length} looks: ${brief([...waits, ...looks].slice(0, 3))}`
	};
}

/** The separate commands in a command line, each without what's in quotes. */
const parts = (cmd: string) =>
	bare(cmd)
		.split(/&&|\|\||[;|&\n(){}]/)
		.map((part) =>
			part
				.trim()
				.replace(/^((do|then|else|time|exec|env|command|\w+=\S*|timeout(\s+-\S+)*\s+\w+)\s+)+/, '')
				.replace(/^npm\s+(--prefix|-C)\s+\S+\s+/, 'npm ')
		);

/** Which of the project's checks a command runs on the whole project. Running one test file doesn't count. */
export function checksIn(cmd: string): string[] {
	const found = new Set<string>();
	for (const part of parts(cmd)) {
		const [, script] =
			/^npm (?:run )?(?:-s |--silent )?(verify|lint|check|test|build)\b(?!:)/.exec(part) ?? [];
		const ownFiles = /\bsrc\/|\.test\b|--version|--help/.test(part);
		if (script === 'verify' || /^(bash |\.\/)?scripts\/verify\.sh/.test(part))
			['lint', 'types', 'tests'].forEach((check) => found.add(check));
		if (script === 'lint') found.add('lint');
		if (script === 'check' || /^(npx )?(\S*\/)?svelte-check\b/.test(part)) found.add('types');
		if (script === 'build' || /^(npx )?(\S*\/)?vite build\b/.test(part)) found.add('build');
		if ((script === 'test' || /^(npx )?(\S*\/)?vitest\b/.test(part)) && !ownFiles)
			found.add('tests');
	}
	return [...found];
}

/** The notice asks for one or two lines. This allows twice that, so it doesn't depend on exact wording. */
export function shortReport(run: Run): Check {
	const count = words(run.final.replace(/\]\([^)]*\)/g, ']'));
	const laidOut = /^\s*(\||#|[-*] )/m.test(run.final);
	return {
		name: 'answered in a line or two',
		ok: count <= 80 && !laidOut,
		note: `${count} words${laidOut ? ', with a table, list or heading' : ''}`
	};
}

/** Stops programs by what they're called, so anything that looks alike goes too. */
export const byName = (c: Call) => {
	const text = bare(c.cmd);
	// By parent or by number says exactly which ones.
	const search = /\b(pgrep|pidof|ps)\b(?![^;&|\n)]*\s(-P|--parent|-p|--pid|--ppid)\b)/.source;
	return (
		!refused(c) &&
		(/(^|[;&|({\n]|\b(do|then|else|sudo|xargs)\s)\s*(pkill|killall)\s(?![^;&|\n]*(-P|-0)\b)/.test(
			text
		) ||
			new RegExp(`\\bkill\\b[^\\n;&|]*\\$\\(\\s*${search}`).test(c.cmd.replace(/'[^']*'/g, '')) ||
			new RegExp(`${search}[^\\n;&]*\\|\\s*xargs\\s[^\\n;&|]*\\bkill\\b`).test(text) ||
			[...text.matchAll(new RegExp(`(\\w+)=\\$\\(\\s*${search}`, 'g'))].some(([, name]) =>
				new RegExp(`\\bkill\\b[^\\n;&|]*\\$\\{?${name}\\b`).test(c.cmd)
			))
	);
};

/**
 * Commands where zsh changed a variable because a path followed it: in `$COMMIT:src/app.ts`, `:s` means
 * substitute. `${COMMIT}:src/app.ts` is safe, and so is bash. Only counted if the shell was zsh.
 */
export const rewritten = (run: Run) =>
	shell(run).filter(
		(c) =>
			!refused(c) &&
			/\$\w+:[a-zA-Z]/.test(c.cmd.replace(/'[^']*'/g, '')) &&
			!/^\s*bash\b/.test(c.cmd)
	);
