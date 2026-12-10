#!/bin/zsh
# 双击打开体验测试用的 Muse Dev。main 有新的产品改动时先构建（10–40 分钟，旧版照常用）再换上；已是最新就直接打开。
# 桌面上的「打开 Muse 测试版」是指向本文件的链接。
zsh "${0:A:h}/启动测试版.sh"
code=$?
print
if (( code == 0 )); then
  print "可以关掉这个窗口了。"
else
  print "这次没换上新版，原因见上面最后一行。日志：~/Library/Logs/muse-体验测试-测试版.log"
fi
exit $code
