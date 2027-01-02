#!/bin/sh
# Runs when a Claude Code session starts, and changes the shell its commands run in, subagents' too.
#
# Agents write bash, but on a Mac they get zsh, which quietly does something else with three common things:
#   grep -r x src --include=*.ts    no file matches the pattern, so the whole command is dropped
#   git show $COMMIT:src/app.ts     `:s` changes $COMMIT, so another file comes out, or none
#   FILES="a.ts b.ts"; eslint $FILES    looks for one file called "a.ts b.ts"
# These options make zsh treat them the way bash does. In bash, this does nothing.
[ -n "$CLAUDE_ENV_FILE" ] || exit 0
echo '[ -z "$ZSH_VERSION" ] || setopt nonomatch ksh_arrays sh_word_split' >> "$CLAUDE_ENV_FILE"
