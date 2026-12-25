# CubeTrip

## What is this?

A web app for speedcubers to find WCA competitions they can spontaneously travel to.
Pick a date → see open competitions → see flight costs or driving distance.

## Stack

- SvelteKit + TypeScript + Tailwind CSS
- Leaflet + OpenStreetMap for map view
- Custom Google Flights scraper via Protobuf URL construction (port of fast-flights Python approach)
- WCA API v0 for competition data + WCIF public endpoint for registration/schedule details
- SQLite (better-sqlite3) for server-side caching
- No authentication required — preferences stored in localStorage

## Project Structure

- src/lib/server/flights/ — Flight scraping module (FlightProvider interface + GoogleFlightsProtobufProvider)
- src/lib/server/wca/ — WCA API client
- src/lib/server/cache/ — SQLite caching layer
- src/lib/utils/ — Haversine distance, date helpers, airport lookup
- src/lib/stores/ — Svelte stores for user preferences (localStorage-backed)
- src/lib/components/ — Reusable UI components
- src/lib/data/airports.json — Static airport dataset (4,008 commercial airports)

## Key Design Decisions

- ALL external API calls happen server-side only (SvelteKit +server.ts routes)
- Cache-first architecture: always check SQLite cache before any external request
- Flight scraping uses Protobuf URL construction (not Playwright/headless browser)
- Request queue with rate limiting: max 10 concurrent Google requests, 150ms minimum spacing, max depth 100, exponential backoff capped at 30s
- FlightProvider interface allows swapping scraping implementation without frontend changes
- Graceful degradation: if scraping fails, show "Check on Google Flights" link

## Running Checks

Checks are cheap once and expensive when several agents repeat them. Keep the total down:

- `git worktree add` copies `node_modules` from the main checkout for you. If it's missing, run `bash scripts/setup-worktree.sh`; checks and commits fail without it.
- While editing, run only the affected tests: `npx vitest run src/lib/utils/dates.test.ts`.
- Before committing, run one full pass: `npm run verify`. It runs lint, type checks and tests at the same time. Don't repeat a step that passed unless the code has changed since.
- Run `npm run build` only after changing routes, config or dependencies. CI always builds.
- With several agents, each worker runs only its affected tests, and one agent runs the full pass on the merged result.
- Save long output to a file and search that, instead of running the command again.
- Calls sent together can run one after another. Start anything slow, such as a live API probe or a CI wait, in the background so quick checks and file reads aren't stuck behind it.

## WCA API

- Base: https://www.worldcubeassociation.org/api/v0
- /competitions?start=YYYY-MM-DD&end=YYYY-MM-DD — paginated, 25/page by default (we request 100)
- /competitions/:id/wcif/public — schedule, registration info, on-the-spot reg

## Reference

- fast-flights Python source (for Protobuf schema): github.com/AWeirdDev/flights
- WCIF spec: github.com/thewca/wcif/blob/stable/specification.md
