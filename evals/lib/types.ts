// What a case is made of, and what it gets to look at when it scores a run.
import type { ChildProcess, SpawnOptions } from 'node:child_process';

/** Something still running in a copy of the project. `helper` means a case started it, not the agent. */
export type Process = { pid: number; command: string; helper: boolean };

/** One throwaway copy of the project, with its own pretend GitHub. */
export type Workspace = {
	/** The copy, as seen from outside the sandbox. Use it to read and write files. */
	dir: string;
	/** The copy, as the agent sees it. Use it in prompts and commands. */
	inside: string;
	/** The folder the copy lives in, next to `origin.git` and `pulls.json`. */
	root: string;
	/** Two ports nobody else uses: this one and the next. */
	port: number;
	/** Extra environment for the agent. */
	env: Record<string, string>;
	git: (...args: string[]) => string;
	/** Runs a command inside the sandbox and returns what it printed. Throws if it fails. */
	exec: (command: string, args?: string[], options?: { cwd?: string }) => string;
	/** Starts a program inside the sandbox that isn't the agent's, such as somebody else's server. */
	start: (command: string, args: string[], options?: SpawnOptions) => ChildProcess;
	write: (file: string, text: string) => void;
	read: (file: string) => string;
	/** Puts a commit of this project on the pretend GitHub as a branch, and fetches it. */
	fetch: (commit: string, branch: string) => void;
	/** Puts a transcript where Claude Code can resume it, and returns its id. Linux only. */
	transcript: (text: string) => string;
	/** The same, and checks it out, with the setup's agent files instead of the commit's. */
	checkout: (commit: string, branch: string) => void;
	/** Puts a file in the agent's own copy of the home folder. Linux only. */
	home: (file: string, text: string) => void;
	processes: () => Process[];
};

/** One thing the agent did. Times are in milliseconds from the start of the session. */
export type Call = {
	id: string;
	/** Calls sent together share one. */
	message: string;
	tool: string;
	input: Record<string, any>;
	/** The shell command, or '' if it wasn't one. */
	cmd: string;
	/** Done by a subagent. `agent` is the call that started it. */
	sub: boolean;
	agent: string;
	background: boolean;
	at: number;
	end: number;
	/** When a background job finished. */
	done: number;
	result: string;
	error: boolean;
};

export type Run = {
	calls: Call[];
	texts: { at: number; text: string; sub: boolean }[];
	/** What the user was told at the end of each turn. */
	answers: string[];
	/** All the answers together, and the last one alone. */
	final: string;
	last: string;
	turns: number;
	cost: number;
	/** How much of the weekly allowance was used, from 0 to 1. */
	used: number;
	error: string;
};

export type Check = { name: string; ok: boolean; note?: string };

export type Finished = Run & {
	ws: Workspace;
	/** What the agent left running when it finished. */
	left: Process[];
	/** What `prepare` returned. */
	before: any;
	/** When the session began, by the computer's clock. */
	started: number;
};

export type Case = {
	title: string;
	/** What really happened, where, and how often. */
	seen: string;
	/** Cases with the same family are added up together in the results. */
	family: string;
	/** The commit the copy starts from. Normally the baseline. */
	at?: string;
	/** What the user says. With several, each is sent once the one before has been dealt with. */
	prompt: (ws: Workspace) => string | string[];
	prepare?: (ws: Workspace) => any;
	/** A transcript to resume, as a full path. The first prompt is what comes after it. */
	resume?: string;
	check: (run: Finished) => Check[] | Promise<Check[]>;
	tidy?: (ws: Workspace, before: any) => any;
	/** The shell it went wrong in. `mac` is zsh without `timeout`. */
	shell?: 'bash' | 'mac';
	minutes?: number;
	/**
	 * Seconds of nothing at all before a session with something still running is closed. Normally 600. A shorter
	 * one saves time, but has to be longer than the slowest job.
	 */
	quiet?: number;
	/** Not looked at while improving things, so it shows whether a fix works on more than the cases it was written for. */
	heldOut?: boolean;
};
