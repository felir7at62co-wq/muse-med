#!/bin/bash
# 卸掉「体验测试唤醒」。主人自己建的 codex-thread / webhook-url 留着不动，要删自己删。
set -eu
LABEL="cn.muse.ux-test-wake"
CONF="$HOME/.config/muse-体验测试"
launchctl bootout "gui/$(id -u)/$LABEL" 2> /dev/null || true
rm -f "$HOME/Library/LaunchAgents/$LABEL.plist" "$CONF/watch.sh" "$CONF/seen" "$CONF/last-error"
echo "卸掉了。$CONF 里你自己建的文件还在。"
