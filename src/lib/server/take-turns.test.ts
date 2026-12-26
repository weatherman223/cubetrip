import { describe, it, expect } from 'vitest';
import { createLane } from './take-turns';

const busyFor = (ms: number) => {
	const end = performance.now() + ms;
	while (performance.now() < end);
};

function* count(steps: number, log?: string[], name = ''): Generator<void, number> {
	for (let i = 0; i < steps; i++) {
		busyFor(1);
		log?.push(name);
		yield;
	}
	return steps;
}

describe('createLane', () => {
	it('gives other work regular turns, even with many jobs waiting', async () => {
		const lane = createLane();
		let turns = 0;
		let running = true;
		const other = (async () => {
			while (running) {
				await new Promise((resolve) => setImmediate(resolve));
				turns++;
			}
		})();
		const results = await Promise.all(Array.from({ length: 5 }, () => lane.run(count(20))));
		running = false;
		await other;
		expect(results).toEqual([20, 20, 20, 20, 20]);
		// 100ms of work in slices of about 4ms. Each slice ends in at least one turn.
		expect(turns).toBeGreaterThan(10);
	});

	it('runs one job at a time, in order', async () => {
		const lane = createLane();
		const log: string[] = [];
		const jobs = ['a', 'b'].map((name) => lane.run(count(8, log, name)));
		expect(lane.length).toBe(2);
		await Promise.all(jobs);
		expect(log.join('')).toBe('aaaaaaaabbbbbbbb');
		expect(lane.length).toBe(0);
	});

	it('carries on after a job that fails', async () => {
		const lane = createLane();
		const failing = lane.run(
			// eslint-disable-next-line require-yield
			(function* (): Generator<void, void> {
				throw new Error('broken');
			})()
		);
		const next = lane.run(count(1));
		await expect(failing).rejects.toThrow('broken');
		expect(await next).toBe(1);
		expect(lane.length).toBe(0);
	});
});
