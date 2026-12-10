#!/bin/sh
# Build the x86-64 Linux SDK playback helper from the upstream source subset inside a linux/amd64 container.
#
# Usage: build-sdk-playback-linux.sh <upstream-checkout> <output-directory>
#
# <upstream-checkout> is a jackotom/hongguo-drama clone at the "revision" in this plugin's SOURCE.json. The build copies
# the same inputs and pins the same Python packages and PyInstaller options as upstream's
# scripts/build-sdk-playback-mac.sh, which builds only macOS. The output directory receives
# linux-x64/hongguo-sdk-playback, linux-x64/pip-freeze.txt and linux-x64/BUILD-INFO.txt (upstream revision, image
# digest, SHA-256). PyInstaller output is not byte-reproducible, so each build has its own SHA-256; record it where the
# helper is deployed. SDK_PLAYBACK_IMAGE overrides the build image.
set -eu
if [ "$#" -ne 2 ]; then
    printf '%s\n' "usage: $0 <upstream-checkout> <output-directory>" >&2
    exit 2
fi
PLUGIN="$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)"
UPSTREAM="$(CDPATH= cd -- "$1" && pwd)"
mkdir -p "$2"
OUT="$(CDPATH= cd -- "$2" && pwd)"
IMAGE="${SDK_PLAYBACK_IMAGE:-python:3.11-slim-bookworm}"
REVISION="$(node -p "require(process.argv[1]).revision" "$PLUGIN/SOURCE.json")"
ACTUAL="$(git -C "$UPSTREAM" rev-parse HEAD)"
if [ "$ACTUAL" != "$REVISION" ]; then
    printf '%s\n' "upstream checkout is at $ACTUAL; check out $REVISION from SOURCE.json first" >&2
    exit 1
fi
if [ -n "$(git -C "$UPSTREAM" status --porcelain -- scripts/sdk-playback)" ]; then
    printf '%s\n' "scripts/sdk-playback in the upstream checkout has local changes" >&2
    exit 1
fi
docker pull --quiet --platform linux/amd64 "$IMAGE" >/dev/null
DIGEST="$(docker image inspect --format '{{index .RepoDigests 0}}' "$IMAGE")"
docker run --rm --platform linux/amd64 \
    -v "$UPSTREAM/scripts/sdk-playback:/src:ro" -v "$OUT:/out" "$DIGEST" sh -euc '
        apt-get update -qq
        apt-get install -y -qq --no-install-recommends binutils >/dev/null
        mkdir -p /build /out/linux-x64
        cp -R /src/vendor/phone_account /build/phone_account
        cp /src/resolve_cli.py /build/resolve_cli.py
        python -m venv /venv
        /venv/bin/pip install --quiet pyinstaller==6.22.3 unicorn==2.1.4 requests==2.34.2 pycryptodome==4.6.0
        cd /build
        /venv/bin/pyinstaller --noconfirm --clean --onefile --name hongguo-sdk-playback \
            --collect-all unicorn --collect-all Crypto --paths /build/phone_account \
            --add-data /build/phone_account/vendor:vendor \
            --add-data /build/phone_account/medusa_wire_tables.json:. /build/resolve_cli.py
        install -m 755 dist/hongguo-sdk-playback /out/linux-x64/hongguo-sdk-playback
        /venv/bin/pip freeze > /out/linux-x64/pip-freeze.txt
        chown -R "$(stat -c %u:%g /out)" /out/linux-x64'
if command -v sha256sum >/dev/null; then SUM='sha256sum'; else SUM='shasum -a 256'; fi
SHA="$(cd "$OUT/linux-x64" && $SUM hongguo-sdk-playback | cut -d' ' -f1)"
printf 'upstream: https://github.com/jackotom/hongguo-drama %s\nimage: %s\nsha256: %s\n' "$REVISION" "$DIGEST" "$SHA" \
    > "$OUT/linux-x64/BUILD-INFO.txt"
cat "$OUT/linux-x64/BUILD-INFO.txt"
