#!/bin/sh
# Releases one Muse Android version from this Mac (README.md「出一个新版本」).
#
#   sh third_party/muse-android/scripts/release-apk.sh 0.2.2            build, sign and check; uploads nothing
#   sh third_party/muse-android/scripts/release-apk.sh 0.2.2 --publish  the same, then publish and read the download back
#
# It refuses a changed working tree and a version that is not newer than the live download feed. It sets
# mobile/package.json and package-lock.json to the version and commits that change, typechecks and tests the
# app, builds with the owner's release key (MUSE_RELEASE_SIGNING=1, build-apk.sh) for the company gateway, and
# checks the APK against the release certificate in $MUSE_RELEASE_CERT (default
# ~/.muse-android/release/muse-release.sha256) with publish-muse-android.mjs --dry-run, which also downloads the APK
# the live feed names and stops unless the new APK has its signing certificate and a higher versionCode. With --publish it runs
# publish-muse-android.mjs for real: it first saves the live feed beside the APK (download-before-<version>.json,
# what --restore-feed puts back), then the APK goes to TOS and to the gateway's download folder, the feed advances,
# and both are read back. --publish needs the TOS variables publish-muse-android.mjs names in the environment
# and the server connection it describes (MUSE_RELEASE_MASTER, default ~/.ssh/muse-server-control); it checks both
# before it builds. A rerun of the same version at the same commit reuses the APK that commit built, so a publish
# that stopped halfway resumes with the bytes it already uploaded.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$here/../.." && pwd)
version=${1:-}
publish=0
case "${2:-}" in
  '') ;;
  --publish) publish=1 ;;
  *) echo "release-apk: unknown option ${2}" >&2; exit 2 ;;
esac
if ! printf '%s\n' "$version" | grep -Eq '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'; then
  echo "release-apk: give a plain release version such as 0.2.2" >&2
  exit 2
fi
if [ -n "$(git -C "$repo" status --porcelain)" ]; then
  echo "release-apk: the working tree has changes; commit or set them aside first" >&2
  exit 1
fi
if [ "$publish" = 1 ]; then
  missing=''
  for name in MUSE_TOS_BUCKET MUSE_TOS_REGION MUSE_TOS_S3_ENDPOINT MUSE_TOS_PUBLIC_BASE_URL MUSE_TOS_PREFIX \
    VOLCENGINE_ACCESS_KEY_ID VOLCENGINE_SECRET_ACCESS_KEY; do
    eval "value=\${$name:-}"
    [ -n "$value" ] || missing="$missing $name"
  done
  unset value
  if [ -n "$missing" ]; then
    echo "release-apk: --publish needs these TOS settings in this terminal:$missing" >&2
    exit 1
  fi
  master=${MUSE_RELEASE_MASTER:-$HOME/.ssh/muse-server-control}
  . "$repo/deploy/common/server-host.sh"
  server=$(muse_server_destination "${MUSE_RELEASE_SERVER:-}") || exit 1
  if [ "${MUSE_RELEASE_DIRECT:-}" != 1 ] && ! ssh -S "$master" -O check "$server" >/dev/null 2>&1; then
    echo "release-apk: no ssh master connection at $master; start one, or set MUSE_RELEASE_DIRECT=1 to log in with your own key" >&2
    exit 1
  fi
fi

