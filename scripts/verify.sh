#!/usr/bin/env bash
# Run lint, tests and type checks at the same time: npm run verify
# With --build, also run the production build.
set -uo pipefail
cd "$(dirname "$0")/.."

out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
failed=()

start() { bash -c "$2" >"$out/$1" 2>&1; }

# Wait for a check, then print its output, so parallel checks never interleave.
report() {
	wait "$2" || failed+=("$1")
	cat "$out/$1"
}

types="npm run check"
# The build regenerates files the type check reads, so it has to come after it.
[ "${1:-}" = --build ] && types="npm run check && npm run build"

# Linting and tests read the config this generates.
[ -f .svelte-kit/tsconfig.json ] || npx svelte-kit sync

start lint "npm run lint" & lint=$!
start test "npm test" & tests=$!
start types "$types" & checks=$!

report lint $lint
report test $tests
report types $checks

if [ ${#failed[@]} -gt 0 ]; then
	echo "FAILED: ${failed[*]}"
	exit 1
fi
echo "All checks passed"
