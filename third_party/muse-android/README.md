# Muse 安卓 App

安卓包通过飞书登录 Muse 网关，然后连接「我的电脑」中的在线电脑。[MUSE_SOURCE.json](MUSE_SOURCE.json) 记录导入的 DS Bot 版本。[mobile/README.md](mobile/README.md) 保留上游说明。Muse 的本机构建使用下面的命令。

**装着 0.2.1 的手机要手动装一次新版。** 0.2.1 不会自己检查新版本。新版发布后，用手机浏览器打开 <https://muse.aigc-pipeline.cn/console/download#mobile>，下载并安装一次；之后有新版本，App 会自己提醒。

当前 Bot 对话因 Muse 额度不足停止时，聊天页显示网关的拒绝说明。后续轮次开始时，旧提示会消失。

收件箱的「回复」显示 Bot 或群聊最新一条未读回复，打开对话后可返回原来的收件箱。Bot 将 Console 项目结果作为卡片返回时，手机对话显示项目链接。长费用说明可以滚动读到最后再确认。

回答 Bot 的学习卡不用解锁手机：它只是让 Bot 记住一条经验，不会交出密钥。同意 Bot 用一把已存的密钥时要解锁；在 App 里解锁成功后的 15 分钟内，再同意就不用解锁。改模型密钥、登录连接器、改能力、安装更新，每次都要解锁。

## 确认花钱

钱卡会单独显示报价。「确认」按钮也带同一个金额，说明展开后滚到按钮仍能看见报价。旧电脑未传报价或本次未定价时，手机只接受「不做了」，也可回电脑核对。

## 应用内更新

App 打开时检查有没有新版本，之后每 4 小时最多查一次（设置 →「应用更新」可以关掉自动检查）。它读 Muse 的版本信息 `https://muse.tos-cn-beijing.volces.com/releases/feeds/android/download.json`，地址写在 [mobile/muse-gateway.json](mobile/muse-gateway.json) 的 `androidUpdateFeed`。有新版本时，「应用更新」一行显示「有新版本」，点进去下载。App 从版本信息里的地址下载 APK，算出 SHA-256，和版本信息里写的一致才让安装；地址必须是 https。「打开下载页」打开网关上的 `/console/download#mobile`。

版本信息读 TOS 上的这一份，是因为发版脚本只写这一个文件，写之前核对旧内容，写完再读回来核对；下载页读的也是它；它不依赖网关或管理台跑的是哪个版本。网关的 `/downloads/` 给所有文件设了一年的缓存，只适合放不再改的 APK，不适合放会变的版本信息。

APK 从网关下载，地址是 `https://muse.aigc-pipeline.cn/downloads/android/<版本>/Muse-<版本>.apk`。TOS 自己的域名不让下载 APK（回答 400 `ApkDownloadForbidden`）。网关的 nginx 把 `/downloads/` 指到服务器上的 `/srv/muse-downloads/`（配置在 `/etc/nginx/muse-downloads.locations.conf`），发版脚本把 APK 拷到那里，所以每发一版都能直接下载。TOS 上 `releases/android/<版本>/` 另存一份，作为备份。

## 出一个新版本

在 Mac 上、仓库根目录，一条命令走完：

```sh
sh third_party/muse-android/scripts/release-apk.sh 0.2.2
sh third_party/muse-android/scripts/release-apk.sh 0.2.2 --publish
```

第一条只构建和检查，什么都不上传；没问题再跑第二条，它会重做检查，然后发布。[scripts/release-apk.sh](scripts/release-apk.sh) 依次做这些事：

1. 检查工作区没有未提交的改动，并且版本号比线上版本信息里的高。
2. 把 `mobile/package.json` 和 `package-lock.json` 改成这个版本，并提交。安卓按版本号算 versionCode，版本越高数字越大。
3. 跑 App 的类型检查和测试。
4. 用正式签名钥匙构建连公司网关的 APK（[scripts/build-apk.sh](scripts/build-apk.sh)，`MUSE_RELEASE_SIGNING=1`），放在 `.artifacts/mobile-app/apk/Muse-<版本>-release-company.apk`。
5. 用 [publish-muse-android.mjs](../../apps/desktop/scripts/publish-muse-android.mjs) `--dry-run` 核对：签名证书和 `~/.muse-android/release/muse-release.sha256` 一致，包名、版本号、网关标记都对；再下载线上版本信息里的那个 APK，确认新包和它的签名证书相同、包名相同、versionCode 更高。签名不同或 versionCode 不更高，手机就装不上，也可能丢数据，所以对不上就停。
6. 加 `--publish` 时：先把线上的版本信息存到 `.artifacts/mobile-app/apk/download-before-<版本>.json`；APK 传到 TOS 备份，读回大小和 MD5 核对；APK 通过 ssh 拷到服务器的 `/srv/muse-downloads/android/<版本>/`，再从网关地址下载一遍核对 SHA-256；最后改版本信息并读回核对。
7. 从网关地址再下载一次，确认用户能下到。

