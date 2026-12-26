/** Bind a one-time subtitle upload decision to the signed-in account, selected audio and current gateway price. */
import type { MuseAsrServiceVersion } from '@deepseek-ai/dsh-muse-account'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { quoteAudioTranscriptions, type AudioAccount } from '@deepseek-ai/dsh-tool-audio-transcribe/runner'
import { fileSha256 } from '@deepseek-ai/dsh-tool-episode-render/subtitles'
import type { AskUserQuestionAnswer, AskUserQuestionItem } from '@deepseek-ai/dsh-user-questions'
import type { AsrDeps, AsrRequest } from './asr.ts'
import type { PackMember } from './asr-pack.ts'
import type { BlockReason } from './types.ts'

/** Host capabilities scoped to one tool execution. Neither a model argument nor a past grant supplies them. */
export interface UploadApproval {
  /** Private login fingerprint, never included in questions or results. */
  readonly loginIdentity: () => Promise<string>
  /** Run the native blocking question on the calling Agent. */
  readonly ask: (question: AskUserQuestionItem) => Promise<AskUserQuestionAnswer>
}

interface Quote {
  readonly service: MuseAsrServiceVersion
  readonly rate: number
  readonly seconds: number
  readonly fen: number
}

interface Pack {
  readonly wav: string
  readonly members: readonly PackMember[]
}

type Refusal = { readonly reason: BlockReason }
type Permit = { readonly account: AudioAccount; readonly stopped: () => BlockReason | undefined }
type Decision = Refusal | {
  readonly service: MuseAsrServiceVersion
  readonly prepare: (pack: Pack) => Promise<Permit | Refusal>
}

async function quote(deps: AsrDeps, wavs: readonly string[], signal?: AbortSignal): Promise<Quote | undefined> {
  const listing = await quoteAudioTranscriptions(deps.root, wavs, deps.account, deps.runner, signal, deps.media?.runner)
  const service = listing.routes.subtitles
  const prices = listing.services.filter(row => row.service_version === service)
  const rate = prices[0]?.yuan_per_hour
  if (prices.length !== 1 || rate === undefined || rate === null || listing.items?.length !== wavs.length) return undefined
  let seconds = 0, fen = 0
  for (const item of listing.items) {
    const price = item.by_service.find(row => row.service_version === service)
    if (price === undefined) return undefined
    seconds += item.audio_seconds
    fen += price.fen
  }
  return Number.isSafeInteger(fen) && fen >= 0 ? { service, rate, seconds, fen } : undefined
}

function question(project: string, username: string, requests: readonly AsrRequest[], price: Quote): AskUserQuestionItem {
  const episodes = new Map<number, number[]>()
  for (const { episode, shot } of requests) {
    const shots = episodes.get(episode) ?? []
    shots.push(shot)
    episodes.set(episode, shots)
  }
  const scope = [...episodes].map(([episode, shots]) => `第${episode}集镜头 ${shots.join('、')}`).join('，')
  const approve = '同意本次上传和转写', reject = '不上传'
  return { id: 'episode-subtitles-upload', question: '允许把这些镜头的音频上传到 Muse 云端转写吗？',
    detail: `项目 ${project}\n账号 ${username}\n${scope}\n`
      + `${price.service} 每小时 ${price.rate} 元，含拼接间隔共 ${price.seconds.toFixed(2)} 秒，预估 ${(price.fen / 100).toFixed(2)} 元。按服务端核实的音频时长结算。`,
    options: [{ label: reject }, { label: approve }], intent: { kind: 'approval', approve, reject } }
}

