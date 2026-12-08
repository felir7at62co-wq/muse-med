---
description: "读取短剧创作者中心榜单和 IP 记录。"
kind: "package-bundle"
---

# muse-shortdramas

[English](README.md) | 中文

这个候选插件读取创作者中心的作品榜、题材榜、推荐漫剧 IP、IP 详情和配置账号的 IP 记录。它只调用固定的读取接口，不向 Agent 开放挑选 IP、申请、收藏或发布操作。

运行人员将 `cookieFile` 配置为私有文件的绝对路径，文件内容是该站的 Cookie 请求头。文件必须由运行账号持有，不允许组或其他用户访问，路径不得经过符号链接。工具参数不接收凭证。登录过期或账号无权访问时返回错误。来源账号及其可读范围由配置的登录决定。账号 IP 记录默认关闭，仅在单用户环境或已完成按用户授权的环境中由运行人员设置 `allowAccountRecords: true`。共享服务器启用前需要接入按用户授权和凭证隔离。

本机配置可运行 `node scripts/setup-cookie.mjs /absolute/private/directory/cookie`，再使用它生成的一次性本机表单。文件以 0600 权限创建，已有文件不会被覆盖。

在目标 profile 中配置插件：

```yaml
- id: muse-shortdramas
  config:
    cookieFile: /absolute/private/path/shortdramas-cookie
    allowAccountRecords: false
```

作品榜覆盖来源单次返回的最多 100 部作品。题材榜和 IP 列表保留来源页码与总数。IP 被挑选数、改编中数量和已上架数量分别保留，来源未提供测试次数时记为未知。账号状态码保留来源原值。

当前是未安装的候选。模拟测试及 2026-12-08 在本机通过注册工具进行的真实登录读取已通过，打包后的 profile 加载、服务器按用户授权和生产使用仍需验证。
