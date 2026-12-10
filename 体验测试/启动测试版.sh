#!/bin/zsh
# 开或重开体验测试用的 Muse Dev（主人和 Codex 共用）。main 有产品改动才构建，构建在单独的检出里做，main 移动不影响构建。
# 用法：双击 体验测试/打开测试版.command，或 zsh "/Users/Admin/工作间/aa muse-med dev/体验测试/启动测试版.sh"。
# 换版时请旧版正常退出：有任务在跑，Muse 会先问；旧版没退出就不换，从不强杀。
setopt no_unset pipe_fail
export PATH="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

repo=${0:A:h:h}
scripts=${0:A:h}
state="$HOME/.muse-dev/test-app"
tree="$state/checkout"
built_file="$state/built"
# 账号、会话和 Bot 一直放在主仓库的开发目录里，和 muse-med.app 的数据分开；构建检出只放代码和构建产物。
data="$repo/apps/desktop/.desktop-build/development"
dev="$tree/apps/desktop/.desktop-build/development"
bundle="$dev/Muse Dev.app"
electron="$bundle/Contents/MacOS/Electron"
legacy_electron="$data/Muse Dev.app/Contents/MacOS/Electron"
out="$scripts/已测"
receipt="$out/测试版.txt"
log="$HOME/Library/Logs/muse-体验测试-测试版.log"
heavy="$HOME/.local/bin/muse-heavy"
quit_wait=90

when() { TZ=Asia/Shanghai date '+%m-%d %H:%M'; }
write_receipt() {
  print -rl -- "$@" > "$receipt.tmp" && mv -f "$receipt.tmp" "$receipt" || exit 1
}

# macOS ps 在 C locale 下会转义中文路径。定时任务也必须能按完整路径认出进程。
process_path() { LC_ALL=en_US.UTF-8 ps -ww -p "$1" -o comm= 2>/dev/null; }
is_tree_app() { [[ "$1" == <-> && "$(process_path "$1")" == "$electron" ]]; }
# 本工作树以前直接构建的测试版也算旧版。
is_test_app() {
  [[ "$1" == <-> ]] || return 1
  local exe=$(process_path "$1")
  [[ "$exe" == "$electron" || "$exe" == "$legacy_electron" ]]
}
test_app_pids() {
  LC_ALL=en_US.UTF-8 ps -axww -o pid=,comm= | awk -v exe="$electron" -v old="$legacy_electron" '{
    pid = $1
    sub(/^[[:space:]]*[0-9]+[[:space:]]+/, "")
    if ($0 == exe || $0 == old) print pid
  }'
}
renderer_pid() { lsof -nP -t -i4TCP:9222 -sTCP:LISTEN 2>/dev/null; }

instance_record() {
  local app_pid=$1 started
  is_test_app "$app_pid" || return 1
  started=$(LC_ALL=C TZ=UTC ps -p "$app_pid" -o lstart=) || return 1
  print -r -- "实例 $app_pid $started"
}

tree_at() {
  [[ "$(git -C "$tree" rev-parse HEAD 2>/dev/null)" == "$1" ]] && git -C "$tree" diff --quiet HEAD --
}

