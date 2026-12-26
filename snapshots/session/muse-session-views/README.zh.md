# 打包的会话卡片

[English](README.md) | 中文

这项无需密钥的回放检查桌面端是否保留常驻工具 `ask_user_question`，并确认常驻工具列表和搜索排除列表均不含 `show_view`。只有隔离的 Headless 配置会把 `show_view` 加入这两份列表，通过打包的 Deep View 插件和需要身份验证的 HTTP 回复接口回放已录制的卡片。

回放需要社区构建流水线生成并解包后的插件目录。`pnpm run test:snapshot:built` 会把它准备到 `.artifacts/snapshot-deep-view/package`。设置 `MUSE_MAIN_DEEP_VIEW_PACKAGE` 可指定其他解包目录。Headless 测试框架会把插件安装到隔离配置中。原生 Loader 会检查插件清单及宿主兼容性。缺少构建产物会导致回放失败。测试不会修改保留的第三方源码或兼容性豁免。

先构建宿主和已审核的插件，再解包归档后重放。在仓库根目录执行：

```sh
pnpm run build
node scripts/prepare-deep-view-snapshot.mjs
DSH_EXAMPLE_MODE=lib node node_modules/vitest/vitest.mjs run --config vitest.snapshot.config.ts snapshots/session/headless.snapshot.ts -t muse-session-views
```

解包目录必须位于仓库内，以便通过工作区安装解析声明的宿主同级依赖。源码启动器也可以使用这个已审核的 JavaScript 包，但本用例不会回退到无需构建的保留源码。刷新只会写入当前输出基准，不会修改已经提交的原始录制日志。
