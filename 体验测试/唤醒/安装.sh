#!/bin/bash
# 装「体验测试唤醒」：launchd 每分钟看一次 main 上的 体验测试/待测/，有新增或改动就叫醒 Codex。
# 只在主人自己要装的时候跑：bash "/Users/Admin/工作间/aa muse-med dev/体验测试/唤醒/安装.sh"
# 再跑一次就是更新（先卸下旧的再装）。卸载：同目录的 卸载.sh。
set -eu

SRC="$(cd "$(dirname "$0")" && pwd)"
CONF="$HOME/.config/muse-体验测试"
LABEL="cn.muse.ux-test-wake"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/muse-体验测试.log"
DOMAIN="gui/$(id -u)"

mkdir -p "$CONF" "$HOME/Library/LaunchAgents" "$HOME/Library/Logs"
chmod 700 "$CONF"
# 脚本复制一份到本机再跑：仓库里的文件以后被改，不会自己生效，要重新跑安装才换。
install -m 700 "$SRC/watch.sh" "$CONF/watch.sh"
sed -e "s|__WATCH__|$CONF/watch.sh|" -e "s|__LOG__|$LOG|g" -e "s|__HOME__|$HOME|" \
  "$SRC/$LABEL.plist" > "$PLIST"
plutil -lint "$PLIST" > /dev/null

launchctl bootout "$DOMAIN/$LABEL" 2> /dev/null || true
launchctl bootstrap "$DOMAIN" "$PLIST"

echo "装好了：每分钟看一次，记录在 $LOG"
if [ -f "$CONF/webhook-url" ]; then
  echo "叫醒方式：webhook（$CONF/webhook-url）"
elif [ -f "$CONF/codex-thread" ]; then
  echo "叫醒方式：Codex 会话（$CONF/codex-thread）"
else
  echo "还差一步：告诉它叫醒谁。见 体验测试/说明.md 的「唤醒」一节。"
fi
echo "试一下（马上叫醒一次）：bash \"$CONF/watch.sh\" --now"
