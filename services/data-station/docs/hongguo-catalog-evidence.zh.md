# 红果全部收录题材依据

[English](hongguo-catalog-evidence.md)

`GET /api/catalog/hongguo/themes` 保留原有总数字段，并为每个题材增加 `evidence.platform` 和 `evidence.textOnly`。前者统计当前目录作品的来源标签明确命中字典的作品；后者统计标签没有命中该题材、但当前标题或简介命中的作品。同一作品对同一题材同时有标签和文本证据时，只计入 `platform`；不同题材仍可各自统计同一作品。统计范围是数据站已收录作品，不代表红果全库。

每组给出 `catalogCount`、`catalogHeatSampleCount` 和 `catalogHeatSources`。来源分组只报告已记录的榜名与观察时间范围，不把不同来源或时间的目录指标相加。`onBoardCount`、`heatSampleCount`、`unsupportedHeatSamples`、`heat` 和 `series` 属于现有「综合热播榜」样本。组内热度只加同榜同批次、标签为「热度」且未标单位的 `heat` 指标；有值但标签或单位不同的样本计入 `unsupportedHeatSamples`，不计入该组热度。无有效样本时热度为 null；尚无榜单批次时当前在榜、样本和不可比样本数为 null。组内热度使用更窄的可比范围，不改变原有汇总字段。

顶层 `evidenceCoverage` 包含 `missingTagsWorks` 和 `unclassifiedWorks`，两个数量可能重叠；后者的当前标签、标题及简介均没有命中字典，不能分配给某个未知题材。题材作品接口为每项增加 `topicEvidence: { source, evidence }`，其中 `source` 是 `platform`、`text` 或 `unknown`；未分类作品返回 `unknown` 和 null 依据。

原有榜单观察只保存榜名、名次、指标和时间，不保存当次标签与简介，因此历史 `series` 使用作品**当前目录记录**的依据分组，不能当作历史榜日的标签证明。当前记录也没有逐标签保存独立观察时间。本补丁不迁移数据库、不触发采集，也不改变自动转写选材规则。
