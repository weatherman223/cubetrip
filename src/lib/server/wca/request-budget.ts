/**
 * WCA allows 60 API v0 requests per minute per IP, counted across every endpoint,
 * and answers the rest with a bare 429 (no Retry-After) until the minute is up:
 * https://github.com/thewca/worldcubeassociation.org/blob/main/app/controllers/concerns/api_rate_limiting.rb
 */
export const WCA_WINDOW_MS = 60_000;

// Stay a little under 60: anything else on this IP (e.g. browsing the WCA site)
// draws on the same allowance.
export const WCA_LIST_LIMIT = 58;
// Per-competition detail requests stop earlier, so a new search still gets
// through while a big one is loading its details.
export const WCA_DETAIL_LIMIT = 50;

export class RequestBudget {
	private sentAt: number[] = [];
	private blockedUntil = 0;

	/**
	 * Claim one request if fewer than `limit` were sent in the last minute.
	 * Returns 0 when claimed, otherwise how many ms to wait. That wait lasts until
	 * the whole window has cleared, so callers resume with a full batch instead of
	 * being turned away again after one or two requests.
	 */
	tryClaim(limit: number): number {
		const now = Date.now();
		if (now < this.blockedUntil) return this.blockedUntil - now;

		this.sentAt = this.sentAt.filter((t) => now - t < WCA_WINDOW_MS);
		if (this.sentAt.length >= limit) {
			return this.sentAt[this.sentAt.length - 1] + WCA_WINDOW_MS - now;
		}
		this.sentAt.push(now);
		return 0;
	}

	/** WCA refused a request anyway: hold everything for `ms`. */
	block(ms: number): void {
		this.blockedUntil = Math.max(this.blockedUntil, Date.now() + ms);
	}
}

/** Singleton budget shared by all WCA API requests. */
export const wcaBudget = new RequestBudget();
