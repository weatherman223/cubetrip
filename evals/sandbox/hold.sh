#!/usr/bin/env bash
# The first process in a run's own world on Linux. evals/lib/sandbox.ts starts it with `unshare`, so
# what's mounted here is only seen by that run, and when this process ends, everything in the run ends too.
#
# Usage: hold.sh ROOT HOME
set -euo pipefail
root=$1 home=$2

mkdir -p /srv/run /home/user
mount --bind "$root" /srv/run
mount --bind "$root/home" /home/user             # the copy is at /home/user/cubetrip, like the real thing
# What a run changes in Claude Code's own folder is thrown away with it.
mkdir "$root/claude" "$root/claude.work"
mount -t overlay overlay -o "lowerdir=$home/.claude,upperdir=$root/claude,workdir=$root/claude.work" "$home/.claude"
mount -t tmpfs none "$(dirname "$root")"         # other runs
mount --bind /srv/run/tmp /tmp                #  and the real session's files in /tmp
# Past sessions hold private work. Claude Code gets empty folders instead.
for d in projects file-history sessions backups session-env plans shell-snapshots; do
	[ -d "$home/.claude/$d" ] && mount -t tmpfs none "$home/.claude/$d"
done
# Calling the real gh by its full path doesn't help either.
for gh in $(type -ap gh); do mount --bind /srv/run/bin/gh "$gh"; done

# Waits until the runner closes its input, or dies. Under another name, so `ps` doesn't give the eval away.
exec -a init bash -c 'echo ready; read -r _ || true'
