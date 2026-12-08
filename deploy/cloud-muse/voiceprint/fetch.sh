#!/bin/sh
# Fills a kit directory for install.sh, on the Mac: the Linux x86_64 / CPython 3.14 wheels pinned in requirements.txt (from PyPI)
# and the CAM++ speaker model (3D-Speaker, Apache-2.0, as published on the sherpa-onnx release page). Every file is checked
# against SHA256SUMS; a file that does not match stops the script.
#   sh fetch.sh <kit dir>
set -eu
[ $# -eq 1 ] || { echo "usage: sh fetch.sh <kit dir>" >&2; exit 2; }
KIT=$1
HERE=$(cd "$(dirname "$0")" && pwd)
MODEL_URL=https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx
mkdir -p "$KIT"
python3 -m pip download --quiet --disable-pip-version-check --no-deps --only-binary=:all: \
  --platform manylinux_2_28_x86_64 --platform manylinux2014_x86_64 --python-version 3.14 --implementation cp --abi cp314 \
  --require-hashes -r "$HERE/requirements.txt" -d "$KIT"
[ -s "$KIT/campplus_zh_common.onnx" ] || curl -fsSL --max-time 600 -o "$KIT/campplus_zh_common.onnx" "$MODEL_URL"
cd "$KIT"
if command -v sha256sum >/dev/null 2>&1; then
  sha256sum --check --strict "$HERE/SHA256SUMS"
else
  shasum -a 256 -c "$HERE/SHA256SUMS"
fi
echo "kit ready: $(pwd)"
