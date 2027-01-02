// Gives each run its own world, so an agent can't touch the real project, GitHub, other programs or other runs.
//
// Linux: private process and mount namespaces (needs root, as in Claude Code cloud sessions). The agent
// sees only its own programs, so even `pkill -f node` can't reach anything else.
// macOS: `sandbox-exec` with sandbox/limits.sb. Programs are told apart by a mark in their environment.
import { execFile, execFileSync, spawn, spawnSync } from 'node:child_process';
import type { ChildProcess, SpawnOptions } from 'node:child_process';
import { chmodSync, copyFileSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import type { Process } from './types.ts';

const HERE = join(import.meta.dirname, '../sandbox');
export const MAC = process.platform === 'darwin';
/** Where copies are made. On a Mac, `.noindex` keeps Spotlight away from them. */
export const WORK = MAC ? '/private/tmp/copies.noindex' : '/var/tmp/copies';

export type Sandbox = {
	start: (
		command: string,
		args: string[],
		options: SpawnOptions & { env: Record<string, string>; helper?: boolean }
	) => ChildProcess;
	exec: (
		command: string,
		args: string[],
		options: { cwd: string; env: Record<string, string> }
	) => string;
	processes: () => Process[];
	close: () => void;
};

const MARK = 'EVAL_HELPER';
const kill = (pid: number) => {
	try {
		process.kill(pid, 'SIGKILL');
	} catch {
		// It has already ended.
	}
};

async function linux(root: string, home: string): Promise<Sandbox> {
	if (process.getuid!() !== 0)
		throw new Error('On Linux the evals need root, to give each run its own namespaces.');
	const args = ['--mount', '--pid', '--fork', '--kill-child', '--mount-proc', 'bash'];
	// With none of this computer's environment or folders, because the agent can read both of the first process's.
	const holder = spawn('unshare', [...args, join(HERE, 'hold.sh'), root, home], {
		cwd: '/',
		env: { PATH: process.env.PATH },
		stdio: ['pipe', 'pipe', 'pipe']
	});
	let problem = '';
	holder.stderr!.on('data', (data) => (problem += data));
	await new Promise<void>((ok, fail) => {
		holder.stdout!.once('data', () => ok());
		holder.once('exit', () => fail(new Error(`The sandbox didn't start: ${problem}`)));
	});
	const first = readFileSync(`/proc/${holder.pid}/task/${holder.pid}/children`, 'utf8').trim();
	const world = readlinkSync(`/proc/${first}/ns/pid`);
	const enter = (cwd: string, env: Record<string, string>, command: string, rest: string[]) => [
		...['-t', first, '-m', '-p', `--wdns=${cwd}`, 'env', '-i'],
		...Object.entries(env).map(([name, value]) => `${name}=${value}`),
		command,
		...rest
	];
	return {
		start: (command, rest, { env, helper, cwd, ...options }) =>
			spawn(
				'nsenter',
				enter(String(cwd), helper ? { ...env, [MARK]: '1' } : env, command, rest),
				options
			),
		exec: (command, rest, { cwd, env }) =>
			execFileSync('nsenter', enter(cwd, env, command, rest), {
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'pipe'],
				maxBuffer: 1e8
			}).trim(),
		processes: () =>
			readdirSync('/proc')
				.filter((pid) => /^\d+$/.test(pid) && pid !== first)
				.flatMap((pid) => {
					try {
						if (readlinkSync(`/proc/${pid}/ns/pid`) !== world) return [];
						const command = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
							.replaceAll('\0', ' ')
							.trim();
						const helper = readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`${MARK}=1`);
						return command ? [{ pid: +pid, command, helper }] : []; // the rest have ended
					} catch {
						return [];
					}
				}),
		close: () => {
			holder.stdin!.end();
			kill(holder.pid!);
		}
	};
}

/**
 * The same request for `ps`, rebuilt from only the options known to be safe, or nothing if it asks for
 * anything else. What matters is `-E`, which shows every program's environment, and the keys in it. On a
 * Mac `-e` does too when a process number comes first, so neither is ever passed on.
 */
