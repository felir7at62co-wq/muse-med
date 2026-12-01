---
kind: upgrade-guide
description: 分镜删除预览把任务记为证据并单列无法核实的生成状态，卡片的服务端审计字段不再影响指纹，读不出的状态也不再当作运行中。
---

# 分镜删除预览的任务证据

[English](guide.md) | 中文

## 变更

`jubian_storyboard delete_preview` 现在把每个关联任务记为 id、状态与当前结果身份，并把服务端的卡片审计字段（`updateTime`、`updateBy`、`createTime`、`createBy`、`isGenerate`）排除在内容哈希之外。提供方只重写这些字段、或任务行换了顺序，都不再改变预览指纹。`delete_reason` 与 `authorization_basis` 仍写入并校验准备好的删除计划，但不再参与指纹。

顶层状态为空的任务改读其最新一条 `resultList` 的 `resultStatus` 或 `lastResultStatus`。既不是已知终态、也不是已知进行中的状态会记入 `unverified_generation`，并以卡片、任务号和提供方原始状态拒绝 `delete_apply`；不再把它当作运行中的生成。已知进行中的状态仍按运行中拒绝。

准备好的文件现在带有 `unverified_generation` 字段，并按严格模式校验。

## 迁移

1. 旧版本写下的删除预览缺少 `unverified_generation`，会被拒绝。对这些卡片重新运行 `delete_preview`；不要手工修改准备好的文件。
2. 原先依赖「提供方保存或改写 `delete_reason` 后指纹会变」的调用方，改为比较预览里的目标与内容；指纹现在只覆盖目标身份与卡片内容。
3. 状态无法识别的任务会挡住删除，直到提供方给出已知状态。查看预览或拒绝信息里的 `unverified_generation`，确认要重新检查哪个任务。
