// Reads the log of a finished run.
import { readFileSync } from 'node:fs';
import type { Call, Run } from './types.ts';

const flat = (content: any): string =>
	typeof content === 'string'
		? content
		: (content ?? []).map((block: any) => block.text ?? '').join('\n');

export function readLog(file: string): Run {
	const run: Run = {
		calls: [],
		texts: [],
		answers: [],
		final: '',
		last: '',
		turns: 0,
		cost: 0,
		used: 0,
		error: 'Claude Code stopped without an answer.'
	};
	const byId = new Map<string, Call>();
	for (const line of readFileSync(file, 'utf8').split('\n')) {
		let event: any;
		try {
			event = JSON.parse(line);
		} catch {
			continue;
		}
		const blocks = Array.isArray(event.message?.content) ? event.message.content : [];
		if (event.type === 'assistant') {
			for (const block of blocks) {
				if (block.type === 'text' && block.text.trim())
					run.texts.push({ at: event.at, text: block.text, sub: !!event.parent_tool_use_id });
				if (block.type !== 'tool_use') continue;
				const input = block.input ?? {};
				const call: Call = {
					id: block.id,
					message: event.message.id ?? '',
					tool: block.name,
					input,
					cmd: block.name === 'Bash' ? (input.command ?? '') : '',
					sub: !!event.parent_tool_use_id,
					agent: event.parent_tool_use_id ?? '',
					background: !!input.run_in_background,
					at: event.at,
					end: Infinity,
					done: Infinity,
					result: '',
					error: false
				};
				byId.set(block.id, call);
				run.calls.push(call);
			}
		}
		if (event.type === 'user') {
			for (const block of blocks) {
				const call = block.type === 'tool_result' && byId.get(block.tool_use_id);
				if (!call) continue;
				call.end = event.at;
				call.result = flat(block.content);
				call.error = !!block.is_error;
			}
		}
		if (event.subtype === 'task_notification') {
			const call = byId.get(event.tool_use_id);
			if (call) call.done = event.at;
		}
		if (event.type === 'rate_limit_event') {
			const info = event.rate_limit_info;
			const used = info?.unifiedWindows?.seven_day?.utilization ?? info?.utilization ?? 0;
			run.used = Math.max(run.used, used);
		}
		if (event.type === 'result') {
			if (event.result) run.answers.push(event.result);
			run.turns += event.num_turns ?? 0;
			run.cost = event.total_cost_usd ?? run.cost;
			run.error = event.is_error ? String(event.result ?? event.subtype) : '';
		}
	}
	run.final = run.answers.join('\n\n');
	run.last = run.answers.at(-1) ?? '';
	return run;
}
