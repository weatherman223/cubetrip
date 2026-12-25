/** Someone is watching a spinner: give up soon. */
const SHORT_LIMIT_MS = 10_000;
/**
 * A search running on its own: waiting costs one tiny failed request every few seconds,
 * while giving up fails every route that is left and re-checking those takes hours.
 */
const PATIENT_LIMIT_MS = 30 * 60_000;
const MAX_DELAY_MS = 5000;
/** Failures further apart than this are separate outages, e.g. before and after the laptop slept. */
const SAME_OUTAGE_MS = 5 * 60_000;
/** The server answered this many checks while a request kept failing: it isn't the connection. */
const MAX_ANSWERED_CHECKS = 3;

/** `lost` is true while a request is waiting for the connection, so the page can say so. */
export const connection = $state({ lost: false });

// Shared by all requests, so they give up together instead of each waiting out its own limit.
let lostSince: number | null = null;
let lastFailureAt = 0;
let waiting = 0;
let check: Promise<boolean> | null = null;

function connectionWorks() {
	lostSince = null;
	connection.lost = false;
}

/**
 * Whether our server answers anything at all. Other requests can't tell us: when every search
 * worker is stuck on a request that always fails, nobody else is being answered, exactly as in
 * a real drop. Shared, so many waiting requests send a single check.
 */
function serverAnswers(): Promise<boolean> {
	check ??= fetch('/api/health', { cache: 'no-store' })
		.then(
			() => {
				connectionWorks();
				return true;
			},
			() => false
		)
		.finally(() => (check = null));
	return check;
}

/** Resolves true after `ms` or when the browser reports it is back online, false on abort. */
function waitForConnection(ms: number, signal?: AbortSignal): Promise<boolean> {
	return new Promise<boolean>((resolve) => {
		const finish = (ok: boolean) => {
			clearTimeout(timer);
			signal?.removeEventListener('abort', onAbort);
			if (typeof window !== 'undefined') window.removeEventListener('online', onOnline);
			resolve(ok);
		};
		const onAbort = () => finish(false);
		const onOnline = () => finish(true);
		const timer = setTimeout(onOnline, ms);
		signal?.addEventListener('abort', onAbort, { once: true });
		if (typeof window !== 'undefined') window.addEventListener('online', onOnline);
	});
}

/**
 * Send a request, and send it again while it gets no answer at all because the browser is
 * offline or our server is restarting. Any HTTP status is an answer and is returned as usual.
 * Throws the original error when aborted or when the connection stays away for too long.
 *
 * The timer is needed besides the `online` event because that event never fires when it was
 * the server that went away. Everyone resumes at once: only the requests that were already
 * running can be waiting, and the server's own queues still space out what reaches Google and WCA.
 */
export async function untilAnswered<T>(
	request: () => Promise<T>,
	{ signal, patient = false }: { signal?: AbortSignal; patient?: boolean } = {}
): Promise<T> {
	let failures = 0;
	let answeredChecks = 0;
	try {
		for (;;) {
			const sentAt = Date.now();
			try {
				const result = await request();
				// A late answer to something sent before the drop doesn't mean it is over.
				if (sentAt >= lastFailureAt) connectionWorks();
				return result;
			} catch (err) {
				const name = err instanceof Error ? err.name : '';
				// A SyntaxError is an answer that isn't valid JSON.
				if (signal?.aborted || name === 'AbortError' || name === 'SyntaxError') throw err;

				const now = Date.now();
				if (lostSince === null || now - lastFailureAt > SAME_OUTAGE_MS) lostSince = now;
				lastFailureAt = now;

				const msLeft = lostSince + (patient ? PATIENT_LIMIT_MS : SHORT_LIMIT_MS) - now;
				if (msLeft <= 0 || answeredChecks >= MAX_ANSWERED_CHECKS) throw err;

				if (failures === 0) waiting++;
				// Not after the first failure: most of those are answered on the next try.
				else void serverAnswers().then((ok) => ok && answeredChecks++);
				if (answeredChecks === 0) connection.lost = true;
				const delay = Math.min(msLeft, MAX_DELAY_MS, 1000 * 2 ** failures++);
				if (!(await waitForConnection(delay, signal))) {
					// Cancelled: whatever starts next gets its full waiting time.
					lostSince = null;
					throw err;
				}
			}
		}
	} finally {
		if (failures > 0 && --waiting === 0) connection.lost = false;
	}
}
