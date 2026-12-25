---
kind: upgrade-guide
description: "加载剧变工具的宿主现在需要通过对等依赖提供原子文件操作包。"
---

# 剧变检查点恢复使用宿主提供的文件操作函数

[English](guide.md) | 中文

## 变更

`@deepseek-ai/dsh-tool-jubian` 过去直接依赖 `@deepseek-ai/dsh-atomic-write`。现在由宿主通过对等依赖提供这个包。恢复时沿用写锁，调用共享的 `renameAtomicTemp` 将不可用的检查点改名留存。Windows 重试机制和检查点格式保持不变。

## 迁移

1. 自定义宿主需在加载 `@deepseek-ai/dsh-tool-jubian` 的运行环境中提供兼容的 `@deepseek-ai/dsh-atomic-write`，并确认它导出 `renameAtomicTemp`。随附的命令行和桌面宿主已声明此依赖。
2. 确认插件加载时没有缺少模块或导出的错误。在隔离的临时目录验证恢复后仍保留不可读的检查点，可读任务能够恢复。保留生产环境的索引和检查点原件。
