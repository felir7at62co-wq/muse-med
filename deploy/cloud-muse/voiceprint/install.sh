#!/bin/sh
# Installs the environment of team/voiceprint_match.py on the cloud server, as root, from a kit directory that fetch.sh filled on
# the Mac; the server downloads nothing. The wheels in requirements.txt go into <home>/lib with pip --target (the system Python
# and its packages are not touched) and the CAM++ model into <home>/models. Everything is built in <home>.new.*, checked by
# loading the model and computing one embedding, and only then moved into place; an existing <home> is kept as
# <home>.old-<time> for rollback (move it back, or delete it once the new one works).
#   sh install.sh <kit dir> [home, default /opt/muse-voiceprint]
set -eu
[ $# -ge 1 ] || { echo "usage: sh install.sh <kit dir> [home]" >&2; exit 2; }
[ "$(id -u)" = 0 ] || { echo "install.sh: run as root" >&2; exit 1; }
KIT=$(cd "$1" && pwd)
DEST=${2:-/opt/muse-voiceprint}
HERE=$(cd "$(dirname "$0")" && pwd)
(cd "$KIT" && sha256sum --check --strict "$HERE/SHA256SUMS")
STAGE=$(mktemp -d "$DEST.new.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT
python3 -m pip install --quiet --disable-pip-version-check --no-index --find-links "$KIT" --require-hashes --only-binary=:all: \
  --no-compile --target "$STAGE/lib" -r "$HERE/requirements.txt"
mkdir "$STAGE/models"
cp "$KIT/campplus_zh_common.onnx" "$STAGE/models/campplus_zh_common.onnx"
chmod -R u=rwX,go=rX "$STAGE"
python3 -I - "$STAGE" <<'EOF'
import sys
home = sys.argv[1]
sys.path.insert(0, home + "/lib")
import numpy as np
import sherpa_onnx
config = sherpa_onnx.SpeakerEmbeddingExtractorConfig(model=home + "/models/campplus_zh_common.onnx", num_threads=1, provider="cpu")
extractor = sherpa_onnx.SpeakerEmbeddingExtractor(config)
stream = extractor.create_stream()
stream.accept_waveform(16000, (np.random.default_rng(0).standard_normal(32000) * 0.05).astype(np.float32))
stream.input_finished()
vector = extractor.compute(stream)
assert len(vector) == extractor.dim == 192, (len(vector), extractor.dim)
print("voiceprint check ok: one embedding of", len(vector), "numbers")
EOF
if [ -e "$DEST" ]; then
  OLD="$DEST.old-$(date +%Y%m%d%H%M%S)"
  mv "$DEST" "$OLD"
  echo "kept the previous environment as $OLD"
fi
mv "$STAGE" "$DEST"
trap - EXIT
echo "installed $DEST ($(du -sh "$DEST" | cut -f1))"
