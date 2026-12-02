---
kind: upgrade-guide
description: 调用 Model.guard 的插件须直接捕获请求配置。
---

# 移除 Session 模型锁

[English](guide.md) | 中文

## 变更

Agent 的公开模型接口移除 `Model.guard` 和 `ModelSelectionGuard` 类型。请求或后台任务运行期间，Session 可以切换模型和推理强度。已准备好的步骤沿用已捕获的选择。

## 迁移

1. 将 `agent.model.guard()` 调用改为读取该操作所属请求的选择。工具体可用 `agent.session.requestHeader()` 从已记录的头部读取提供方、模型和推理强度。
2. 将捕获的值传入操作。调用所属 Session、工作区和目录服务核验归属，并通过操作信号处理取消。
3. 在离线测试中，趁操作尚未结束切换模型或推理强度。检查原任务沿用提交配置，并确认下一对话步骤准备时读取新选择。
