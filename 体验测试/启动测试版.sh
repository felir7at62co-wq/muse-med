#!/bin/zsh
# 从本工作树的 main 构建体验测试用的 Muse Dev。构建和社区插件打包成功后才换版。
# 用法：zsh "/Users/Admin/工作间/aa muse-med dev/体验测试/启动测试版.sh"。有 Bot 在干活时别跑。
setopt no_unset pipe_fail
export PATH="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

repo=${0:A:h:h}
dev="$repo/apps/desktop/.desktop-build/development"
electron="$dev/Muse Dev.app/Contents/MacOS/Electron"
out="$repo/体验测试/已测"
receipt="$out/测试版.txt"
log="$HOME/Library/Logs/muse-体验测试-测试版.log"
heavy="$HOME/.local/bin/muse-heavy"
cd "$repo" && mkdir -p "$out" "$HOME/Library/Logs" || exit 1

when() { TZ=Asia/Shanghai date '+%m-%d %H:%M'; }
write_receipt() {
  print -rl -- "$@" > "$receipt.tmp" && mv -f "$receipt.tmp" "$receipt" || exit 1
}

zmodload zsh/system || exit 1
: >> "$out/.启动测试版.lock" || exit 1
if ! LC_ALL=en_US.UTF-8 zsystem flock -t 0 -f lock_fd "$out/.启动测试版.lock" 2>> "$log"; then
  echo "未取得启动锁。已有启动器在排队、构建或换版时，等它写好测试版记录。"
  exit 1
fi

revision=$(git rev-parse --verify refs/heads/main) || exit 1
sha=$(git rev-parse --short=10 "$revision") || exit 1
at_revision() {
  [[ "$(git symbolic-ref -q HEAD)" == refs/heads/main && "$(git rev-parse HEAD)" == "$revision" ]] &&
    git diff --quiet HEAD --
}
if ! at_revision; then
  echo "工作树需要在 main，且已跟踪文件与提交一致，才能构建测试版。"
  exit 1
fi

# macOS ps 在 C locale 下会转义中文路径。定时任务也必须能按完整路径认出进程。
is_test_app() {
  [[ "$1" == <-> && "$(LC_ALL=en_US.UTF-8 ps -ww -p "$1" -o comm= 2>/dev/null)" == "$electron" ]]
}
test_app_pids() {
  LC_ALL=en_US.UTF-8 ps -axww -o pid=,comm= | awk -v exe="$electron" '{
    pid = $1
    sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "")
    if ($0 == exe) print pid
  }'
}
renderer_pid() { lsof -nP -t -i4TCP:9222 -sTCP:LISTEN 2>/dev/null; }

instance_record() {
  local app_pid=$1 started
  is_test_app "$app_pid" || return 1
  started=$(LC_ALL=C TZ=UTC ps -p "$app_pid" -o lstart=) || return 1
  print -r -- "实例 $app_pid $started"
}

# 同一路径也可能被手动重开。只保留仍由上次确认的进程提供的版本号。
current=$(head -n 1 "$receipt" 2>/dev/null)
instance=$(sed -n '3p' "$receipt" 2>/dev/null)
write_status() {
  if [[ "$current" == main\ * && -n "$instance" && "$(instance_record "$(renderer_pid)")" == "$instance" ]]; then
    write_receipt "$current" "$1" "$instance"
  else
    current="（尚未确认正在运行的测试版）"
    write_receipt "$current" "$1"
  fi
}
stop_with_status() {
  local message="$1：main $sha，$(when)；看 $log"
  write_status "$message"
  print -r -- "$message" | tee -a "$log"
  exit 1
}
write_status "下一版构建中：main $sha，$(when) 开始"
echo "$(when) 构建：main $sha，记录在 $log"

