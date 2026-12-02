#!/bin/zsh
# 开（或重开）体验测试用的 Muse Dev：主仓库 main 最新的代码，先构建再打开，用这台 Mac 上已经登录的账号。
# 用法：zsh "/Users/Admin/工作间/aa muse-med dev/体验测试/启动测试版.sh"
# 构建套在 muse-heavy 里跑（整台 Mac 同时最多 2 个重活，其余排队），要 10–40 分钟；构建时旧的测试版照常可测。
# 构建好了才关旧的、开新的；跑完把提交号写进 体验测试/已测/测试版.txt。有 Bot 在干活时别跑。
setopt no_unset pipe_fail
export PATH="$HOME/.local/bin:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

repo="/Users/Admin/工作间/aa muse-med dev"
dev="$repo/apps/desktop/.desktop-build/development"
out="$repo/体验测试/已测"
log="$HOME/Library/Logs/muse-体验测试-测试版.log"
heavy="$HOME/.local/bin/muse-heavy"
mkdir -p "$out" "$HOME/Library/Logs"
cd "$repo" || exit 1

when() { TZ=Asia/Shanghai date '+%m-%d %H:%M'; }

branch=$(git rev-parse --abbrev-ref HEAD)
if [[ "$branch" != main ]]; then
  echo "主仓库现在不在 main 上（在 $branch），不开。"
  exit 1
fi
sha=$(git rev-parse --short=10 refs/heads/main)
if [[ "$(git rev-parse HEAD)" != "$(git rev-parse refs/heads/main)" ]]; then
  echo "主仓库的工作区不是 main 的最新提交，不开。"
  exit 1
fi

# 第一行留给正开着的那一版；构建中只加一行。
current=$(head -n 1 "$out/测试版.txt" 2>/dev/null)
[[ "$current" == main\ * ]] || current="（现在没有开着的测试版）"
printf '%s\n下一版构建中：main %s，%s 开始\n' "$current" "$sha" "$(when)" > "$out/测试版.txt"
echo "$(when) 构建：main $sha，记录在 $log"

build_cmd="cd ${(q)repo} && pnpm install --frozen-lockfile && pnpm run build:artifacts && pnpm --dir apps/desktop run build && pnpm --dir third_party/plugins/toolchain run build --out ${(q)dev}/community-plugins && pnpm --dir third_party/plugins/toolchain exec node ../build-downloads.mjs --out ${(q)dev}/community-plugins"
build() {
  echo "===== $(when) main $sha 构建"
  if [[ -x "$heavy" ]]; then "$heavy" ux-test-build zsh -lc "$build_cmd"; else zsh -lc "$build_cmd"; fi
}
# 插件要经 pnpm 打包（build.mjs 认 npm_execpath）。插件测试里有按机器速度算的性能项，负载高时偶尔超线，所以失败了再试一次（只在这里重试，合并检查里不重试）。
if ! { build || build; } >> "$log" 2>&1; then
  printf '%s\n构建失败：main %s，%s；看 %s\n' "$current" "$sha" "$(when)" "$log" > "$out/测试版.txt"
  echo "$(when) 构建失败，旧的测试版没动。看 $log"
  exit 1
fi

# 构建好了：关旧的。旧实例有时收到退出信号也不退（12-02 遇到过），那就强制关掉；新实例要用同一个端口。
pkill -TERM -f "Muse Dev.app/Contents/MacOS/Electron" 2>/dev/null
pkill -TERM -f "scripts/dev.ts" 2>/dev/null
for i in {1..40}; do
  if ! pgrep -f "Muse Dev.app" >/dev/null && ! lsof -nP -iTCP:9222 -sTCP:LISTEN >/dev/null 2>&1; then break; fi
  sleep 1
done
if pgrep -f "Muse Dev.app/Contents/MacOS/Electron" >/dev/null; then
  pkill -KILL -f "Muse Dev.app/Contents/MacOS/Electron" 2>/dev/null
  sleep 3
fi
if lsof -nP -iTCP:9222 -sTCP:LISTEN >/dev/null 2>&1; then
  printf '旧测试版关不掉：端口 9222 还被占着，main %s，%s\n' "$sha" "$(when)" > "$out/测试版.txt"
  echo "旧的 Muse Dev 关不掉（端口 9222 还被占着），没有开新的。"
  exit 1
fi

# 开新的：不再构建，不占重活名额。
echo "===== $(when) main $sha 打开" >> "$log"
DSH_DESKTOP_MAIN_INSPECT_PORT=9329 DSH_DESKTOP_HOST_INSPECT_PORT=9330 nohup pnpm muse:desktop:start >> "$log" 2>&1 &
pid=$!
disown

for i in {1..120}; do
  if curl -s -m 3 http://127.0.0.1:9222/json 2>/dev/null | grep -q dsh-app; then
    printf 'main %s\n打开于 %s（北京）\n' "$sha" "$(when)" > "$out/测试版.txt"
    echo "$(when) 好了：Muse Dev 已打开，main $sha"
    exit 0
  fi
  kill -0 "$pid" 2>/dev/null || break
  sleep 5
done
printf '打开失败：main %s，%s；看 %s\n' "$sha" "$(when)" "$log" > "$out/测试版.txt"
echo "$(when) 没打开，看 $log 最后几行："
tail -5 "$log"
exit 1
