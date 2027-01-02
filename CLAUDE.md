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
- Google requests go through a queue with limits on how many run at once and how close together. The numbers are at the top of `src/lib/server/flights/request-queue.ts`. Read them there, and don't copy them anywhere else, because copies go out of date.
- The API routes are public. Every limit on the size of a request, the number of items in it, how many can wait, and the size of an answer is there on purpose, even if our own page never reaches it. Keep them when you simplify, and give new routes the same
- FlightProvider interface allows swapping scraping implementation without frontend changes
- Graceful degradation: if scraping fails, show "Check on Google Flights" link

## Running Checks

Checks are cheap once and expensive when several agents repeat them.

- While editing, run only the affected tests: `npx vitest run src/lib/utils/dates.test.ts`.
- Before you commit your own work, run one full pass: `npm run verify`. It runs lint, type checks and tests at the same time. Don't repeat a step that passed unless the code has changed since.
- Run `npm run build` only after changing routes, config or dependencies. CI always builds.
- **Subagents don't run the full pass,** the whole test suite or the build, even if each one opens its own pull request, because CI runs all three there. Put this in every brief: "Run only the tests for the files you change, not `npm run verify`, `npm test` or the build." If you combine their work on one branch, run one full pass on the result yourself.
- `git worktree add` copies `node_modules` from the main checkout for you. If it's missing, run `bash scripts/setup-worktree.sh`; checks and commits fail without it.
- Save long output to a file and search that, instead of running the command again.

## Scripts and Keys

- To measure or try the app's own code, write a script outside the project and run it with `npm run script -- /tmp/try.ts`. It can import `$lib/...`. Plain `node` can't load most of our modules, and a copy in `src` can end up in a commit.
- Files with keys in them, such as `.env` and Claude's `settings.json`, don't get printed or opened whole. Show the names, and leave the values out: `jq 'if .env then .env |= keys else . end' FILE`, or `cut -d= -f1 .env`.

## Slow Jobs

For anything that takes more than about 20 seconds:

1. Start it with `run_in_background`, not with `nohup` or `&`. You're told when a background task ends, and nobody tells you about the others. Put whatever depends on it in the same command.
2. Do everything else there is to do. Commands sent together can wait for each other, so a slow one in the foreground holds up the quick ones.
3. Then end your turn with one line on what you're waiting for. Don't sleep and look: every look costs a turn and tells you nothing you won't be told.

In a subagent, step 3 is different: ending your turn there stops the job. Do the other work first, then run the job in the foreground with the tool's `timeout` at 600000.

If you need to know how a long job is getting on, write it so that it stops by itself, or prints a line, when something worth knowing happens.

## Telling the User

- When another session or a subagent only reports how far it has got, pass it on in two short sentences, about 40 words in all. The first says what's done, with its link. The second says the one thing that matters most to the user: what failed, what got worse for people using the app, or what they have to decide. If there's nothing like that, it says what's still going. Leave out the rest. The user can ask for more.
- When it brings back something the user asked for, give them all of it.
- Finish your own work. After merging a pull request, bring this folder's `main` up to date yourself, if nothing in it is uncommitted. Don't end with a command for the user to run if you can run it.

## WCA API

- Base: https://www.worldcubeassociation.org/api/v0
- /competitions?start=YYYY-MM-DD&end=YYYY-MM-DD — paginated, 25/page by default (we request 100)
- /competitions/:id/wcif/public — schedule, registration info, on-the-spot reg

## Reference

- fast-flights Python source (for Protobuf schema): github.com/AWeirdDev/flights
- WCIF spec: github.com/thewca/wcif/blob/stable/specification.md
