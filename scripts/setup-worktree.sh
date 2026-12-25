#!/usr/bin/env bash
# Give a git worktree its own node_modules without a full install.
# Run it from inside the worktree: bash scripts/setup-worktree.sh
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"
main=$(git worktree list --porcelain | sed -n '1s/^worktree //p')

if [ -e node_modules ] || [ -L node_modules ]; then
	echo "node_modules already exists, leaving it alone"
elif [ -d "$main/node_modules" ] && cmp -s package-lock.json "$main/package-lock.json"; then
	# Copy-on-write where the filesystem supports it: near-instant, and no extra
	# disk until a file changes. Unlike a symlink, installs and tool caches in one
	# worktree can't affect the others.
	if [ "$(uname)" = Darwin ]; then
		cp -Rc "$main/node_modules" node_modules
	else
		cp -R --reflink=auto "$main/node_modules" node_modules
	fi
	echo "Copied node_modules from $main"
else
	npm ci --prefer-offline
fi

npx svelte-kit sync
