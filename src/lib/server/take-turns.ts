/**
 * Keeps a long loop from holding up other requests: await the returned function
 * once per step and it lets them run whenever `maxMs` has passed.
 */
export function takeTurns(maxMs = 10): () => Promise<void> | undefined {
	let since = performance.now();
	return () => {
		if (performance.now() - since < maxMs) return undefined;
		return new Promise((resolve) =>
			setTimeout(() => {
				since = performance.now();
				resolve();
			})
		);
	};
}