feed=$(node -p 'require(process.argv[1]).androidUpdateFeed' "$here/mobile/muse-gateway.json")
# Prints the live download feed. curl names a network, proxy or HTTP failure on standard error; $1 says what the
# failure leaves behind.
feed_body() {
  curl -fsS --max-time 30 "$feed" || { echo "release-apk: could not read the download feed $feed (curl's error is above); $1" >&2; return 1; }
}
# Prints the string field $1 of the feed on standard input, or stops with what is wrong with the feed.
feed_field() {
  node -e '
    let text = ""
    process.stdin.on("data", chunk => { text += chunk }).on("end", () => {
      let entry
      try { entry = JSON.parse(text) } catch (error) {
        console.error(`release-apk: the download feed is not JSON (${error.message})`)
        process.exit(1)
      }
      const value = entry?.[process.argv[1]]
      if (typeof value !== "string") { console.error(`release-apk: the download feed has no ${process.argv[1]}`); process.exit(1) }
      process.stdout.write(value)
    })' "$1"
}
body=$(feed_body 'nothing was uploaded; run the same command again') || exit 1
live=$(printf '%s' "$body" | feed_field version)
newer=$(node -e '
  const [a, b] = process.argv.slice(1).map(v => v.split(".").map(Number))
  const order = a[0] - b[0] || a[1] - b[1] || a[2] - b[2]
  process.stdout.write(order > 0 ? "yes" : "no")' "$version" "$live")
if [ "$newer" != yes ]; then
  echo "release-apk: the download feed already has $live; give a newer version than that" >&2
  exit 1
fi

current=$(node -p 'require(process.argv[1]).version' "$here/mobile/package.json")
if [ "$current" != "$version" ]; then
  node - "$here/mobile" "$version" <<'BUMP'
const { readFileSync, writeFileSync } = require('node:fs')
const [directory, version] = process.argv.slice(2)
const write = (name, change) => {
  const path = `${directory}/${name}`
  const value = JSON.parse(readFileSync(path, 'utf8'))
  change(value)
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}
write('package.json', value => { value.version = version })
write('package-lock.json', value => { value.version = version; value.packages[''].version = version })
BUMP
  git -C "$repo" commit --quiet -m "chore(muse-android): Muse Android $version" -- \
    third_party/muse-android/mobile/package.json third_party/muse-android/mobile/package-lock.json
  echo "release-apk: committed Muse Android $version ($(git -C "$repo" rev-parse --short HEAD))"
fi

[ -d "$here/link/node_modules" ] || npm --prefix "$here/link" ci
[ -d "$here/mobile/node_modules" ] || npm --prefix "$here/mobile" ci
npm --prefix "$here/mobile" run typecheck
npm --prefix "$here/mobile" test

out=${MUSE_APK_OUT:-$repo/.artifacts/mobile-app/apk}
apk="$out/Muse-$version-release-company.apk"
commit=$(git -C "$repo" rev-parse HEAD)
if [ -f "$apk" ] && [ "$(cat "$apk.commit" 2>/dev/null)" = "$commit" ]; then
  echo "release-apk: reusing $apk, built at this commit"
else
  rm -f "$apk.commit"
  env -u MUSE_ORIGIN -u EXPO_PUBLIC_MUSE_ORIGIN -u EXPO_PUBLIC_MUSE_UPDATE_FEED \
    MUSE_RELEASE_SIGNING=1 MUSE_APK_OUT="$out" sh "$here/scripts/build-apk.sh"
  [ -f "$apk" ] || { echo "release-apk: the build left no $apk" >&2; exit 1; }
  printf '%s\n' "$commit" > "$apk.commit"
fi

cert_file=${MUSE_RELEASE_CERT:-$HOME/.muse-android/release/muse-release.sha256}
cert=$(sed -n 's/^SHA256:[[:space:]]*//p' "$cert_file" | head -n 1)
[ -n "$cert" ] || { echo "release-apk: no SHA256 line in $cert_file" >&2; exit 1; }
publisher="$repo/apps/desktop/scripts/publish-muse-android.mjs"
node "$publisher" --apk "$apk" --version "$version" --cert-sha256 "$cert" --dry-run
if [ "$publish" != 1 ]; then
  echo "release-apk: $apk is built and checked; nothing was uploaded. Publish it with: sh third_party/muse-android/scripts/release-apk.sh $version --publish"
  exit 0
fi

saved="$out/download-before-$version.json"
curl -fsS --max-time 30 -o "$saved" "$feed"
echo "release-apk: saved the live feed ($live) to $saved; to take $version back: node apps/desktop/scripts/publish-muse-android.mjs --restore-feed $saved"
node "$publisher" --apk "$apk" --version "$version" --cert-sha256 "$cert"
body=$(feed_body 'the publish above finished; check the feed by hand before running again') || exit 1
published=$(printf '%s' "$body" | feed_field version)
[ "$published" = "$version" ] || { echo "release-apk: the feed says $published" >&2; exit 1; }
url=$(printf '%s' "$body" | feed_field url)
curl -fsS --max-time 60 -o /dev/null -r 0-0 "$url"
echo "release-apk: Muse Android $version is published and $url downloads it; installed apps that check for updates see it within 4 hours"
