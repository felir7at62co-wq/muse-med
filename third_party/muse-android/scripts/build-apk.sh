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
# whoever holds the key sets them. MUSE_RELEASE_SIGNING=1 sets them from the owner's release key
# on this Mac (.artifacts/mobile-app/正式签名-给主人的步骤.md): the keystore at
# $MUSE_RELEASE_KEYSTORE (default ~/.muse-android/release/muse-release.jks, alias muse) and its
# password from the login keychain item muse-android-release, handed to Gradle in the environment
# only, never printed or written to a file. Gradle runs with two workers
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
export EXPO_NO_DOTENV=1
gateway_origin=${MUSE_ORIGIN:-${EXPO_PUBLIC_MUSE_ORIGIN:-}}
if [ -n "$gateway_origin" ]; then
  export EXPO_PUBLIC_MUSE_ORIGIN="$gateway_origin"
else
  unset EXPO_PUBLIC_MUSE_ORIGIN
fi
if [ "${MUSE_RELEASE_SIGNING:-}" = 1 ]; then
  keystore=${MUSE_RELEASE_KEYSTORE:-$HOME/.muse-android/release/muse-release.jks}
  if [ ! -f "$keystore" ]; then
    echo "build-apk: no release keystore at $keystore" >&2
    exit 1
  fi
  if ! password=$(security find-generic-password -a muse -s muse-android-release -w 2>/dev/null) || [ -z "$password" ]; then
    echo "build-apk: the keychain gave no password for muse-android-release (locked, or not stored yet)" >&2
    exit 1
  fi
  DSBOT_ANDROID_KEYSTORE=$keystore
  DSBOT_ANDROID_KEY_ALIAS=muse
  DSBOT_ANDROID_KEYSTORE_PASSWORD=$password
  export DSBOT_ANDROID_KEYSTORE DSBOT_ANDROID_KEY_ALIAS DSBOT_ANDROID_KEYSTORE_PASSWORD
  unset password
fi
[ -x "$JAVA_HOME/bin/java" ] || { echo "build-apk: no JDK 17 at JAVA_HOME" >&2; exit 1; }
[ -d "$ANDROID_HOME/platforms" ] || { echo "build-apk: no Android SDK at ANDROID_HOME" >&2; exit 1; }

node "$here/scripts/sync-ds-bot.mjs" --check
cd "$here/mobile"
# A retry can keep native build work only after a successful prebuild with these inputs.
native_assets=$(find assets plugins -type f)
native_files=$({ printf '%s\n' app.config.js app.json muse-gateway.json package.json package-lock.json; printf '%s' "$native_assets"; } | LC_ALL=C sort)
native_hashes=$(printf '%s\n' "$native_files" | sed 's#^#third_party/muse-android/mobile/#' |
  git -C "$repo" hash-object --no-filters --stdin-paths)
native_key=$(printf '%s\n' "$gateway_origin" "$native_files" "$native_hashes" | git hash-object --stdin)
prebuild_stamp=android/.muse-prebuild
if [ "${MUSE_SKIP_PREBUILD:-}" != 1 ] || [ ! -f "$prebuild_stamp" ] || [ "$(cat "$prebuild_stamp")" != "$native_key" ]; then
  rm -f "$prebuild_stamp"
  npx expo prebuild -p android --clean --no-install
  printf '%s\n' "$native_key" > "$prebuild_stamp"
fi
cd android
# Repository connections from China drop now and then (a TLS handshake cut short); Gradle
# retries each download instead of failing the build. MUSE_GRADLE_PROXY=host:port sends the
# repositories through that HTTP proxy (the same official sources), except Google's, which
# answer fast and steadily without one.
# The settings go into the generated project's gradle.properties: Gradle forks the build into
# its own process, which does not see -D options given to the wrapper.
# Drop the settings of an earlier run (also one glued to the end of the last line), and start
# on a new line: the generated file does not end with one.
sed -i '' -E \
  -e 's/systemProp\.org\.gradle\.internal\.(http\.(connection|socket)Timeout|repository\.(max\.retries|initial\.backoff))=.*$//' \
  -e 's/systemProp\.(https?\.proxy(Host|Port)|http\.nonProxyHosts)=.*$//' \
  -e '/^$/d' gradle.properties
echo >> gradle.properties
cat >> gradle.properties <<PROPS
systemProp.org.gradle.internal.http.connectionTimeout=60000
systemProp.org.gradle.internal.http.socketTimeout=120000
systemProp.org.gradle.internal.repository.max.retries=10
systemProp.org.gradle.internal.repository.initial.backoff=2000
PROPS
if [ -n "${MUSE_GRADLE_PROXY:-}" ]; then
  host=${MUSE_GRADLE_PROXY%:*}; port=${MUSE_GRADLE_PROXY##*:}
  cat >> gradle.properties <<PROPS
systemProp.https.proxyHost=$host
systemProp.https.proxyPort=$port
systemProp.http.proxyHost=$host
systemProp.http.proxyPort=$port
systemProp.http.nonProxyHosts=dl.google.com|*.google.com|*.googleapis.com|localhost|127.0.0.1
PROPS
fi
./gradlew --no-daemon -Dorg.gradle.workers.max=2 assembleRelease

version=$(node -p 'require(process.argv[1]).version' "$here/mobile/package.json")
kind=test
if [ -n "${DSBOT_ANDROID_KEYSTORE:-}" ]; then kind=release; fi
target=company
if [ -n "$gateway_origin" ]; then target=local; fi
out="${MUSE_APK_OUT:-$repo/.artifacts/mobile-app/apk}"
mkdir -p "$out"
apk="$out/Muse-$version-$kind-$target.apk"
cp app/build/outputs/apk/release/app-release.apk "$apk"
shasum -a 256 "$apk"
