# Hongguo catalog topic evidence

[中文](hongguo-catalog-evidence.zh.md)

`GET /api/catalog/hongguo/themes` retains the existing totals and adds `evidence.platform` and `evidence.textOnly` to each topic. The first counts catalog works whose current stored source tags match the topic dictionary. The second counts works whose tags do not match that topic but whose current title or description does. A work with both is counted only under `platform` for that topic. Different topics can still count the same work. These are the station's collected works, not the entire Hongguo catalog.

Each evidence group provides `catalogCount`, `catalogHeatSampleCount`, and `catalogHeatSources`. The latter gives source-board labels and observation-time ranges; catalog metrics from different sources or times are not summed. `onBoardCount`, `heatSampleCount`, `unsupportedHeatSamples`, `heat`, and `series` describe the existing 综合热播榜 samples. A group heat sums only the canonical `heat` metric labelled 热度, with no unit, in the same board batch. A populated heat with another label or unit increments `unsupportedHeatSamples` and is excluded from the group sum. With no valid sample, heat is null; before the first board batch the current board counts are null. This narrower evidence-group heat does not change the existing aggregate fields.

The top-level `evidenceCoverage` reports `missingTagsWorks` and `unclassifiedWorks`. A work can appear in both counts. The latter has no recognized topic from its current tags, title, or description; it cannot be assigned to an unknown specific topic. The topic works endpoint adds `topicEvidence: { source, evidence }` to each item. `source` is `platform`, `text`, or `unknown`; unclassified items have `unknown` with null evidence.

The original observations store board, rank, metrics, and time, but not the tags and description at that observation. Historical `series` therefore groups each board sample by the work's **current** catalog evidence, not verified historical tags. Individual tags in the current record also have no independently persisted observation time. No schema migration, collector call, or transcription-selection change is involved.
