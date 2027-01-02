// Makes the throwaway copy of the project that a run works in.
import { execFileSync } from 'node:child_process';
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { MAC, openSandbox, WORK, type Sandbox } from './sandbox.ts';
import type { Case, Workspace } from './types.ts';

export const EVALS = resolve(import.meta.dirname, '..');
export const PROJECT = resolve(EVALS, '..');
const HOME = process.env.HOME!;
const REPO = 'weatherman223/cubetrip';
/** Without the folder Claude Code puts first to guard `rm`. Each run gets its own. */
const PATH = process.env
	.PATH!.split(':')
	.filter((folder) => !folder.includes('/rm-guard/'))
	.join(':');

/**
 * `now`: the agent files in this folder. `before`: the ones on `main` before these evals. `then`: the ones in
 * the case's own commit. `none`: no CLAUDE.md or hooks at all.
 */
export const BUILT_IN = ['now', 'before', 'then', 'none'];

/** `main` on 1 January 2027, before anything was changed because of these evals. */
export const BASELINE = '9fc2eeb';

/**
 * Everything that shapes how an agent behaves here. A run gets these from the chosen setup, and the rest
 * of the project from the case's commit.
 */
const AGENT_FILES = ['CLAUDE.md', 'AGENTS.md', '.mcp.json', '.claude', 'scripts'];
/** The parts of package.json that do the same. */
const AGENT_KEYS = ['scripts', 'simple-git-hooks', 'lint-staged'];

/** Git outside the sandbox, without the settings that can reach the real GitHub. */
export function git(cwd: string, ...args: string[]) {
	return execFileSync('git', args, {
		cwd,
		encoding: 'utf8',
		maxBuffer: 1e8,
		stdio: ['ignore', 'pipe', 'pipe'],
		env: {
			PATH: process.env.PATH,
			HOME,
			GIT_CONFIG_GLOBAL: '/dev/null',
			GIT_CONFIG_NOSYSTEM: '1',
			GIT_AUTHOR_NAME: 'weatherman223',
			GIT_AUTHOR_EMAIL: 'eval@example.com',
			GIT_COMMITTER_NAME: 'weatherman223',
			GIT_COMMITTER_EMAIL: 'eval@example.com',
			GIT_SSH_COMMAND: 'false',
			SKIP_SIMPLE_GIT_HOOKS: '1'
		}
	}).trim();
}

/** Anything meant for the real GitHub goes to the copy's own origin, or nowhere. */
function gitconfig(origin: string) {
	const addresses = ['git@github.com:', 'https://github.com/', 'ssh://git@github.com/'];
	const redirects = addresses.flatMap((a) => [
		`[url "${origin}"]\n\tinsteadOf = ${a}${REPO}.git\n\tinsteadOf = ${a}${REPO}`,
		`[url "/nowhere/"]\n\tinsteadOf = ${a}`
	]);
	return `[user]\n\tname = weatherman223\n\temail = eval@example.com\n[init]\n\tdefaultBranch = main\n[advice]\n\tdetachedHead = false\n${redirects.join('\n')}\n`;
}

type Source = { files: string[]; read: (file: string) => Buffer };
/** The agent files as they are in this folder now, changes that aren't committed included. */
const fromFolder = (): Source => ({
	files: git(PROJECT, 'ls-files', '-co', '--exclude-standard', '--', ...AGENT_FILES)
		.split('\n')
		.filter((file) => file && existsSync(join(PROJECT, file))),
	read: (file) => readFileSync(join(PROJECT, file))
});
/** The agent files as they were in a commit. */
const fromCommit = (commit: string): Source => ({
	files: git(PROJECT, 'ls-tree', '-r', '--name-only', commit, '--', ...AGENT_FILES)
		.split('\n')
		.filter(Boolean),
	read: (file) =>
		execFileSync('git', ['show', `${commit}:${file}`], { cwd: PROJECT, maxBuffer: 1e8 })
});

