---
kind: upgrade-guide
description: 原生公司技能要求目录有版本，且正文每页匹配所选来源版本。
---

# 公司技能来源版本

[English](guide.md) | 中文

## 变更

可选的原生公司技能来源把正文每页（包括首页）绑定到所选目录条目公布的 SHA-256。发现后方法变化时，加载会拒绝并使目录失效，不悄悄换成另一版本。缺失、受限或不可用的来源仍不给正文；普通个人技能保留原优先级。

原生来源还要求管理台每页目录都返回同一个 `docsSha256`，单页与空目录也须带。版本变化或缺失时，整轮发现结果丢弃，不公布本轮先前收到的摘要。启用此来源前须先升级旧管理台。

## 迁移

1. 先在管理台配置批准的公司 Markdown 根目录和 `skillDirectories`。查询公司技能时，确认 `knowledge.list` 返回 `audience: company`、`skillCatalog: true` 和各页一致的 `docsSha256`。
2. 获准的桌面以 `MUSE_COMPANY_KNOWLEDGE_SKILLS=1` 启动。其他预设可在已有 `knowledgeTool` 与原生技能服务的基础上配置 `knowledgeSkills: {}`。
3. 新开 Bot 会话核对最新摘要，再用 `skill` 加载方法，将 SHA-256 与所选目录条目比对。管理台退回旧版时，下次启动移除该设置。既有会话历史保留。
