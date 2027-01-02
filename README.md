# CubeTrip

A web app for speedcubers to find WCA competitions they can spontaneously travel to. Pick a date range, see open competitions worldwide, and compare flight costs or driving distances.

> **Beta 0.3.3** — no hosted instance yet; clone and run locally below. See [CHANGELOG.md](CHANGELOG.md) for release notes.

## Quick Start

Requires **Node.js 22+** (`.nvmrc`) and C++ build tools for `better-sqlite3` (`xcode-select --install` on macOS, `build-essential python3` on Debian/Ubuntu, or `windows-build-tools` on Windows).

```sh
git clone https://github.com/weatherman223/cubetrip.git
cd cubetrip
cp .env.example .env
npm install
npm run dev
```

Open <http://localhost:5173>, pick your **home airport** (click any `+ IATA` chip to add nearby metro origins), choose dates or **THIS WEEKEND** / **NEXT WEEKEND**, and hit **SEARCH FLIGHTS**. Preferences live in `localStorage` and the SQLite cache lives in `./data/`.

### Updating

```sh
git pull
npm install
npm run dev
```

Bug reports: open a GitHub issue with the competition ID, home airport, date range, and expected vs. actual behavior.

## Features

- Search WCA competitions by date range (up to 90 days) with live WCIF registration status and schedule checks
- Live Google Flights fare scraping via Protobuf URL construction
- Multi-origin airport search with nearby airport suggestions (within 120 km) and "Cheaper from …" alternatives
- Two departure-window modes: day-before with automatic widening when flights land late (`1`), or cheapest-in-window search (`2–7`)
- Location filters (max distance and country/continent allowlist), event filters, and `SKIP CLOSED COMPS` toggle
- Driving distance estimates and interactive Leaflet + OpenStreetMap view
- SQLite response cache with automatic expiration cleanup and per-route negative caching

## Known Limitations

- **Google Flights scraping is fragile.** HTML/payload layout changes upstream can break parsing until updated.
- **Cold searches on busy weekends take ~1–3 minutes** because only a few Google requests run at once, a short time apart (see `src/lib/server/flights/request-queue.ts`); repeat searches within 12 hours hit the SQLite cache.
- **Public hosting risks IP rate-limiting.** Run locally or for trusted users; sustained 429s trigger exponential backoff in `src/lib/server/flights/request-queue.ts`.
- **WCIF can be slow or missing** for newly announced competitions.
- **No authentication.** Preferences are stored only in browser `localStorage`.

## Environment Variables

See `.env.example`:

| Variable           | Default           | Description                                                      |
| ------------------ | ----------------- | ---------------------------------------------------------------- |
| `USE_MOCK_FLIGHTS` | `false`           | Use deterministic mock flight data (recommended for development) |
| `DB_PATH`          | `./data/cache.db` | SQLite database file path                                        |

## Development

```sh
npm run dev          # Start dev server (http://localhost:5173)
npm run check        # TypeScript / Svelte type checking
npm run test         # Run all tests (vitest)
npm run test:watch   # Run tests in watch mode
npm run lint         # Prettier + ESLint
npm run build        # Production build
npm run script -- F  # Run a script of yours, F, that imports the app's code ($lib/...)
npm run eval         # Replay agents' past mistakes with Claude Code (see evals/README.md)
```

## API Routes

| Endpoint                                                    | Method | Description                                           |
| ----------------------------------------------------------- | ------ | ----------------------------------------------------- |
| `/api/competitions?start=&end=`                             | GET    | Search WCA competitions in a date range (max 90 days) |
| `/api/competitions/status?start=&end=`                      | GET    | Registration status of those competitions             |
| `/api/wcif/:id`                                             | GET    | Fetch enriched WCIF data for a competition            |
| `/api/flights?origin=&destination=&departDate=&returnDate=` | GET    | Search flight prices                                  |
| `/api/flights/cached`                                       | POST   | Cached flight prices for many competitions at once    |
| `/api/health`                                               | GET    | Health check (DB connectivity + uptime)               |

## Deployment

### Docker

```sh
docker build -t cubetrip .
docker run -p 3000:3000 -v cubetrip-data:/app/data cubetrip
```

### Node.js

```sh
npm run build
node build
```

Uses `@sveltejs/adapter-node` on port `3000` by default. Ensure `data/` is writable for SQLite.

## Tech Stack

- SvelteKit + TypeScript + Tailwind CSS
- Leaflet + OpenStreetMap
- Google Flights scraper via Protobuf URL construction
- WCA API v0 + SQLite (`better-sqlite3`)