build() {
  echo "===== $(when) main $sha 构建"
  local -a build_command=(zsh -c '
    pnpm install --frozen-lockfile &&
    pnpm run build:artifacts &&
    pnpm --dir apps/desktop run build &&
    pnpm --dir third_party/plugins/toolchain run build --out "$1" &&
    pnpm --dir third_party/plugins/toolchain exec node ../build-downloads.mjs --out "$1"
  ' ux-test-build "$dev/community-plugins")
  if [[ -x "$heavy" ]]; then
    MUSE_HEAVY_SLOTS=2 "$heavy" ux-test-build "${build_command[@]}"
  else
    "${build_command[@]}"
  fi
}
# 插件测试含受机器负载影响的性能项，失败后在同一提交上再试一次。
if ! { build || { at_revision && build; }; } >> "$log" 2>&1; then
  stop_with_status "构建失败"
fi
at_revision || stop_with_status "构建期间 main 或已跟踪文件发生变化"

listeners=$(lsof -nP -t -iTCP:9222 -sTCP:LISTEN 2>/dev/null)
for listener in ${(f)listeners}; do
  is_test_app "$listener" || stop_with_status "端口 9222 被其他进程占用"
done
old_pids=$(test_app_pids) || stop_with_status "无法读取测试版进程"
current="（尚未确认正在运行的测试版）"
write_receipt "$current" "正在换版：main $sha，$(when)"
for app_pid in ${(f)old_pids}; do
  is_test_app "$app_pid" && kill -TERM "$app_pid"
done
if [[ -n "$old_pids" ]]; then
  for i in {1..40}; do
    remaining=$(test_app_pids) || stop_with_status "无法复核测试版进程"
    [[ -z "$remaining" ]] && break
    sleep 1
  done
  for app_pid in ${(f)old_pids}; do
    if is_test_app "$app_pid"; then
      kill -KILL "$app_pid"
      sleep 1
    fi
  done
fi
remaining=$(test_app_pids) || stop_with_status "无法复核测试版进程"
[[ -z "$remaining" ]] || stop_with_status "旧测试版没有退出"
if lsof -nP -t -iTCP:9222 -sTCP:LISTEN >/dev/null 2>&1; then
  stop_with_status "端口 9222 仍被占用"
fi
at_revision || stop_with_status "换版期间 main 或已跟踪文件发生变化"

echo "===== $(when) main $sha 打开" >> "$log"
# 开发版默认启动就自动开一个 DevTools 窗口，测试实例不要：自动化按应用选主窗口时会选到它。
DSH_DESKTOP_MAIN_INSPECT_PORT=9329 DSH_DESKTOP_HOST_INSPECT_PORT=9330 DSH_DESKTOP_RENDERER_DEBUG_PORT=9222 DSH_DESKTOP_OPEN_DEVTOOLS=0 nohup pnpm muse:desktop:start >> "$log" 2>&1 &
launch_pid=$!
disown

launched_test_app() {
  local app_pid=$1 parent_pid
  is_test_app "$app_pid" || return 1
  while [[ "$app_pid" != "$launch_pid" ]]; do
    parent_pid=$(ps -p "$app_pid" -o ppid=) || return 1
    app_pid=${parent_pid//[[:space:]]/}
    [[ "$app_pid" == <-> && "$app_pid" -gt 1 ]] || return 1
  done
}
page_ready() {
  curl --noproxy '*' -fsS -m 3 http://127.0.0.1:9222/json 2>/dev/null | node -e '
    const targets = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
    process.exitCode = Array.isArray(targets) && targets.some(target =>
      target?.type === "page" && typeof target.url === "string" && target.url.startsWith("dsh-app://app/")
    ) ? 0 : 1
  ' 2>/dev/null
}
for i in {1..120}; do
  listener=$(renderer_pid)
  if launched_test_app "$listener" && page_ready && [[ "$(renderer_pid)" == "$listener" ]] && launched_test_app "$listener"; then
    at_revision || stop_with_status "打开期间 main 或已跟踪文件发生变化"
    instance=$(instance_record "$listener") || stop_with_status "测试版已退出"
    write_receipt "main $sha" "打开于 $(when)（北京）" "$instance"
    echo "$(when) 好了：Muse Dev 已打开，main $sha"
    exit 0
  fi
  kill -0 "$launch_pid" 2>/dev/null || break
  sleep 5
done
stop_with_status "未确认本次启动的 Muse Dev 已就绪"