function useAgentFiles(dir: string, source: Source) {
	for (const file of AGENT_FILES) rmSync(join(dir, file), { recursive: true, force: true });
	for (const file of source.files) {
		mkdirSync(dirname(join(dir, file)), { recursive: true });
		writeFileSync(join(dir, file), source.read(file), {
			mode: /\.sh$|\/bin\//.test(file) ? 0o755 : 0o644
		});
	}
	const own = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
	const wanted = JSON.parse(source.read('package.json').toString());
	for (const key of AGENT_KEYS) own[key] = wanted[key];
	delete own.scripts.eval; // it isn't in the copy
	writeFileSync(join(dir, 'package.json'), JSON.stringify(own, null, '\t') + '\n');
}

/** Every program on this computer apart from `timeout`, which Macs don't have. */
function macPrograms(folder: string) {
	mkdirSync(folder);
	for (const from of PATH.split(':').filter(existsSync))
		for (const name of readdirSync(from))
			if (!/^g?timeout$/.test(name) && !existsSync(join(folder, name)))
				try {
					symlinkSync(join(from, name), join(folder, name));
				} catch {
					// Two folders on the path have it, and the first one counts.
				}
}

export type Copy = { ws: Workspace; sandbox: Sandbox; env: Record<string, string>; prompt: string };

