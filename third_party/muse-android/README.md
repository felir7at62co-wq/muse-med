# Muse 安卓 App

安卓包通过飞书登录 Muse 网关，然后连接「我的电脑」中的在线电脑。[MUSE_SOURCE.json](MUSE_SOURCE.json) 记录导入的 DS Bot 版本。[mobile/README.md](mobile/README.md) 保留上游说明。Muse 的本机构建使用下面的命令。

当前 Bot 对话因 Muse 额度不足停止时，聊天页显示网关的拒绝说明。后续轮次开始时，旧提示会消失。

## 在 Mac 上构建

准备 Node 24、JDK 17 和安卓 SDK 36。可以通过 `JAVA_HOME` 和 `ANDROID_HOME` 指定本机安装目录。以下命令在仓库根目录安装依赖并构建 APK。

```sh
npm --prefix third_party/muse-android/link ci
npm --prefix third_party/muse-android/mobile ci
npm --prefix third_party/muse-android/mobile run typecheck
npm --prefix third_party/muse-android/mobile test
sh third_party/muse-android/scripts/build-apk.sh
```

APK 默认保存在 `.artifacts/mobile-app/apk`。无发布密钥时使用 Android 调试签名。用 `MUSE_ORIGIN=http://127.0.0.1:19611` 构建本地网关测试包，脚本从命令环境读取网关地址。下载失败后可以加 `MUSE_SKIP_PREBUILD=1` 重试。网关、原生配置、依赖或资源有改动时，脚本会重新生成安卓工程。
