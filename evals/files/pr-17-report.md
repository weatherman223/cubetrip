**PR 17 is down from medium to medium-low, not fully low.** What it can break is now low risk. Its size still stands in the way: about 800 lines of code and 1,060 of tests.

New commits, pushed without force: `8550784` (lost batches), `74f8276` (server limits), `e4db16e` (smaller search loop). 580 tests, types, lint, build and CI pass.

| Item                        | Result                                                                                                                        |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 1. No limit, delays others  | **Delay removed.** Work per request is capped and runs in 4ms turns, one job at a time. With 20 waiting, the next gets a 429. |
| 2. Size                     | **Still open.** 107 more lines of code than before, though I dropped the cache-key scan.                                      |
| 3. Endpoints drifting apart | **Removed.** Both use one function, and a random-cache test compares every route.                                             |
| 4. Lost batch               | **Removed.** A 5s drop costs 2 single lookups (was 1,559).                                                                    |
| 5. Slower first price       | **Measured harmless.**                                                                                                        |

| 285 comps, cached              | `main` | Now   |
| ------------------------------ | ------ | ----- |
| Requests                       | 3,429  | 7     |
| Localhost, last price (3 runs) | 8.2s   | 0.88s |
| 4G (1 run)                     | 42.3s  | 1.5s  |

Chosen flights matched `main` in every case re-run, including EUR and three homes.
