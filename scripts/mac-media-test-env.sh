# Source on macOS before running tests that burn subtitles with real FFmpeg (bash or zsh):
#   . scripts/mac-media-test-env.sh
# Exports FFMPEG_PATH, DSH_FFMPEG_PATH, FFPROBE_PATH, DSH_FFPROBE_PATH and DSH_FONTS_DIR from the installed Desktop app's media
# runtime, which the tests read and never change: MUSE_MEDIA_RUNTIME when set, else
# /Applications/muse-med.app/Contents/Resources/runtime/media.
# Homebrew's ffmpeg has no libass, so it lacks the ass and subtitles filters these tests need: with it they fail with
# "No option name near '….ass…'" or "No such filter: 'ass'" whatever font directory they get. PATH is left as it is.
# The tests follow the installed app: source this again after the app updates or is removed. It checks the directory, both
# executables, the ass and subtitles filters and the two bundled fonts, and exports nothing when one is missing.

_mac_media_test_env() {
  local media="${MUSE_MEDIA_RUNTIME:-/Applications/muse-med.app/Contents/Resources/runtime/media}" name filters
  if [ ! -d "$media" ]; then
    echo "mac-media-test-env: no media runtime at $media; install the Desktop app or set MUSE_MEDIA_RUNTIME" >&2
    return 1
  fi
  for name in ffmpeg ffprobe; do
    if [ ! -x "$media/ffmpeg/bin/$name" ]; then
      echo "mac-media-test-env: $media/ffmpeg/bin/$name is missing or not executable" >&2
      return 1
    fi
  done
  filters=$("$media/ffmpeg/bin/ffmpeg" -hide_banner -filters 2>/dev/null | awk '{print $2}')
  for name in ass subtitles; do
    if ! printf '%s\n' "$filters" | grep -qx "$name"; then
      echo "mac-media-test-env: $media/ffmpeg/bin/ffmpeg has no $name filter" >&2
      return 1
    fi
  done
  for name in NotoSansCJKsc-Regular.otf ZhuqueFangsong-Regular.ttf; do
    if [ ! -f "$media/fonts/$name" ]; then
      echo "mac-media-test-env: $media/fonts/$name is missing" >&2
      return 1
    fi
  done
  export FFMPEG_PATH="$media/ffmpeg/bin/ffmpeg" DSH_FFMPEG_PATH="$media/ffmpeg/bin/ffmpeg"
  export FFPROBE_PATH="$media/ffmpeg/bin/ffprobe" DSH_FFPROBE_PATH="$media/ffmpeg/bin/ffprobe"
  export DSH_FONTS_DIR="$media/fonts"
  echo "mac-media-test-env: FFmpeg, FFprobe and fonts from $media"
}

if [ -n "${ZSH_VERSION:-}" ]; then
  case "${ZSH_EVAL_CONTEXT:-}" in
    *:file*) ;;
    *) echo "mac-media-test-env: source this file (. scripts/mac-media-test-env.sh); running it exports nothing" >&2; exit 2;;
  esac
elif [ -n "${BASH_VERSION:-}" ] && [ "${BASH_SOURCE[0]}" = "$0" ]; then
  echo "mac-media-test-env: source this file (. scripts/mac-media-test-env.sh); running it exports nothing" >&2
  exit 2
fi

if _mac_media_test_env; then
  unset -f _mac_media_test_env
  return 0
fi
unset -f _mac_media_test_env
return 1