// Each runner call can split one long shot into several paid requests. Let it save the first uncertain
// answer to the original receipt, then refuse every further part before invoking the Host.
function permitFor(account: AudioAccount, approval: UploadApproval, login: string, price: Quote,
  sources: readonly AsrRequest[], wav: string, digest: string, signal?: AbortSignal): Permit & {
    readonly check: () => Promise<BlockReason | undefined>
  } {
  let stopped: BlockReason | undefined
  const check = async (staged?: { file: string; sha: string }): Promise<BlockReason | undefined> => {
    if (stopped !== undefined) return stopped
    let reason: BlockReason = 'asr_account_changed'
    try {
      if (await approval.loginIdentity() !== login) return reason
      reason = 'asr_quote_unavailable'
      const listing = await account.audioServices(signal)
      const prices = listing.services.filter(row => row.service_version === price.service)
      if (listing.routes.subtitles !== price.service || prices.length !== 1 || prices[0]?.yuan_per_hour !== price.rate) return reason
      reason = 'media_changed'
      for (const source of sources) if (await fileSha256(source.audio, signal) !== source.audio_sha256) return reason
      if (await fileSha256(wav, signal) !== digest) return reason
      // FFmpeg can write different container bytes and split the pack. Verify its staged file separately.
      if (staged !== undefined && await fileSha256(staged.file, signal) !== staged.sha) return reason
      reason = 'asr_account_changed'
      if (await approval.loginIdentity() !== login) return reason
      signal?.throwIfAborted()
      return undefined
    } catch (error) {
      signal?.throwIfAborted()
      void error
      return reason
    }
  }
  return { check, stopped: () => stopped, account: {
    status: request => account.status(request), audioServices: request => account.audioServices(request),
    audioStatus: (id, request) => account.audioStatus(id, request),
    submitAudio: async (file, id, sha, language, purpose, uploadSignal, service) => {
      stopped = purpose === 'subtitles' && service === price.service ? await check({ file, sha }) : 'asr_quote_unavailable'
      if (stopped !== undefined) throw new HarnessError('字幕转写已停止，请核对原收据。', 'EPISODE_SUBTITLES_APPROVAL_CHANGED')
      const job = await account.submitAudio(file, id, sha, language, purpose, uploadSignal, service, login)
      if (job.status === 'uncertain' || job.recovery?.next_action === 'inspect_receipt'
        || job.recovery?.next_action === 'resume_upload') stopped = 'asr_uncertain'
      else if (job.status === 'failed') stopped = 'asr_failed'
      else if (job.error_code !== undefined) stopped = 'asr_error'
      else if (job.cost !== undefined && job.cost.yuan_per_hour !== price.rate) stopped = 'asr_quote_unavailable'
      return job
    },
  } }
}

/**
 * Ask for one priced batch and keep the same login through the runner's final upload call.
 * @param deps - One build's account, host approval channel and media settings.
 * @param packs - Measured packs awaiting their first submission.
 * @param requests - Exact episode and shot references included in the packs.
 * @param signal - Owning tool cancellation.
 * @returns A check for each pack and its pinned service, or a reason to leave every pack unsubmitted.
 */
export async function authorizePacks(deps: AsrDeps, packs: readonly Pack[], requests: readonly AsrRequest[],
  signal?: AbortSignal): Promise<Decision> {
  const approval = deps.approval
  if (approval === undefined) return { reason: 'asr_approval_required' }
  const account = deps.account
  const wavs = packs.map(pack => pack.wav)
  let reason: BlockReason = 'sign_in_required'
  try {
    const login = await approval.loginIdentity()
    const identity = await account.status({ verify: true })
    if (!login || identity.state !== 'signed-in' || !identity.verified) return { reason }
    reason = 'asr_quote_unavailable'
    const price = await quote(deps, wavs, signal)
    if (price === undefined) return { reason }
    reason = 'media_changed'
    const digests = new Map(await Promise.all(packs.map(async pack => [pack, await fileSha256(pack.wav, signal)] as const)))
    reason = 'asr_account_changed'
    if (await approval.loginIdentity() !== login) return { reason }
    reason = 'asr_approval_required'
    const item = question(deps.root, identity.username, requests, price)
    signal?.throwIfAborted()
    const { answers } = await approval.ask(item)
    signal?.throwIfAborted()
    const [answer] = answers
    if (answers.length !== 1 || answer?.id !== item.id || answer.custom !== undefined || answer.selected.length !== 1
      || answer.selected[0] !== item.intent?.approve) return { reason: 'asr_declined' }
    reason = 'asr_account_changed'
    if (await approval.loginIdentity() !== login) return { reason }
    reason = 'asr_quote_unavailable'
    const checked = await quote(deps, wavs, signal)
    if (checked === undefined || checked.service !== price.service || checked.rate !== price.rate
      || checked.fen !== price.fen || checked.seconds !== price.seconds) return { reason }
    reason = 'media_changed'
    for (const pack of packs) if (await fileSha256(pack.wav, signal) !== digests.get(pack)) return { reason }
    return { service: price.service, prepare: async (pack) => {
      const digest = digests.get(pack)
      if (digest === undefined) return { reason: 'media_changed' }
      const members = new Set(pack.members.map(member => member.audio_sha256))
      const sources = requests.filter(row => members.has(row.audio_sha256))
      const permit = permitFor(account, approval, login, price, sources, pack.wav, digest, signal)
      const failure = await permit.check()
      return failure === undefined ? permit : { reason: failure }
    } }
  } catch (error) {
    // The Host can lose the question provider, login or pricing service. No runner has been admitted yet.
    signal?.throwIfAborted()
    void error
    return { reason }
  }
}
