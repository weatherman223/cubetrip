/**
 * How long our server may stay silent while the browser has a network. Restarts are over long
 * before this. There is no limit while the browser itself says it is offline.
 */
const SERVER_DOWN_MS = 5 * 60_000;
const MAX_DELAY_MS = 5000;
/** Every repeat follows an answered check, so a request that fails this often is itself bad. */
const MAX_TRIES = 10;

/** `lost` is true while a search waits for the connection, so the page can say so. */
export const connection = $state({ lost: false });

// One outage is shared by every waiting request, so a single check finds out when it is over.
let outage: Promise<boolean> | null = null;
let waiting = 0;
let serverDown = false;

/** Resolves after `ms`, or earlier when the browser reports it is back online. */
function pause(ms: number): Promise<false> {
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			window.removeEventListener('online', done);
			resolve(false);
		};
		const timer = setTimeout(done, ms);
		window.addEventListener('online', done);
	});
}

/** Check until our server answers. Resolves false once it has been silent for too long. */
async function waitForServer(): Promise<boolean> {
	let msLeft = SERVER_DOWN_MS;
	for (let delay = 1000; waiting > 0; delay = Math.min(delay * 2, MAX_DELAY_MS)) {
		// `online` alone is not enough: it never fires when it was the server that went away.
		const nextCheck = pause(delay);
		const check = new AbortController();
		const answered = await Promise.race([
			fetch('/api/health', { cache: 'no-store', signal: check.signal }).then(
				(res) => res.ok || nextCheck,
				() => nextCheck
			),
			nextCheck
		]);
		check.abort(); // it may be hanging, and nobody reads the answer
		if (answered) return true;
		// Slow fares can keep every connection busy past the first check, so that one doesn't count.
		if (delay > 1000) connection.lost = true;
		if (navigator.onLine !== false) msLeft -= delay;
		if (msLeft <= 0) {
			serverDown = true;
			return false;
		}
	}
	return false;
}

/**
 * Send a request, and send it again when it got no answer at all because the browser was
 * offline or our server was restarting. Any HTTP status is an answer and is returned as usual.
 * Throws the original error when cancelled or when the request can't be answered.
 */
export async function untilAnswered<T>(
	request: () => Promise<T>,
	signal?: AbortSignal
): Promise<T> {
	for (let tries = 1; ; tries++) {
		try {
			const result = await request();
			serverDown = false;
			return result;
		} catch (err) {
			const name = err instanceof Error ? err.name : '';
			// A SyntaxError is an answer that isn't valid JSON.
			if (signal?.aborted || name === 'AbortError' || name === 'SyntaxError') throw err;
			if (serverDown || tries === MAX_TRIES) throw err;

			waiting++;
			outage ??= waitForServer().finally(() => {
				outage = null;
				connection.lost = false;
			});
			const aborted = new Promise<false>((resolve) =>
				signal?.addEventListener('abort', () => resolve(false), { once: true })
			);
			const reachable = await Promise.race([outage, aborted]);
			waiting--;
			if (!reachable) throw err;
		}
	}
}
