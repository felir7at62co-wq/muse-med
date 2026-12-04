#!/usr/bin/env bash
# Copy the committed history of a knowledge repository where the Muse console reads it (muse-console-knowledge-copy.service).
#   knowledge-copy.sh <repository> <copy> <repository owner> <console user>
# The repository owner packs the commits reachable from HEAD into a bundle; the console user clones that bundle beside the
# copy; one rename (mv --exchange) puts the clone in place of the copy. Neither root nor the console user runs git in the
# repository, whose git configuration its writers may change, and no safe.directory is set. Uncommitted files, the
# repository's configuration and its hooks are not copied. The copy keeps every commit, so the console reads each page's
# last commit author, and it belongs to the console user, so the console's git reads need no configuration either.
# An unchanged HEAD copies nothing; a repository without a commit yet leaves the copy as it is. Any other failure exits
# nonzero and leaves the previous copy in place.
set -euo pipefail
[ "$#" -eq 4 ] || { echo "usage: $0 <repository> <copy> <repository owner> <console user>" >&2; exit 2; }
repo=$1 copy=$2 owner=$3 reader=$4

# git as one user, with a clean environment and no home directory, so no personal git configuration is read.
as(){
 local user=$1; shift
 if [ "$(id -un)" = "$user" ]; then env -i PATH="$PATH" HOME=/nonexistent LC_ALL=C git "$@"
 else setpriv --reuid="$user" --regid="$(id -g "$user")" --init-groups -- env -i PATH="$PATH" HOME=/nonexistent LC_ALL=C git "$@"; fi
}

status=0
head=$(as "$owner" -C "$repo" rev-parse --verify -q HEAD) || status=$?
case $status in
 0) ;;
 1) echo "knowledge-copy: $repo has no commit yet"; exit 0 ;;
 *) echo "knowledge-copy: cannot read HEAD of $repo" >&2; exit "$status" ;;
esac
if [ -e "$copy/.git" ] && [ "$(as "$reader" -C "$copy" rev-parse --verify -q HEAD || true)" = "$head" ]; then
 echo "knowledge-copy: unchanged at ${head:0:10}"; exit 0
fi

work=$(mktemp -d "$(dirname "$copy")/.knowledge-copy.XXXXXXXX")
trap 'rm -rf "$work"' EXIT
as "$owner" -C "$repo" bundle create --quiet - HEAD > "$work/repository.bundle"
chown -R "$reader:$(id -gn "$reader")" "$work"
as "$reader" -c advice.detachedHead=false clone --quiet "$work/repository.bundle" "$work/copy"
as "$reader" -C "$work/copy" remote remove origin
pages=$(as "$reader" -C "$work/copy" ls-files -- '*.md' | wc -l)
if [ -e "$copy" ]; then mv --exchange -T "$work/copy" "$copy"; else mv -T "$work/copy" "$copy"; fi
echo "knowledge-copy: ${head:0:10} copied, $((pages)) pages"
