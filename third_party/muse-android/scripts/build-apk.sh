#!/bin/sh
# Builds the Muse Android APK on this Mac. Without a release keystore the APK is signed with
# Android's debug key: a test build, which a release build cannot update in place.
#
#   sh third_party/muse-android/scripts/build-apk.sh                               company gateway
#   MUSE_ORIGIN=http://127.0.0.1:19611 sh third_party/muse-android/scripts/build-apk.sh   local gateway (scripts/local-gateway.ts)
#
# Needs JDK 17 (JAVA_HOME, default ~/.muse-android/jdk/*) and the Android SDK (ANDROID_HOME,
# default ~/Library/Android/sdk), and `npm ci` in link/ and mobile/. The release keystore is
# named by DSBOT_ANDROID_KEYSTORE and its password variables (plugins/android-release-signing.js);
# whoever holds the key sets them, the script never reads them. Gradle runs with two workers
# and no daemon so a busy Mac stays usable. The APK is copied to $MUSE_APK_OUT
# (default: .artifacts/mobile-app/apk in the repository).
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
repo=$(cd "$here/../.." && pwd)

if [ -z "${JAVA_HOME:-}" ]; then
  JAVA_HOME=$(ls -d "$HOME"/.muse-android/jdk/*/Contents/Home 2>/dev/null | head -n 1)
fi
export JAVA_HOME
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export EXPO_NO_TELEMETRY=1
if [ -n "${MUSE_ORIGIN:-}" ]; then export EXPO_PUBLIC_MUSE_ORIGIN="$MUSE_ORIGIN"; fi
[ -x "$JAVA_HOME/bin/java" ] || { echo "build-apk: no JDK 17 at JAVA_HOME" >&2; exit 1; }
[ -d "$ANDROID_HOME/platforms" ] || { echo "build-apk: no Android SDK at ANDROID_HOME" >&2; exit 1; }

node "$here/scripts/sync-ds-bot.mjs" --check
cd "$here/mobile"
npx expo prebuild -p android --clean --no-install
cd android
# Repository connections from China drop now and then (a TLS handshake cut short); Gradle
# retries each download instead of failing the build. MUSE_GRADLE_PROXY=host:port sends the
# repositories through that HTTP proxy (the same official sources), except Google's, which
# answer fast and steadily without one.
proxy=""
if [ -n "${MUSE_GRADLE_PROXY:-}" ]; then
  host=${MUSE_GRADLE_PROXY%:*}; port=${MUSE_GRADLE_PROXY##*:}
  direct='dl.google.com|*.google.com|*.googleapis.com|localhost|127.0.0.1'
  proxy="-Dhttps.proxyHost=$host -Dhttps.proxyPort=$port -Dhttp.proxyHost=$host -Dhttp.proxyPort=$port -Dhttp.nonProxyHosts=$direct"
fi
# shellcheck disable=SC2086 # $proxy is a list of separate options
./gradlew --no-daemon -Dorg.gradle.workers.max=2 \
  -Dorg.gradle.internal.http.connectionTimeout=60000 -Dorg.gradle.internal.http.socketTimeout=120000 \
  -Dorg.gradle.internal.repository.max.retries=10 -Dorg.gradle.internal.repository.initial.backoff=2000 \
  $proxy assembleRelease

version=$(node -p "require('$here/mobile/package.json').version")
kind=test
if [ -n "${DSBOT_ANDROID_KEYSTORE:-}" ]; then kind=release; fi
target=company
if [ -n "${MUSE_ORIGIN:-}" ]; then target=local; fi
out="${MUSE_APK_OUT:-$repo/.artifacts/mobile-app/apk}"
mkdir -p "$out"
apk="$out/Muse-$version-$kind-$target.apk"
cp app/build/outputs/apk/release/app-release.apk "$apk"
shasum -a 256 "$apk"