发布要准备三样东西：钥匙串里的正式签名密码（`muse-android-release`，见 [scripts/build-apk.sh](scripts/build-apk.sh)）；终端里的 TOS 环境变量 `MUSE_TOS_BUCKET`、`MUSE_TOS_REGION`、`MUSE_TOS_S3_ENDPOINT`、`MUSE_TOS_PUBLIC_BASE_URL`、`MUSE_TOS_PREFIX`、`VOLCENGINE_ACCESS_KEY_ID`、`VOLCENGINE_SECRET_ACCESS_KEY`；到服务器的 ssh 主连接 `~/.ssh/muse-server-control`（和 [deploy/console/release.sh](../../deploy/console/release.sh) 用同一条，`MUSE_RELEASE_MASTER`、`MUSE_RELEASE_SERVER`、`MUSE_RELEASE_DIRECT` 的含义也一样）。前五个 TOS 变量是固定值，依次为 `muse`、`cn-beijing`、`https://tos-s3-cn-beijing.volces.com`、`https://muse.tos-cn-beijing.volces.com`、`releases`，发版脚本会逐个核对。后两个是火山引擎的访问密钥：在火山引擎控制台点右上角头像，进入「API 访问密钥」（<https://console.volcengine.com/iam/keymanage/>）查看或新建，这对密钥要能写 `muse` 存储桶。密钥只在自己的终端里设置，不要贴进聊天或任何会话。脚本不打印密码和密钥。加 `--publish` 时，脚本在打包前先检查 TOS 变量和服务器连接，缺什么会说出名字并马上停下。构建时 macOS 可能弹窗询问是否允许读取钥匙串里的 `muse-android-release`，由操作的人自己点允许。

从 main 出包。以前从别的分支发过的版本，它的修复要先合进 main，否则新版会把那些修复丢掉。已经发出去的文件不会被覆盖：同一个版本号只能对应一个 APK。中途出错时，修好原因后再跑同一条命令：同一个提交已经打好的包会直接复用，已经上传的文件不会冲突；版本信息只在最后一步才改，出错前用户看不到新版本。

## 出了问题怎么撤回

安卓不允许装回更低的版本。已经装上新版的手机，只能靠再发一个更高的版本来修好。

要马上停止推送有问题的版本，把发布前存下的版本信息放回去：

```sh
node apps/desktop/scripts/publish-muse-android.mjs --restore-feed .artifacts/mobile-app/apk/download-before-0.2.2.json
```

它先确认那个旧版本的 APK 还能从网关下载，再把版本信息换回去。之后下载页给的是旧版本，还没更新的手机也不会再提示更新；已经装上新版的手机不受影响。APK 文件都保留，不删除。

## 跟上游 DS Bot 同步

[MUSE_SOURCE.json](MUSE_SOURCE.json) 记着导入的上游版本（`version`、`revision`）。把上游文件原样放进仓库的那次提交，标题固定是 `chore(muse-android): stage the upstream DS Bot phone app at <version> (<revision 前 10 位>)`。在仓库根目录用下面的命令按标题找到它，从它开始的 diff 列出 Muse 改过的全部地方：

```sh
staged=$(git log --format=%H -1 --fixed-strings --grep="stage the upstream DS Bot phone app at $(node -p 'require("./third_party/muse-android/MUSE_SOURCE.json").version') (")
git diff "$staged" -- third_party/muse-android/mobile
```

代码里 Muse 改的地方用 `Muse:` 注释标出。`ds-bot/` 下的文件不要手改，它们由 [scripts/sync-ds-bot.mjs](scripts/sync-ds-bot.mjs) 从 `third_party/plugins/ds-bot` 复制。

同步一个新的上游版本：

1. 新开一个分支，用上面的命令得到 `$staged`，把 Muse 的改动存成补丁：`git diff "$staged" HEAD -- third_party/muse-android/mobile third_party/muse-android/link > muse-android.patch`。
2. 用上游新版本的 `mobile/`、`link/src`、`ds-bot/src/client/avatar` 原样替换仓库里的这几处，单独提交一次，标题照上面的格式写新版本号和新 revision 的前 10 位，以后靠这个标题找到这次提交。
3. `git apply -3 muse-android.patch` 把 Muse 的改动放回去，逐个解决冲突。
4. 运行 `node third_party/muse-android/scripts/sync-ds-bot.mjs`，更新 `MUSE_SOURCE.json` 的 `version`、`revision`。
5. 跑类型检查、测试，构建一个测试包在手机上试过，再按上面的步骤发版。

同步时要保留这些 Muse 自己的改动：

- 应用本身：包名 `cn.aigcpipeline.muse`、名字、图标和启动页（`app.json`、`assets/muse/`、`plugins/muse-splash.js`），Muse 自己的版本号和 versionCode 规则（`package.json`、`app.config.js`），正式签名（`plugins/android-release-signing.js`、`scripts/build-apk.sh`）。
- 网关登录和「我的电脑」：`src/muse/` 里的登录、网关连接和电脑列表，`src/connection.ts`，`App.tsx` 里的登录页，`muse-gateway.json`，以及 `plugins/android-native.js` 写进 APK 的网关标记和包名替换。
- 应用内更新：`src/team/app-update.ts`、`src/team/app-update-store.ts`、`src/muse/release.ts`、`src/screens/AppUpdate.tsx`、`Settings.tsx` 里的「应用更新」入口、原生下载器的 `Muse-Android` 标识。不要恢复上游查 GitHub 的更新检查。
- 解锁：`src/team/gated.ts`、`src/team/gate.ts`。
- Muse 的首页、收件箱、钱卡和进度页（`src/muse/`、`src/nav/`），只保留手机自己设置项的设置页（`src/screens/Settings.tsx`）。
- 发版：`scripts/release-apk.sh` 和 [publish-muse-android.mjs](../../apps/desktop/scripts/publish-muse-android.mjs)。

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
