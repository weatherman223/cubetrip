export const TTL = {
	COMPETITIONS: 60 * 60 * 1000,
	WCIF: 2 * 60 * 60 * 1000,
	// As long as WCA itself keeps them, so a competition that fills up shows soon.
	REGISTRATION_STATUS: 5 * 60 * 1000,
	FLIGHTS: 12 * 60 * 60 * 1000,
	// Empty-result cache window. Kept short enough that transient empty/null
	// scrapes or intermittent LCC schedules recover within a couple of hours.
	FLIGHTS_EMPTY: 2 * 60 * 60 * 1000,
	// Short negative-cache window for failed upstream fetches. Short enough to
	// recover from transient WCA / Google outages; long enough to stop the
	// client retry loop from re-hammering upstream every 2s→4s→…→30s wave.
	WCIF_FAILURE: 60 * 1000,
	FLIGHT_FAILURE: 5 * 60 * 1000
};

/**
 * How long past its TTL an answer can still be shown while the browser asks again
 * (`?stale=1`). Fares are left out on purpose: they are never shown past their TTL.
 */
export const MAX_STALE = {
	// Up to 24 hours old.
	WCIF: 24 * 60 * 60 * 1000 - TTL.WCIF,
	// Up to 12 hours old, as long as a fare.
	FLIGHTS_EMPTY: TTL.FLIGHTS - TTL.FLIGHTS_EMPTY
};
