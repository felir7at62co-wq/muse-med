#!/bin/bash
# Is the live profile still the one this release was prepared against, and is anyone else about to change it?
# Sourced after env.sh by prepare-server.sh and switch-server.sh; reads only.
#
# Another operation that changes the live profile keeps its activate*.sh under /opt/muse/cloud/operations/<name>/
# (or one folder deeper, for a retry) and leaves activated.ok, rolled-back.ok or abandoned.ok beside that script
# when it ends. Until one of them is newer than the script the operation counts as waiting. Only regular files with
# that name, at most four folders deep, are seen; what another script changes is still caught by the record below.

# One line per entry of the live profile: type, content hash or link target, path. The service rewrites cordis.yml
# at each start and the switch carries the owner layer (cordis.patch.yml), so neither counts. Times do not count:
# a change that was put back exactly is no change.
live_print() {
  (cd "$LIVE" && {
    find . -xdev -type l -printf 'l\t%l\t%P\n' \
      && find . -xdev -mindepth 1 -type d -printf 'd\t-\t%P\n' \
      && find . -xdev -type f ! -path ./cordis.yml ! -path ./cordis.patch.yml -print0 | xargs -0 -r sha256sum | sed -E 's#^([0-9a-f]{64})  \./#f\t\1\t#'
  }) | LC_ALL=C sort
}

# Half-installed plugins parked in the live profile by another operation.
live_staged() { find "$LIVE/node_modules" -mindepth 1 -maxdepth 1 -type d -name '.*' ! -name .bin ! -name .cache ! -name .pnpm -printf '%f\n'; }

# Folders of other operations that have not recorded how they ended.
pending_operations() {
  local scripts script dir result ended
  scripts=$(find "$OPERATIONS" -maxdepth 4 -type f -name 'activate*.sh' -not -path "$OPS/*") || return 1
  while IFS= read -r script; do
    [ -n "$script" ] || continue
    dir=$(dirname "$script")
    ended=0
    for result in activated.ok rolled-back.ok abandoned.ok; do [ "$dir/$result" -nt "$script" ] && ended=1; done
    [ "$ended" = 1 ] || printf '%s\n' "$dir"
  done <<<"$scripts"
}

same_plugin() { diff -rq --no-dereference "$LIVE/node_modules/$1" "$NEXT/node_modules/$1"; }

# $OPS/live-plugins holds "carry <plugin>" or "replace <plugin>" lines, as given to prepare. A carried plugin must be
# the same in both profiles, and so must every plugin its own operator updates in place unless this release replaces it.
live_plugins() {
  local verb name
  while read -r verb name; do
    [ "$verb" = carry ] || continue
    same_plugin "$name" || die "the next profile does not hold the live $name; $PREPARE_AGAIN"
    echo "carried from live: $name ($(find "$NEXT/node_modules/$name" -type f | wc -l) files, identical)"
  done < "$OPS/live-plugins"
  for name in $OPERATED_PLUGINS; do
    grep -qx "replace $name" "$OPS/live-plugins" || same_plugin "$name" > /dev/null \
      || die "the live $name is not the one this release would install; prepare with --carry-live=$name, or with --replace-live=$name if its operator agrees"
  done
}

PREPARE_AGAIN="remove $OPS/stages/profile.ok and run prepare again"

# Stops the release when a switch would undo or race someone else's change to the live profile.
live_unchanged() {
  local waiting staged now changed
  waiting=$(pending_operations) || die "cannot read $OPERATIONS"
  [ -z "$waiting" ] || { printf '%s\n' "$waiting"; die "another operation has not finished; wait until its owner says so and it has activated.ok, rolled-back.ok or abandoned.ok"; }
  staged=$(live_staged) || die "cannot read the live profile"
  [ -z "$staged" ] || { printf '%s\n' "$staged"; die "a plugin change is staged in the live profile; wait until its owner says it is done"; }
  [ -s "$OPS/live-profile.txt" ] && [ -f "$OPS/live-plugins" ] || die "prepare kept no record of the live profile; $PREPARE_AGAIN"
  now=$(live_print) || die "cannot read the live profile"
  if ! cmp -s "$OPS/live-profile.txt" - <<<"$now"; then
    changed=$(diff "$OPS/live-profile.txt" - <<<"$now" | sed -n 's/^[<>] //p' | cut -f3 | LC_ALL=C sort -u) || true
    head -10 <<<"$changed"
    die "the live profile changed since prepare ($(wc -l <<<"$changed") entries); find out who changed it, then $PREPARE_AGAIN"
  fi
  live_plugins
}