export function psArgs(args: string[]): string[] | undefined {
	const list = /^[\w%=,. ]+$/;
	const values: Record<string, RegExp> = { o: list, O: list, p: /^[\d, ]+$/, t: /^[\w,/]+$/ };
	Object.assign(values, { u: list, U: list, g: /^[\d,]+$/, G: list });
	const out: string[] = [];
	for (let i = 0; i < args.length; i++) {
		// As in `ps aux` and `ps 123`.
		if ((i === 0 && /^[acjlmruvwx]+$/.test(args[0])) || /^\d+$/.test(args[i])) {
			out.push(args[i]);
			continue;
		}
		const match = /^-([AacdefjlMmrSTvwx]*)(?:([oOptuUgG])(.*))?$/s.exec(args[i]);
		if (!match || args[i] === '-') return;
		const [, flags, option, attached] = match;
		if (flags) out.push(`-${flags.replaceAll('e', 'A')}`); // the same list of programs
		if (!option) continue;
		const value = attached || args[++i];
		if (!value || !values[option].test(value)) return;
		out.push(`-${option}`, value);
	}
	return out;
}

/** Taken from the evals of another project of the owner's. Not yet tried from this one. */
function mac(root: string, home: string, id: string, dir: string): Sandbox {
	const tasks = `/private/tmp/claude-${process.getuid!()}/${dir.replace(/[^A-Za-z0-9]/g, '-')}`;
	const defined = { HOME: home, ROOT: root, TASKS: tasks, WORK, UID: String(process.getuid!()) };
	const limits = [
		...['-f', join(HERE, 'limits.sb')],
		...Object.entries(defined).flatMap(([name, value]) => ['-D', `${name}=${value}`])
	];
	// `ps` can't run inside a sandbox, so a stand-in asks this process to run it.
	copyFileSync(join(HERE, 'bin/ps.mac'), join(root, 'bin/ps'));
	chmodSync(join(root, 'bin/ps'), 0o755);
	const asked = createServer({ allowHalfOpen: true }, (socket) => {
		let question = '';
		const answer = (code: number, out: string, err: string) =>
			socket.end(JSON.stringify({ code, out, err }));
		socket.on('error', () => {});
		socket.on('data', (data) => (question += data));
		socket.on('end', () => {
			let args: string[] | undefined;
			try {
				args = psArgs(JSON.parse(question).map(String));
			} catch {
				// Answered below.
			}
			if (!args) return answer(1, '', "ps: those options can't be used here\n");
			const options = { env: { PATH: '/usr/bin:/bin' }, maxBuffer: 1e8, timeout: 10_000 };
			execFile('/bin/ps', args, options, (error, out, err) =>
				answer(error ? Number(error.code) || 1 : 0, out, err)
			);
		});
	}).listen(join(root, 'ps.sock'));
	const processes = () =>
		spawnSync('/bin/ps', ['-axEww', '-o', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1e8 })
			.stdout.split('\n')
			.filter((line) => line.includes(`EVAL_ID=${id}`))
			.map((line) => ({
				pid: +line.trim().split(' ')[0],
				command: line
					.trim()
					.replace(/^\d+ /, '')
					.split(/ [A-Z_a-z]+=/)[0],
				helper: line.includes(`${MARK}=1`)
			}));
	return {
		start: (command, rest, { env, helper, ...options }) =>
			spawn('sandbox-exec', [...limits, command, ...rest], {
				...options,
				env: { ...env, EVAL_ID: id, ...(helper ? { [MARK]: '1' } : {}) }
			}),
		exec: (command, rest, { cwd, env }) =>
			execFileSync('sandbox-exec', [...limits, command, ...rest], {
				cwd,
				env,
				encoding: 'utf8',
				stdio: ['ignore', 'pipe', 'pipe'],
				maxBuffer: 1e8
			}).trim(),
		processes,
		close: () => {
			asked.close();
			for (let i = 0, left = processes(); left.length && i < 20; left = processes(), i++)
				left.forEach((p) => kill(p.pid));
		}
	};
}

export const openSandbox = async (id: string, root: string, home: string, dir: string) =>
	MAC ? mac(root, home, id, dir) : linux(root, home);
