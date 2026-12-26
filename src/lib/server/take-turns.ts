/** Longest stretch of work before other requests get a turn. */
const SLICE_MS = 4;

/**
 * Runs long CPU work without holding up other requests: one job at a time, a few
 * milliseconds per turn of the event loop, however many jobs are waiting. A job is
 * a generator that yields wherever it can pause.
 */
export function createLane() {
	let last: Promise<unknown> = Promise.resolve();
	let unfinished = 0;

	const work = async <T>(job: Generator<void, T>): Promise<T> => {
		for (;;) {
			const sliceEnd = performance.now() + SLICE_MS;
			do {
				const step = job.next();
				if (step.done) return step.value;
			} while (performance.now() < sliceEnd);
			await new Promise((resolve) => setTimeout(resolve));
		}
	};

	return {
		/** Jobs running or waiting. */
		get length() {
			return unfinished;
		},
		run<T>(job: Generator<void, T>): Promise<T> {
			unfinished++;
			const result = last.then(() => work(job)).finally(() => unfinished--);
			last = result.catch(() => {});
			return result;
		}
	};
}
