/** Fixed diagnostics and authorization checks shared by official asset selection and generation estimates. */
import { HarnessError } from '@deepseek-ai/dsh-llm'

const failures = {
  INVALID_ARGS: '请核对剧变生成场景、项目、分镜和数量。重复分镜不能一起报价。',
  JUBIAN_MCP_QUOTE_PERMISSION: '无法核实剧变项目所需的访问权限。请确认当前账号对原项目的权限。',
  JUBIAN_MCP_QUOTE_SCOPE: '剧变项目、分镜或所属剧集对不上。请核对原项目和分镜编号。',
  JUBIAN_MCP_QUOTE_CARD: '无法确认分镜保存的提示词、模型或生成参数。请检查原卡和备用模型。',
  JUBIAN_MCP_QUOTE_MATERIAL: '无法确认分镜素材的来源、版本、次序或数量。请核对原卡挂载的素材。',
  JUBIAN_MCP_QUOTE_RIGHTS: '素材来源、肖像或声音使用许可未通过核验。请确认项目版本及使用授权。',
  JUBIAN_MCP_QUOTE_TARIFF: '无法唯一匹配剧变收费行、计价单位和有效单价。请核对当前价目。',
  JUBIAN_MCP_QUOTE_SPEC: '剧变规格缺失或不一致。请核对模型、清晰度、画幅、质量和生成方式。',
  JUBIAN_MCP_QUOTE_DURATION: '视频时长无效或超出已知规格。请核对该收费行和分镜时长。',
  JUBIAN_MCP_QUOTE_USAGE: '缺少可核算用量的规格或计费依据。请核对模型、输入素材、尺寸和帧率。',
  JUBIAN_MCP_QUOTE_BALANCE: '无法核实剧变可用余额。请查当前账号扣除预冻结后的余额。',
  JUBIAN_MCP_QUOTE_FUNDS: '剧变可用余额不足以覆盖本次估算。请核对当前账户和金额。',
}
type Issue = keyof typeof failures

/** Fixed diagnostics can cross the account guard without carrying external text, URLs or credentials. */
export class OfficialQuoteError extends HarnessError {
  /** @param code - The local check that could not establish a safe estimate. */
  constructor(code: Issue) {
    super(failures[code], code)
    this.name = 'OfficialQuoteError'
  }
}

const active = new Set(['active', 'confirmed', 'approved', 'authorized', 'granted', 'succeeded', 'completed', 'verified', 'passed', '1'])

/**
 * Reject explicit restrictions on the project material and its selected version.
 * Absence of a rights declaration still requires the owner's separate, scoped confirmation.
 * @param row - An official parent asset, version, attachment or saved reference.
 * @returns Nothing. This check cannot grant rights.
 * @throws {OfficialQuoteError} When a supplied permission, registration or source is unusable.
 */
export function assertOfficialMaterialRights(row: Readonly<Record<string, unknown>>): void {
  const denied = (): never => { throw new OfficialQuoteError('JUBIAN_MCP_QUOTE_RIGHTS') }
  if (row.source !== undefined && row.source !== 'script') denied()
  // An extra subject or external reference is not covered by a verified project material ID.
  for (const name of ['voiceId', 'speakerId', 'portraitId', 'voiceCloneId', 'timbreId', 'faceId',
    'referenceAudioUrl', 'referenceImageUrl', 'referenceVideoUrl', 'externalUrl']) {
    const value = row[name]
    if (value != null && value !== '') denied()
  }
  for (const name of ['deleted', 'delFlag', 'disabled', 'isDeleted', 'isExternal', 'revoked']) {
    const value = row[name]
    if (value != null && value !== false && value !== 0 && value !== '0') denied()
  }
  for (const name of ['official', 'authorized', 'isAuthorized', 'voiceAuthorized', 'portraitAuthorized', 'hasPermission',
    'hasConsent', 'useAllowed', 'canUse', 'commercialAuthorized', 'consent', 'isVerified']) {
    const value = row[name]
    if (value !== undefined && value !== true && value !== 1 && value !== '1') denied()
  }
  for (const name of ['authorizationStatus', 'portraitStatus', 'voiceStatus', 'rightsStatus', 'consentStatus',
    'assetStatus', 'hsAssetStatus', 'extAssetStatus', 'resultStatus', 'taskStatus', 'auditStatus', 'verificationStatus']) {
    const value = row[name]
    if (value !== undefined && value !== 1 && !(typeof value === 'string' && active.has(value.toLowerCase()))) denied()
  }
}
