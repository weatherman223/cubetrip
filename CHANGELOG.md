# Changelog

All notable changes to CubeTrip are recorded here. Format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project adheres to [SemVer](https://semver.org/).

## [0.3.3] — 2026-12-22

### Added

- Competition detail drawer with event schedules, selectable outbound flights, and return flights priced as a round trip with booking links.
- Per-competition event picks and leave-early times, plus arrival and departure buffers, for judging whether a flight arrives in time.
- Same-day arrival and return, max price, stops, currency, and hide-waitlist options.
- Saved trips, map clustering, FTO support, and a "How it works" guide.
- Warnings for routes that failed to load, with a retry for just those routes.

### Changed

- Flights on large searches start at the first WCA rate-limit pause instead of after all competition details load.
- Slowed Google Flights requests to 4 at a time, 350ms apart, and shortened the empty-route cache to 2 hours.

### Fixed

- Flight searches failing at random: Google's intermittent "Verifying..." page is now retried after a short wait instead of counting as an error.
- "WCA API temporarily unavailable" errors caused by exceeding WCA's 60 requests per minute: all WCA requests now share one budget, and hitting the limit shows how long to wait.
- Large searches leaving some competitions on unknown status after repeated rate-limit pauses.

## [0.3.2] — 2026-12-11

### Changed

- Synced and pruned `airports.csv` and `src/lib/data/airports.json` from OurAirports to 4,008 commercial-service airports (+27 added; non-commercial strips, heliports, and seaplane bases removed).
- Extended `/api/flights` empty-route cache TTL to 12 hours (`TTL.FLIGHTS_EMPTY`) and unified failure TTL on `TTL.FLIGHT_FAILURE`.

### Fixed

- Selected the cheapest in-time flight per route instead of always taking the lowest fare even when it arrives late.
- Capped client-side flight search concurrency to 5 competitions at a time, retried `429` responses using `Retry-After`, and cancelled stale searches via `AbortController`.
- Removed newly selected primary home airports from `additionalOrigins` in Settings to prevent duplicate origins.
- Enabled SQLite `auto_vacuum = INCREMENTAL` with `incremental_vacuum` during expired-cache cleanup and `.unref()` on the cleanup timer.

## [0.3.1] — 2026-07-15

### Changed

- Moved airport autocomplete filtering to the browser using the bundled `airports.json`.
- Simplified `RouteEvent`, status display maps, cache-db initialization, and WCA module exports.

### Removed

- `/api/airports` endpoint and debounced client fetch.
- Unused server-side WCIF batch-enrichment helpers (`enrichCompetitions`, `fetchWCIFBatch`), `invalidateCache`, and `COUNTRIES_BY_ISO2`.

## [0.3.0] — 2026-07-15

### Fixed

- Failed loud on flight scrape/parse errors instead of caching failures as zero-inventory routes, while recognizing Google's null zero-results payload.
- Handled brackets inside JSON strings when extracting Google Flights `ds:1` payloads.
- Preserved the "Check on Google Flights" fallback link when no route returns a flight.
- Parsed midnight red-eye times (`[null, minute]`) and rejected year-less fallback dates.
- Fixed `shiftDate` off-by-one bug in UTC+ timezones and evaluated "ARRIVES LATE" in the venue's IANA timezone.
- Improved modal, input, filter, map, contrast (WCAG AA), screen-reader, and skip-link accessibility across the UI.

## [0.2.0] — 2026-04-25

### Added

- Max-distance slider and country/continent allowlist travel filters (persisted in preferences schema v3).
- Live flight-search route feed below the fares progress bar.
- Dedicated "Cheaper from …" alternative card for secondary home airports.
- Slow-search heads-up banner for large date ranges or 3+ origin airports.

### Changed

- Anchored the primary fare slot to the primary home airport and widened Mode A until the primary home finds an in-time flight.
- Narrowed the existing cheaper-alternative slot to different destination airports only.
- Renamed `SHOW ALL DEPARTURES` to `SHOW FULL/CLOSED COMPETITIONS` and scoped the hidden count to location-filtered results.

### Fixed

- Skipped flight probes for competitions already excluded by location filters.

## [0.1.0-beta.1] — Beta

### Added

- Initial public beta with WCA competition search, Google Flights scraping, multi-origin search, map view, SQLite caching, and Vitest test suite.
