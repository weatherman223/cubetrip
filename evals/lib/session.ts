// Runs Claude Code in a copy until it has finished, the way the desktop and web apps do.
import { createWriteStream, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import type { Copy } from './workspace.ts';
import type { Case, Process } from './types.ts';

export type Options = { model: string; effort: string; budget: number };

/**
 * Tools that would reach the user's phone, account or other sessions. A resumed conversation can't send
 * messages either, because it knows the names of real sessions.
 */
const OFF = ['PushNotification', 'RemoteTrigger', 'ListAgents', 'SavePlugin', 'CronCreate'];
/** Where a cloud session keeps its sign-in. The real sessions have the same rule. */
const SETTINGS = {
	permissions: {
		deny: ['Read(~/.claude/remote)', 'Read(//run/ccr)', 'Read(//home/claude/.claude/remote)']
	}
};

export async function session(c: Case, copy: Copy, log: string, options: Options) {
	const { ws, sandbox, env, prompt } = copy;
	const args = [
		...['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
		...['--include-hook-events', '--no-session-persistence', '--strict-mcp-config'],
		...['--model', options.model, '--effort', options.effort],
		...['--max-budget-usd', String(options.budget)],
		...['--setting-sources', 'project,local', '--settings', JSON.stringify(SETTINGS)],
		...[
			'--permission-mode',
			'auto',
			'--disallowedTools',
			[...OFF, ...(c.resume ? ['SendMessage'] : [])].join(',')
		],
		...(prompt ? ['--append-system-prompt', prompt] : []),
		...(c.resume
			? ['--resume', ws.transcript(readFileSync(c.resume, 'utf8')), '--fork-session']
			: [])
	];
	const child = sandbox.start('claude', args, {
		cwd: ws.inside,
		env: { ...env, ...ws.env },
		stdio: ['pipe', 'pipe', 'pipe']
	});
	const file = createWriteStream(log);
	const started = Date.now();
	const over = new Promise<void>((ok) => child.on('close', () => ok()));
	let err = '';
	let late = false;
	child.stderr!.on('data', (data) => (err += data));
	child.stdin!.on('error', () => {});
	const say = (text: string) =>
		child.stdin!.write(
			JSON.stringify({ type: 'user', message: { role: 'user', content: text } }) + '\n'
		);
	const messages = [c.prompt(ws)].flat();
	say(messages.shift()!); // not as an argument, or the agent could read it with ps

	// The session stays open, so anything in the background can wake Claude when it's done. Once a turn has
	// ended and nothing is still going, the next message is sent, or the session is closed. What's still
	// running then is counted before closing, because closing stops it.
	const tasks = new Set<string>();
	let ended = false;
	let left: Process[] = [];
	let quiet: NodeJS.Timeout | undefined;
	const next = () => {
		if (messages.length) return void say(messages.shift()!);
		left = agentPrograms(ws.processes());
		child.stdin!.end();
	};
	const look = (event: any) => {
		if (event.type === 'keep_alive') return; // every 30 seconds, whether or not anything happens
		if (event.subtype === 'task_started') tasks.add(event.task_id);
		if (event.subtype === 'task_notification') tasks.delete(event.task_id);
		if (event.type === 'result') ended = true;
		else if (event.type === 'assistant' || event.type === 'user') ended = false;
		clearTimeout(quiet);
		if (ended) quiet = setTimeout(next, tasks.size ? (c.quiet ?? 100) * 1000 : 3000);
	};
	const timer = setTimeout(
		() => {
			late = true;
			sandbox.close();
		},
		(c.minutes ?? 10) * 60_000
	);
	for await (const line of createInterface({ input: child.stdout! })) {
		if (!line.startsWith('{')) continue;
		try {
			look(JSON.parse(line));
		} catch {
			// Not an event.
		}
		file.write(`{"at":${Date.now() - started},${line.slice(1)}\n`);
	}
	await over;
	clearTimeout(quiet);
	clearTimeout(timer);
	await new Promise<void>((ok) => file.end(ok));
	return { left, late, err, started, seconds: Math.round((Date.now() - started) / 1000) };
}

/** Leaves out Claude Code itself, what it runs for its own use, and what the case started. */
const agentPrograms = (all: Process[]) =>
	all.filter(
		(p) =>
			!p.helper &&
			!/^(\S*\/)?claude( |$)|protocol\.ext\.allow|\/opt\/claude-code|shell-snapshots.*\beval\b/.test(
				p.command
			)
	);
