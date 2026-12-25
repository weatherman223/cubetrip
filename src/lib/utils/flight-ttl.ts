// How long the server keeps flight answers. Shared with the client, so a filter
// change searches again once the server would no longer answer from its cache.
export const FARE_TTL_MS = 12 * 60 * 60 * 1000;
// "No flights" answers. Kept short enough that transient empty/null scrapes or
// intermittent LCC schedules recover within a couple of hours.
export const EMPTY_ROUTE_TTL_MS = 2 * 60 * 60 * 1000;
