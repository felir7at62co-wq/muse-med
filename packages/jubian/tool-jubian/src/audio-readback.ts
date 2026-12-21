/** Shared corroboration of optional audio metadata omitted by the storyboard endpoint. */
type Row = Record<string, unknown>

/**
 * Report reference-duration risks separately from the verified binding and the video duration.
 * @param model - Model selectors from the actual storyboard configuration.
 * @param audio - Validated audio rows in reference order, without image rows.
 * @param existing - Independent binding warnings to retain, if present.
 * @returns Only nonempty warnings, without copying material names, keys or signed URLs.
 */
export function referenceAudioWarnings(model: Row, audio: readonly Row[], existing: Iterable<string> = []): { warnings?: string[] } {
  const warnings = [...existing]
  if (model.platformId === 'HH' && model.modelId === 'happywan' && model.resolution === '480p') {
    const risks = audio.flatMap(({ audioDuration }, index) => {
      if (typeof audioDuration !== 'number') return [`第${index + 1}条时长未知`]
      return audioDuration < 2 ? [`第${index + 1}条标注${audioDuration}秒`] : []
    })
    if (risks.length) warnings.push(`REFERENCE_AUDIO_DURATION_RISK：HappyWan 480p 参考音频${risks.join('、')}（仅据元数据，未实测）。`
      + '该路由曾拒绝不足2秒的样本。付费前先在本地核对音频，确实偏短时改用同角色、同时期已授权的清晰单人片段，'
      + '勿补静音或只改时长字段。换样后重新绑定并回读，再准备新预览；已有订单先对账，勿重复提交。')
  }
  return warnings.length ? { warnings } : {}
}

/** Fill missing display metadata only from one exact saved model audio reference.
 * @param row - Readback material, retained unchanged for non-audio rows or conflicting values.
 * @param reviewed - Corresponding reviewed material, if present.
 * @param modelRows - Saved model materials; duplicate matches cannot corroborate metadata.
 * @returns A copy with corroborated missing fields, or the original row without evidence.
 */
export function corroborateAudioMetadata(row: Row, reviewed: Row | undefined, modelRows: Row[]): Row {
  if (row.materialType !== 'audio' || reviewed === undefined) return row
  const matching = modelRows.filter(candidate => candidate.materialType === 'audio'
    && candidate.materialKey === row.materialKey && candidate.materialUrl === row.materialUrl)
  const corroboration = matching.length === 1 ? matching[0] : undefined
  if (corroboration === undefined) return row
  const normalized = { ...row }
  for (const field of ['materialName', 'audioDuration']) {
    if ((normalized[field] === undefined || normalized[field] === null)
      && reviewed[field] !== undefined && reviewed[field] !== null
      && corroboration[field] === reviewed[field]) normalized[field] = reviewed[field]
  }
  return normalized
}
