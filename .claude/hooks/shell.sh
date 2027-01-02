#!/bin/sh
# Runs when a Claude Code session starts, and changes the shell its commands run in, subagents' too.
#
# Agents often write bash, but on a Mac they get zsh, which quietly does something else with two common things:
#   grep -r x src --include=*.ts        no file matches the pattern, so the whole command is dropped
#   FILES="a.ts b.ts"; eslint $FILES    looks for one file called "a.ts b.ts"
# These options make zsh treat both the way bash does. In bash, this does nothing.
#
# A third, `git show $COMMIT:src/app.ts`, is refused in commands.mjs. The option for it is ksh_arrays, which
# also makes $list mean only its first item, so that correct zsh silently searches one file instead of all.
[ -n "$CLAUDE_ENV_FILE" ] || exit 0
echo '[ -z "$ZSH_VERSION" ] || setopt nonomatch sh_word_split' >> "$CLAUDE_ENV_FILE"
