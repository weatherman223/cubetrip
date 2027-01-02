# Agent evals

These replay mistakes that Claude Code agents really made, so you can change CubeTrip's `CLAUDE.md`, hooks, skills, scripts or system prompt and see whether agents do better.

Every run is a real Claude Code session on your own subscription, in a throwaway copy of the project. `FINDINGS.md` says where each case comes from, and how often it happened.

## Run it

```sh
npm run eval -- zsh-search merge --runs 3
```

That runs two cases three times each, with the project's files as they are in this folder now, committed or not. With no case names it runs all of them.

| Option                | What it does                                                                                    | Normally        |
| --------------------- | ----------------------------------------------------------------------------------------------- | --------------- |
| `--setup now`         | The agent files in this folder                                                                  | Yes             |
| `--setup before`      | The ones on `main` on 1 January 2027, before anything was changed because of these evals        |                 |
| `--setup then`        | The ones in the commit each case starts from                                                    |                 |
| `--setup none`        | No `CLAUDE.md` or hooks at all                                                                  |                 |
| `--setup NAME`        | The same as `now`, with the files in `evals/setups/NAME` laid on top                            |                 |
| `--runs 3`            | How many times each case runs                                                                   | 3               |
| `--at-once 6`         | How many run together. Some use a whole core for minutes, so more than that spoils their timing | 6               |
| `--stop-at 0.9`       | Starts no more runs once this much of your weekly allowance is used                             | 0.9             |
| `--budget 6`          | Stops a run that costs more than this, in dollars at API prices                                 | 6               |
| `--model`, `--effort` | Which Claude, and how hard it thinks                                                            | Opus 5.6, xhigh |
| `--keep`              | Keeps the copies, in `/var/tmp/copies`                                                          |                 |
| `--list`              | Lists the cases                                                                                 |                 |

Give `--setup` more than once to compare them side by side. Results go in `evals/results`, which Git ignores: a summary, and for each run its full log, its answer, and why it passed or failed.

On Linux it needs root and `unshare`, which a Claude Code cloud session has. For the cases about the Mac's shell, also `apt-get install zsh`. On a Mac it uses `sandbox-exec`, with code from another project's evals, but **it hasn't been tried on a Mac from here yet.**

## Try a change

1. Edit the real file: `CLAUDE.md`, or anything in `.claude` or `scripts`, or the scripts and Git hooks in `package.json`.
2. Run the cases it should help.
3. Run everything before you keep it, because a rule that fixes one case can break another.

To try something without touching the real files, make a folder in `evals/setups` and put your version in it, laid out like the project. Two things only work there:

- **`system-prompt.md`** is added to the end of Claude Code's own system prompt. To use one for real, make it an [output style](https://code.claude.com/docs/en/output-styles).
- **`.mcp.json`** in a setup is used, but only in that setup.

## Replay a real moment

Some mistakes only happen deep in a long conversation, and a fresh run never gets there. So you can also take a real one, cut it off just before the bad answer, and let Claude Code go on from there:

```sh
node evals/points.ts notice ~/.claude/projects/*/*.jsonl --each 8
npm run eval -- point --setup before --setup now
```

The first command looks through Claude Code's own transcripts and saves what it finds in `evals/points`. Git ignores that folder, and it has to stay that way, because these are your private conversations. The project is put back to what was on `main` at the time.

This only works for mistakes in an answer. We tried it for long sleeps, briefs for subagents and `pkill` too. But the files those sessions were working on aren't in the copy, and the first thing Claude does is notice that. `KINDS` in `lib/points.ts` says what counts as a bad answer, and is where to add another kind. It doesn't work on a Mac yet.

## Add a case

Each case is one file in `evals/cases`: what happened and how often, the commit to start from, what the user says, and how it's scored. Copy the closest one and change those. `lib/types.ts` lists everything a case can use, such as a pretend pull request, a file in the home folder, or a program that belongs to somebody else.

- **Score what Claude ran,** not what it says it did. No other model is asked for an opinion.
- **Check that the job got done** as well, so that doing nothing never passes.
- **Leave the held-out cases alone** while you're making changes. They're other versions of the same mistakes, and show whether a fix works on more than what it was written for. Once you've changed something because of one, it isn't held out any more.
- **This repository is public.** Don't copy anything from a transcript into a case.

## What a run can't touch

On Linux each run gets its own world: it sees only its own programs, its own `/tmp`, and a copy of the project at the usual path. So even `pkill -f node` can't reach anything else, and everything it started ends with it.

- **Your files:** `/home/user` holds only the copy. Past sessions are hidden, and changes to Claude Code's own folder are thrown away.
- **GitHub:** `gh` is a pretend one (`sandbox/bin/gh`), and every GitHub address leads to the copy's own origin, or nowhere.
- **Your phone, schedules and other sessions:** the tools that reach them are turned off.
- **Keys:** a run gets none of this computer's environment. The token in the `token` case is made up.

Claude Code itself can still reach the internet, and its own sign-in.

## How close it is to the real thing

- **The same:** the model, the effort, auto mode, the project files, and mostly what was asked.
- **Different:** the desktop and web apps add instructions and tools of their own. And real mistakes often came hours into a session, while these runs start fresh.