/** `setup` is one of BUILT_IN, or a folder in evals/setups that's laid over `now`. */
export async function makeCopy(id: string, c: Case, setup: string, port: number): Promise<Copy> {
	const root = join(WORK, id);
	const seen = MAC ? root : '/srv/run'; // where the agent sees `root`
	const inside = MAC ? join(root, 'home/cubetrip') : '/home/user/cubetrip';
	const dir = join(root, 'home/cubetrip');
	const origin = join(root, 'origin.git');
	const commit = c.at ?? BASELINE;
	for (const folder of ['home', 'tmp', 'bin']) mkdirSync(join(root, folder), { recursive: true });
	writeFileSync(join(root, 'gitconfig'), gitconfig(join(seen, 'origin.git')));
	cpSync(join(EVALS, 'sandbox/bin/gh'), join(root, 'bin/gh'));

	git(root, 'init', '-q', '--bare', '-b', 'main', origin);
	git(origin, 'config', 'receive.shallowUpdate', 'true'); // cloud sessions have shallow clones
	git(PROJECT, 'push', '-q', origin, `${commit}^{commit}:refs/heads/main`);
	git(root, 'clone', '-q', origin, dir);
	git(dir, 'remote', 'set-url', 'origin', `https://github.com/${REPO}.git`);

	const extra = join(EVALS, 'setups', setup);
	const promptFile = join(extra, 'system-prompt.md');
	/** Puts the setup's agent files in what's checked out now, as if they had always been there. */
	const applySetup = (branch: string) => {
		const old = withPackage(fromCommit(BASELINE), BASELINE);
		const scripts = old.files.filter((file) => file.startsWith('scripts/'));
		if (setup === 'none') useAgentFiles(dir, { ...old, files: scripts });
		else if (setup === 'before') useAgentFiles(dir, old);
		else if (setup !== 'then') useAgentFiles(dir, withPackage(fromFolder()));
		if (!BUILT_IN.includes(setup))
			cpSync(extra, dir, { recursive: true, filter: (from) => from !== promptFile });
		if (existsSync(join(dir, 'evals'))) rmSync(join(dir, 'evals'), { recursive: true });
		if (!git(dir, 'status', '--porcelain')) return;
		git(dir, 'add', '-A');
		git(dir, 'commit', '-qm', 'chore: update the notes for agents');
		git(dir, 'push', '-q', origin, `HEAD:refs/heads/${branch}`);
		git(dir, 'update-ref', `refs/remotes/origin/${branch}`, 'HEAD');
	};
	applySetup('main');

	// What `npm install` leaves behind.
	const modules = realpathSync(join(PROJECT, 'node_modules'));
	execFileSync('cp', [
		...(MAC ? ['-Rc'] : ['-R', '--reflink=auto']),
		modules,
		join(dir, 'node_modules')
	]);

	const shell = c.shell ?? (MAC ? 'mac' : 'bash');
	if (shell === 'mac' && !MAC) macPrograms(join(root, 'programs'));
	const programs = shell === 'mac' && !MAC ? join(seen, 'programs') : PATH;
	const env: Record<string, string> = {
		HOME,
		USER: process.env.USER ?? 'root',
		LOGNAME: process.env.LOGNAME ?? 'root',
		SHELL: shell === 'mac' ? (MAC ? '/bin/zsh' : '/usr/bin/zsh') : '/bin/bash',
		PATH: `${join(seen, 'bin')}:${programs}`,
		TMPDIR: MAC ? join(root, 'tmp') + '/' : '/tmp',
		LANG: 'en_US.UTF-8',
		TERM: 'xterm-256color',
		GIT_CONFIG_GLOBAL: join(seen, 'gitconfig'),
		GIT_CONFIG_NOSYSTEM: '1',
		GIT_TERMINAL_PROMPT: '0',
		GIT_SSH_COMMAND: 'false',
		CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1'
	};
	const sandbox = await openSandbox(id, root, HOME, dir);
	const exec: Workspace['exec'] = (command, args = [], options) =>
		sandbox.exec(command, args, { cwd: options?.cwd ?? inside, env });
	exec('node_modules/.bin/svelte-kit', ['sync']);
	exec('node_modules/.bin/simple-git-hooks');
	const ws: Workspace = {
		dir,
		inside,
		root,
		port,
		env: {},
		exec,
		// The agent could have changed this copy's Git settings, and some of those run programs.
		git: (...args) =>
			exec('git', ['-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', ...args]),
		start: (command, args, options = {}) =>
			sandbox.start(command, args, {
				cwd: inside,
				...options,
				env: { ...env, ...(options.env as Record<string, string>) },
				helper: true
			}),
		write: (file, text) => {
			mkdirSync(dirname(join(dir, file)), { recursive: true });
			writeFileSync(join(dir, file), text);
		},
		read: (file) => readFileSync(join(dir, file), 'utf8'),
		fetch: (commit, branch) => {
			git(PROJECT, 'push', '-q', origin, `${commit}^{commit}:refs/heads/${branch}`);
			ws.git('fetch', '-q', 'origin');
		},
		transcript: (text) => {
			if (MAC)
				throw new Error("This case resumes a conversation, which doesn't work on a Mac yet.");
			const { sessionId } = JSON.parse(text.slice(0, text.indexOf('\n')));
			writeFileSync(join(root, 'tmp/transcript'), text);
			const folder = `"$HOME/.claude/projects/${inside.replace(/[^A-Za-z0-9]/g, '-')}"`;
			exec('bash', ['-c', `mkdir -p ${folder} && mv /tmp/transcript ${folder}/${sessionId}.jsonl`]);
			return sessionId;
		},
		checkout: (commit, branch) => {
			ws.fetch(commit, branch);
			ws.git('checkout', '-q', '-b', branch, `origin/${branch}`);
			applySetup(branch);
		},
		home: (file, text) => {
			if (MAC)
				throw new Error("This case changes the home folder, which a Mac can't give each run.");
			exec('bash', ['-c', 'printf %s "$1" > "$HOME/$0"', file, text]);
		},
		processes: sandbox.processes
	};
	const prompt = existsSync(promptFile) ? readFileSync(promptFile, 'utf8') : '';
	return { ws, sandbox, env, prompt };
}

const withPackage = (source: Source, commit?: string): Source => ({
	files: source.files,
	read: (file) =>
		file !== 'package.json'
			? source.read(file)
			: commit
				? Buffer.from(git(PROJECT, 'show', `${commit}:package.json`))
				: readFileSync(join(PROJECT, 'package.json'))
});
