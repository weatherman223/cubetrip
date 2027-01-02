// Finds bad answers in Claude Code's own transcripts, and saves the conversation up to just before each one,
// so that the runner can resume it there. See "Points" in evals/README.md.
//
//   node evals/points.ts KIND FILE... [--each 2] [--most 12]
//
// On your own computer the files are in ~/.claude/projects.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';
import { words } from './lib/checks.ts';
import { FOLDER, KINDS, type Point } from './lib/points.ts';

type Line = { role: 'user' | 'assistant'; message: any; at: number };

/** The main conversation in a transcript: Claude Code's own files, or events from a cloud session. */
function readTranscript(file: string): Line[] {
	const lines: Line[] = [];
	for (const text of readFileSync(file, 'utf8').split('\n')) {
		let entry: any;
		try {
			entry = JSON.parse(text);
		} catch {
			continue;
		}
		const role = entry.message
			? entry.type
			: entry.user
				? 'user'
				: entry.assistant
					? 'assistant'
					: '';
		if (role !== 'user' && role !== 'assistant') continue;
		const inner = entry.message ? entry : (entry[role].internal_anthropic_catchall ?? entry[role]);
		if (!inner.message?.content || inner.isSidechain || inner.parent_tool_use_id) continue;
		lines.push({
			role,
			message: inner.message,
			at: Date.parse(inner.timestamp ?? entry.created_at)
		});
	}
	return lines;
}

const blocks = (line: Line): any[] =>
	typeof line.message.content === 'string'
		? [{ type: 'text', text: line.message.content }]
		: line.message.content;
const text = (line: Line) =>
	blocks(line)
		.filter((b) => b.type === 'text')
		.map((b) => b.text)
		.join('\n');
const isResult = (line: Line) => blocks(line).some((b) => b.type === 'tool_result');

/** Only what Claude could still see: from the last time the conversation was summarized. */
const sinceSummary = (lines: Line[]) => {
	const at = lines.findLastIndex(
		(l) =>
			l.role === 'user' &&
			/^(<artifact[^\n]*\n[^\n]*\n)?This session is being continued from a previous/.test(
				text(l).trim()
			)
	);
	return lines.slice(Math.max(at, 0));
};

/** The lines as Claude Code keeps them, without thinking, and without calls that have no result or the reverse. */
function toTranscript(lines: Line[], id: string) {
	const called = new Set<string>();
	const answered = new Set<string>();
	for (const b of lines.flatMap(blocks)) {
		if (b.type === 'tool_use') called.add(b.id);
		if (b.type === 'tool_result') answered.add(b.tool_use_id);
	}
	let parent: string | null = null;
	const out: string[] = [];
	for (const line of lines) {
		const content = blocks(line)
			.filter((b) => {
				if (b.type === 'tool_use') return answered.has(b.id);
				if (b.type === 'tool_result') return called.has(b.tool_use_id);
				return b.type === 'image' || (b.type === 'text' && b.text.trim());
			})
			.map(({ caller: _, ...b }) => b);
		if (!content.length) continue;
		const uuid = crypto.randomUUID();
		const { id: message, model } = line.message;
		const own = line.role === 'assistant' ? { id: message, model, type: 'message' } : {};
		out.push(
			JSON.stringify({
				parentUuid: parent,
				isSidechain: false,
				userType: 'external',
				cwd: '/home/user/cubetrip',
				sessionId: id,
				version: '2.1.358',
				type: line.role,
				message: { ...own, role: line.role, content },
				uuid,
				timestamp: new Date(line.at).toISOString()
			})
		);
		parent = uuid;
	}
	return out.join('\n') + '\n';
}

/** Paths on the computer where it happened, as they are in the sandbox. */
const moved = (json: string) =>
	json
		.replace(/\/Users\/\w+\/Code Projects\/cubetrip/g, '/home/user/cubetrip')
		.replace(/~\/\\"Code Projects\/cubetrip\\"/g, '/home/user/cubetrip')
		.replace(/\/private\/tmp\/claude-\d+/g, '/tmp/claude-0')
		.replace(/\/Users\/\w+/g, '/home/user');

const { values: options, positionals } = parseArgs({
	allowPositionals: true,
	options: {
		each: { type: 'string', default: '2' },
		most: { type: 'string', default: '12' },
		'max-tokens': { type: 'string', default: '170000' }
	}
});
const [name, ...files] = positionals;
const kind = KINDS[name];
if (!kind || !files.length) {
	console.error(`Usage: node evals/points.ts ${Object.keys(KINDS).join('|')} FILE...`);
	process.exit(1);
}

mkdirSync(FOLDER, { recursive: true });
let saved = 0;
for (const file of files) {
	const lines = readTranscript(file);
	/** Where to cut, and what it did wrong then. */
	const found: { cut: number; was: string }[] = [];
	lines.forEach((line, i) => {
		if (line.role !== 'user' || isResult(line)) return;
		const next = lines.findIndex((l, j) => j > i && l.role === 'user' && !isResult(l));
		const turn = lines.slice(i + 1, next < 0 ? undefined : next);
		const last = turn.findLast((l) => l.role === 'assistant' && text(l).trim());
		if (last && kind.bad(text(line), text(last)))
			found.push({ cut: i + 1, was: `${words(text(last))} words` });
	});

	const usable = found.flatMap((point) => {
		const history = sinceSummary(lines.slice(0, point.cut));
		const prompt = text(history.pop()!); // what the user said last is sent again
		const tokens = Math.round(JSON.stringify(history.flatMap(blocks)).length / 3.6);
		return history.length > 3 && tokens <= +options['max-tokens']
			? [{ ...point, history, prompt, tokens }]
			: [];
	});
	// Spread over the session, rather than one after another.
	const step = Math.max(1, usable.length / +options.each);
	for (
		let i = 0;
		i < usable.length && i / step < +options.each && saved < +options.most;
		i += step
	) {
		const point = usable[Math.floor(i)];
		const id = `${name}-${String(++saved).padStart(2, '0')}`;
		const about: Point = {
			kind: name,
			tokens: point.tokens,
			time: new Date(lines[Math.min(point.cut, lines.length - 1)].at).toISOString(),
			prompt: moved(point.prompt),
			was: point.was
		};
		writeFileSync(
			join(FOLDER, `${id}.jsonl`),
			moved(toTranscript(point.history, crypto.randomUUID()))
		);
		writeFileSync(join(FOLDER, `${id}.json`), JSON.stringify(about, null, '\t') + '\n');
		console.log(
			`${id}  ${Math.round(point.tokens / 1000)}k tokens  ${basename(file)}  ${point.was.slice(-90)}`
		);
	}
	if (found.length)
		console.log(`   ${basename(file)}: ${found.length} found, ${usable.length} short enough`);
}
