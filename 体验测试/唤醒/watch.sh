#!/bin/bash
# 体验测试唤醒：launchd 每分钟跑一次。main 上的 体验测试/待测/ 有新增或改动的 T-*.md，就叫醒 Codex 一次。
#
# 叫醒谁，由主人自己建的文件决定（脚本只读这两个文件，不打印、不记录它们的内容）：
#   ~/.config/muse-体验测试/codex-thread  一行：Codex 会话的名字或 id。用本机 codex queue 给它发一条消息。
#   ~/.config/muse-体验测试/webhook-url   一行：Codex 里建的 webhook 地址。POST 一次。
#   两个都有时用 webhook。可选 ~/.config/muse-体验测试/webhook-header：一行请求头（比如要带口令时）。
#
# 用法：watch.sh         看有没有变化，有就叫醒（launchd 每分钟这样跑）
#       watch.sh --now   不管有没有变化，马上叫醒一次（装好后试一下用）
set -u
umask 077

REPO="${MUSE_UX_REPO:-/Users/Admin/工作间/aa muse-med dev}"
CONF="${MUSE_UX_CONF:-$HOME/.config/muse-体验测试}"
CODEX="${MUSE_UX_CODEX:-/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex}"
WATCHED="体验测试/待测"
PROMPT_FILE="$REPO/体验测试/给Codex的提示词.md"
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"

say() { printf '%s %s\n' "$(TZ=Asia/Shanghai date '+%m-%d %H:%M:%S')" "$*"; }

# 同一个错误只记一次，日志不会每分钟长一行。
fail() {
  if [ "$(cat "$CONF/last-error" 2>/dev/null)" != "$1" ]; then
    say "没叫醒：$1"
    printf '%s\n' "$1" > "$CONF/last-error"
  fi
  exit 1
}

mkdir -p "$CONF" && chmod 700 "$CONF" || exit 1

# 手动 --now 和 launchd 撞在一起时，只跑一个。
LOCK="$CONF/.lock"
if ! mkdir "$LOCK" 2>/dev/null; then
  [ -n "$(find "$LOCK" -maxdepth 0 -mmin +10 2>/dev/null)" ] || exit 0
  rmdir "$LOCK" 2>/dev/null; mkdir "$LOCK" 2>/dev/null || exit 0
fi
TMP=$(mktemp -d "${TMPDIR:-/tmp}/muse-ux-test.XXXXXX") || exit 1
trap 'rmdir "$LOCK" 2>/dev/null; rm -rf "$TMP"' EXIT

mode=watch
[ "${1:-}" = "--now" ] && mode=now

# 读 main 上的待测清单（每份一行：内容指纹 路径），不看工作区，别的线正在改的东西不算。
listing=$(git -c core.quotePath=false -C "$REPO" ls-tree -r refs/heads/main -- "$WATCHED/" 2>/dev/null) \
  || fail "读不到 $REPO 的 main"
printf '%s\n' "$listing" \
  | awk -F'\t' '$2 ~ /\/T-[^\/]*\.md$/ { split($1, m, " "); print m[3] " " $2 }' \
  | LC_ALL=C sort > "$TMP/now"

SEEN="$CONF/seen"
if [ ! -f "$SEEN" ] && [ "$mode" = watch ]; then
  cp "$TMP/now" "$SEEN"
  say "第一次运行：记下现在的 $(grep -c . "$TMP/now") 份待测，这次不叫醒。要马上叫醒，跑 watch.sh --now"
  exit 0
fi
touch "$SEEN"

names=$(LC_ALL=C comm -13 "$SEEN" "$TMP/now" \
  | sed -e 's#^[^ ]* ##' -e 's#.*/##' -e 's#\.md$##' \
  | LC_ALL=C sort \
  | awk 'NF { if (n++) printf "、"; printf "%s", $0 } END { if (n) print "" }')

if [ -z "$names" ]; then
  if [ "$mode" = watch ]; then
    cp "$TMP/now" "$SEEN"   # 只有删掉的：记下就行，不叫醒
    exit 0
  fi
fi

head=$(git -C "$REPO" rev-parse --short=10 refs/heads/main 2>/dev/null)
if [ -n "$names" ]; then
  message="体验测试有新的待测或改动：${names}（main ${head}）。请先读 ${PROMPT_FILE}，按它做一轮。"
else
  names="手动叫醒"
  message="体验测试：手动叫醒（main ${head}）。请先读 ${PROMPT_FILE}，按它把还没测的做一轮。"
fi

json_text() { printf '%s' "$1" | tr -d '\000-\037' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }
curl_text() { printf '%s' "$1" | tr -d '\r\n' | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

if [ -f "$CONF/webhook-url" ]; then
  url=$(head -n 1 "$CONF/webhook-url" | tr -d '\r\n ')
  case "$url" in https://* | http://127.0.0.1[:/]* | http://localhost[:/]*) ;; *) fail "webhook-url 第一行不是 https:// 开头" ;; esac
  printf '{"source":"muse-体验测试","changed":"%s","main":"%s","message":"%s"}' \
    "$(json_text "$names")" "$head" "$(json_text "$message")" > "$TMP/body.json"
  # 地址和请求头经标准输入交给 curl，不出现在进程列表里；curl 的报错丢掉，日志里不会有地址。
  {
    printf 'url = "%s"\n' "$(curl_text "$url")"
    if [ -f "$CONF/webhook-header" ]; then
      printf 'header = "%s"\n' "$(curl_text "$(head -n 1 "$CONF/webhook-header")")"
    fi
  } > "$TMP/curl.conf"
  code=$(curl -sS -K "$TMP/curl.conf" -X POST -H 'Content-Type: application/json' \
    --data-binary @"$TMP/body.json" -o /dev/null -w '%{http_code}' -m 20 2>/dev/null)
  rm -f "$TMP/curl.conf"
  case "$code" in 2??) ;; *) fail "webhook 回了 ${code:-无应答}" ;; esac
  how=webhook
elif [ -f "$CONF/codex-thread" ]; then
  thread=$(head -n 1 "$CONF/codex-thread" | tr -d '\r\n')
  [ -n "$thread" ] || fail "codex-thread 是空的"
  [ -x "$CODEX" ] || CODEX=$(command -v codex) || fail "找不到 codex 命令"
  "$CODEX" queue --thread "$thread" --message "$message" > "$TMP/out" 2>/dev/null &
  pid=$!
  ( sleep 60; kill "$pid" 2>/dev/null ) &
  killer=$!
  wait "$pid"; rc=$?
  kill "$killer" 2>/dev/null
  grep -q 'Queued message' "$TMP/out" || fail "codex queue 没有确认（退出码 $rc）"
  how="Codex 会话"
else
  fail "还没告诉它叫醒谁：建 $CONF/codex-thread 或 $CONF/webhook-url"
fi

cp "$TMP/now" "$SEEN"
rm -f "$CONF/last-error"
say "已叫醒（$how）：$names"