launcher_main() {
  cd "$repo" && mkdir -p "$out" "$state" "$HOME/Library/Logs" || exit 1
  zmodload zsh/system || exit 1
  : >> "$out/.启动测试版.lock" || exit 1
  if ! LC_ALL=en_US.UTF-8 zsystem flock -t 0 -f lock_fd "$out/.启动测试版.lock" 2>> "$log"; then
    echo "另一个启动器正在构建或换版，等它写好 $receipt 再看。"
    exit 1
  fi

  revision=$(git rev-parse --verify 'refs/heads/main^{commit}') || exit 1
  sha=$(git rev-parse --short=10 "$revision") || exit 1

  # 同一路径也可能被手动重开。只保留仍由上次确认的进程提供的版本号。
  current=$(head -n 1 "$receipt" 2>/dev/null)
  instance=$(sed -n '3p' "$receipt" 2>/dev/null)
  confirmed() { [[ "$current" == main\ * && -n "$instance" && "$(instance_record "$(renderer_pid)")" == "$instance" ]]; }
  write_status() {
    if confirmed; then
      write_receipt "$current" "$1" "$instance"
    else
      current="（尚未确认正在运行的测试版）"
      write_receipt "$current" "$1"
    fi
  }
  stop_with_status() {
    local message="$1；看 $log"
    write_status "$message（$(when)）"
    print -r -- "$(when) $message" | tee -a "$log"
    exit 1
  }

  # 构建好的提交还在检出里、检出没被改过，而且它和 main 之间没有产品改动，就不用再构建。
  built=$(head -n 1 "$built_file" 2>/dev/null)
  rebuild=1
  if [[ -n "$built" ]] && tree_at "$built"; then
    if [[ "$built" == "$revision" ]]; then
      rebuild=0
    elif changes=$(zsh "$scripts/检查测试版更新.sh" "$built" 2>> "$log") && [[ -z "$changes" ]]; then
      rebuild=0
    fi
  fi

  if (( rebuild )); then
    write_status "下一版构建中：main $sha，$(when) 开始"
    print -r -- "$(when) 构建 main $sha，大约 10–40 分钟，期间旧版照常用。记录在 $log"
    prepare_tree || stop_with_status "准备构建检出失败：main $sha"
    # 插件测试含受机器负载影响的性能项，失败后在同一提交上再试一次。
    if ! { build || { tree_at "$revision" && build; }; } >> "$log" 2>&1; then
      stop_with_status "构建失败：main $sha"
    fi
    tree_at "$revision" || stop_with_status "构建期间构建检出被改动：main $sha"
    print -r -- "$revision" > "$built_file.tmp" && mv -f "$built_file.tmp" "$built_file" || exit 1
    built=$revision
  fi
  bsha=$(git rev-parse --short=10 "$built") || exit 1
  (( rebuild )) || print -r -- "$(when) 已是最新：构建好的 main $bsha，main $sha 没有新的产品改动。"

  # 这次没有重建，正在运行的就是这一版：只把窗口叫到前面。
  if (( ! rebuild )) && [[ "$current" == "main $bsha" ]] && confirmed && is_tree_app "$(renderer_pid)"; then
    open "$bundle" || stop_with_status "Muse Dev 在运行，但没能叫到前面"
    print -r -- "$(when) 好了：Muse Dev 已在运行，main $bsha，已叫到前面。"
    exit 0
  fi

  listeners=$(lsof -nP -t -iTCP:9222 -sTCP:LISTEN 2>/dev/null)
  for listener in ${(f)listeners}; do
    is_test_app "$listener" || stop_with_status "端口 9222 被其他进程占用，没换版"
  done
  old_pids=$(test_app_pids) || stop_with_status "无法读取测试版进程"
  if [[ -n "$old_pids" ]]; then
    write_status "正在换版：请旧版退出，换上 main $bsha，$(when)"
    print -r -- "$(when) 正在请旧版 Muse Dev 退出。有任务在跑时 Muse 会先问你；选不退出就不换版。"
    for app_pid in ${(f)old_pids}; do
      is_test_app "$app_pid" && kill -TERM "$app_pid"
    done
    for i in {1..$quit_wait}; do
      remaining=$(test_app_pids) || stop_with_status "无法复核测试版进程"
      [[ -z "$remaining" ]] && break
      sleep 1
    done
    [[ -z "$remaining" ]] ||
      stop_with_status "旧版没有退出（有任务在跑，或在提示里选了不退出），没换版。main $bsha 已构建好，任务跑完后再开一次就直接换上"
  fi
  if lsof -nP -t -iTCP:9222 -sTCP:LISTEN >/dev/null 2>&1; then
    stop_with_status "端口 9222 仍被占用，没换版"
  fi
  tree_at "$built" || stop_with_status "换版期间构建检出被改动"

  current="（尚未确认正在运行的测试版）"
  write_receipt "$current" "正在打开：main $bsha，$(when)"
  echo "===== $(when) main $bsha 打开" >> "$log"
  cd "$tree" || stop_with_status "构建检出不见了"
  # 数据目录写明，登录 shell 里的 DSH_HOME/MUSE_HOME 也不会把测试版指到 muse-med.app 的数据。
  # 开发版默认启动就自动开一个 DevTools 窗口，测试实例不要：自动化按应用选主窗口时会选到它。
  DSH_HOME="$data/home" MUSE_HOME="$data/home" DSH_DESKTOP_USER_DATA_DIR="$data/electron-user-data" \
    DSH_DESKTOP_MAIN_INSPECT_PORT=9329 DSH_DESKTOP_HOST_INSPECT_PORT=9330 DSH_DESKTOP_RENDERER_DEBUG_PORT=9222 \
    DSH_DESKTOP_OPEN_DEVTOOLS=0 nohup pnpm muse:desktop:start >> "$log" 2>&1 &
  launch_pid=$!
  disown
  cd "$repo" || exit 1

  launched_test_app() {
    local app_pid=$1 parent_pid
    is_tree_app "$app_pid" || return 1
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
      tree_at "$built" || stop_with_status "打开期间构建检出被改动"
      instance=$(instance_record "$listener") || stop_with_status "测试版已退出"
      write_receipt "main $bsha" "打开于 $(when)（北京）" "$instance"
      print -r -- "$(when) 好了：Muse Dev 已打开，main $bsha。"
      exit 0
    fi
    kill -0 "$launch_pid" 2>/dev/null || break
    sleep 5
  done
  stop_with_status "未确认本次启动的 Muse Dev 已就绪：main $bsha"
}

prepare_tree() {
  # 检出一改，上一次的构建就不算数，构建失败后下次会重建。
  rm -f "$built_file"
  if [[ -e "$tree/.git" ]]; then
    git -C "$tree" checkout -q --detach --force "$revision"
    return
  fi
  git worktree add -q --detach "$tree" "$revision" || return 1
  # 下载缓存从主仓库克隆过来（APFS 克隆不占空间），省得重新下载运行时。
  local cache="$repo/apps/desktop/.desktop-build/downloads"
  if [[ -d "$cache" ]]; then
    mkdir -p "$tree/apps/desktop/.desktop-build" && cp -cR "$cache" "$tree/apps/desktop/.desktop-build/downloads" ||
      echo "下载缓存没克隆过来，构建时会重新下载" >> "$log"
  fi
}

build() {
  echo "===== $(when) main $sha 构建：$tree"
  # pnpm install 不下载 Electron 本体；新检出要单独装一次，已装好时这一步马上返回。
  local -a build_command=(zsh -c '
    cd "$1" &&
    pnpm install --frozen-lockfile &&
    ELECTRON_GET_USE_PROXY=1 pnpm --filter @deepseek-ai/dsh-desktop exec install-electron &&
    pnpm run build:artifacts &&
    pnpm --dir apps/desktop run build &&
    pnpm --dir third_party/plugins/toolchain run build --out "$2" &&
    pnpm --dir third_party/plugins/toolchain exec node ../build-downloads.mjs --out "$2"
  ' ux-test-build "$tree" "$dev/community-plugins")
  if [[ -x "$heavy" ]]; then
    MUSE_HEAVY_SLOTS=2 "$heavy" ux-test-build "${build_command[@]}"
  else
    "${build_command[@]}"
  fi
}

# 整个流程在函数里，读完整个文件才开始跑；合并车中途更新本文件不会让正在跑的启动器读到半截新内容。
launcher_main "$@"
exit 1
