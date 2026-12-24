import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ProjectionDefinition, ProjectionHandle } from '@deepseek-ai/dsh-session-projection'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { JubianError, type JubianClient, type JubianLedger } from '@deepseek-ai/dsh-jubian'
import { FAILED_STATUSES, readProjectDetail, readSubtaskPage, readTaskPage, responseRecords, SUCCESS_STATUSES,
  type VideoSubtask, type VideoTask } from '@deepseek-ai/dsh-jubian-api'
import { z } from 'zod'
import { boardContext } from './board-context.ts'
import { boardRequest, postProductionOrder, singlePackLabel } from './board-intent.ts'
import { conditionalDispatch, isOrder, modifierOnly } from './episode-order.ts'
import { readEpisodeBytes } from './episode-delivery.ts'
import { nativeOrderFacts } from './goal-local-handoff.ts'
import { currentShotVersion, inventoryVideoPack, paymentTarget, readVideoBatchPreviews, reconcileRecordedVideo,
  validateProjectBinding } from './native.ts'
import { existingVideoUpscaleOnly, finishingRole, operatorParts, statusAside } from './operator-boundary.ts'
import { progressAside } from './progress-aside.ts'
import { projectOrders } from './upscale-orders.ts'
import { actionPointer, assertNamedVideoProject, contextPath, hasCurrentPreview, matchesTaskRecord, pendingOperator,
  productionInstruction, readNamedProjectWitness, readVideoProject, sameVideoProjectDirectory, scopeWitness,
  stageJson, type paidVideoIntent } from './video-intent.ts'
import { recordedVideoPreview, recoveryProject } from './video-recovery-project.ts'
import { readVideoSources, resolveVideoSourceOptions, type VideoSourceOptions } from './video-sources.ts'

const number = z.number().int().positive()
const slot = z.object({ episodes: z.array(number), packs: z.array(number), task: number.optional(), result: number.optional() })
const orderKey = z.string().regex(/^[a-f0-9]{64}$/u)
const submitted = z.object({ task: number, card: number.optional(), key: orderKey, receipt: orderKey, returned: z.boolean() })
const selection = z.object({ source: z.string(), project: number.optional(), slots: z.array(slot).nonempty(),
  output: z.literal(true).optional(), readback: z.literal(true).optional(), frozen: z.array(z.string()).optional(),
  sending: z.record(z.string(), nativeOrderFacts.submission).optional(), submitted: z.array(submitted).max(500).optional() })
const goalState = z.object({ id: z.string(), revision: number, definition: z.string(), active: z.boolean() })
const observation = z.object({ task: number, card: number, digest: z.string() })
const stateSchema = z.object({ cwd: z.string().nullable(), inherited: z.number(), goal: goalState.optional(),
  choice: selection.nullable().optional(), reading: z.string().optional(), seen: z.array(observation).max(500).optional() })
type State = z.infer<typeof stateSchema>
type Slot = z.infer<typeof slot>

declare module '@deepseek-ai/dsh-session-projection/types' {
  interface SessionProjectionStateMap { jubianUpscaleIntent: State }
}

const { groupsOf, postWaiver, hdHandoff, upscaleAction, existingResult } = operatorParts

function generationOnly(clause: string) {
  const text = (groupsOf(clause, true)?.rest ?? clause).replace(/[◉◌]的?/gu, '')
  const action = text.replace(postWaiver, '').replace(/^重新/u, '').replace(/新(?=视频)/u, '')
  return action.includes('视频') && isOrder(action, '') && (!postWaiver.test(text) || action.includes('生成'))
}

const sourceLabel = /原?任务(?:ID|号)?([1-9]\d*)(?:的?(?:新|原)?结果(?:ID|号)?([1-9]\d*))?/iu
const returnedMedia = new RegExp('已(?:经)?回来?的(?=' + existingResult.source + ')', 'u')
const intact = /(?:保持不变|不变|照旧)$/u
const priorArrangement = /^(?:(?:原(?:来|先)?|先前|之前|既定)的?)?(?:计划|安排|要求|任务)$/u
const splitHd = /^(?<limit>[只仅]?)(?<verb>[转升])(?<target>.+)到高清$/u
const completedHere = /^◉我(?:这边)?已(?:经)?([转升])好了?$/u

function afterProduction(effect: string) {
  const timing = operatorParts.afterWork.exec(effect)?.[0]
  const action = operatorParts.hdVerb.exec(effect)
  if (!timing?.endsWith('后') || !action) return false
  const scope = effect.slice(timing.length, action.index).replace(/要$/u, '')
  return scope !== '整集' && operatorParts.coverAll.exec(scope)?.[0] === scope
}

function editorialInstead(text: string) {
  const body = text.replace(/^[只仅]/u, '')
  const media = body === text ? undefined : existingResult.exec(body)
  return media?.index === 0 && operatorParts.editStage.test(body.slice(media[0].length).replace(/(?:就好|就行|即可)$/u, ''))
}

type VideoState = ReturnType<typeof paidVideoIntent.stateSchema.parse>

function wholeOutput(order: VideoState['board']) {
  if (!order || order.mode !== 'execute' || order.choice || order.partialEpisode || order.objects.counts.length
    || order.terms.missing || Object.keys(order.terms).some(key => key !== 'project' && key !== 'missing')) return
  const [group, other] = order.objects.points
  if (!other && group?.unit === 'episode' && !group.negative && group.whole) return group.values
}

function sameOutput(video: VideoState, requested: number[], source: string) {
  if (!video.human || video.messageId !== source || video.grantId !== source || video.interrupted
    || video.excluded.length || video.clarify || video.pausedBudget || video.stoppedOrder || video.projectRedirect) return false
  const scope = video.boundary
  const episodes = scope?.source === source && !scope.missing && !scope.heldEpisodes?.length
    && Object.keys(scope).every(key => ['source', 'slices', 'missing', 'project'].includes(key))
    && scope.slices.every(row => row.unit === 'episode' && !row.include.length && !row.exclude.length)
    ? scope.slices.map(row => row.episode) : video.board?.source === source ? wholeOutput(video.board) : undefined
  return episodes?.length === requested.length && episodes.every(value => requested.includes(value))
}

function retainsSelection(clause: string, prior: z.infer<typeof selection>) {
  const [total, extra] = clause.matchAll(operatorParts.quantity)
  const action = operatorParts.hdVerb.exec(clause)
  if (!action || total?.index !== 0 || extra || total[2] !== '集'
    || operatorParts.isolatedComplement.test(total[0].replace(/\d.*$/u, ''))) return false
  const previous = new Set(prior.slots.flatMap(item => item.episodes))
  const basis = clause.slice(total[0].length, action.index)
  const cover = operatorParts.coverAll.exec(basis)
  return Number(total[1]) === previous.size && cover?.index === 0
    && boardContext.continuationRole(basis.slice(cover[0].length)) === 'plan'
}

function selectionFor(text: string, source: string, prior: State['choice'], attached: boolean, seen: State['seen']): State['choice'] {
  if (!text || text.length > 2048 || /[◉◌◍]/u.test(text) || conditionalDispatch(text)
    || operatorParts.nonOrder.test(text) || operatorParts.prospective.test(text)) return
  const clauses = text.split(/[,;。!:\n]+/u).filter(Boolean)
  const [subject, effect] = clauses
  if (prior && subject && !effect && retainsSelection(subject, prior)) {
    return { ...prior, frozen: prior.frozen ?? seen?.map(item => item.digest) ?? [] }
  }
  const readback = !attached && !!effect && afterProduction(effect)
  if (clauses.length === 2 && subject && effect && (readback || operatorParts.collectiveOutput(effect, true) === 'production')) {
    const settings = operatorParts.readSettings(subject, true)
    if (!settings || Object.keys(settings.constraints).some(key => key !== 'project')) return
    const [episode, extra] = groupsOf(settings.text, true)?.groups ?? []
    if (!episode || episode.unit !== 'episode' || episode.negative || extra || !operatorParts.production(subject)) return
    if (attached) {
      const order = postProductionOrder(text, source, true)
      const values = wholeOutput(order?.order)
      if (order?.production !== subject || values?.length !== episode.values.length
        || !values.every(value => episode.values.includes(value))) return
    }
    const { project } = settings.constraints
    return { source, ...(project !== undefined && { project }), slots: [{ episodes: episode.values, packs: [] }],
      ...(!attached ? { output: true } : {}), ...(readback ? { readback: true } : {}) }
  }
  const slots: Slot[] = []
  const historical = new Set<Slot>()
  const excluded = new Set<number>()
  const packHolds = new Map<number, ReadonlySet<number>>()
  const unchanged = new Set<number>()
  let keepsRemainder = false
  const production = clauses.length > 1 && text.includes('高清') ? postProductionOrder(text, source, !attached) : undefined
  const separatedEpisodes = wholeOutput(production?.order)
  const productionEpisodes = new Set(separatedEpisodes)
  const productionPacks = new Map<number, Set<number>>()
  let project: number | undefined
  let narrow = false
  let exclusive = false
  let restricted: { episodes: number[]; action: string } | undefined
  let completed: string | undefined
  const omissions = new Set<string>()
  for (const clause of clauses) {
    const settings = operatorParts.readSettings(clause, true)
    if (!settings || Object.keys(settings.constraints).some(key => key !== 'project')) return
    const named = settings.constraints.project
    const part = settings.text.trim()
    if (named && postWaiver.test(part)) {
      if (named === project || !project || part.replace(postWaiver, '') !== '操作') return null
      continue
    }
    if (named) {
      if (project && named !== project) return
      project = named
      if (!part) continue
    }
    const identity = sourceLabel.exec(part)
    const task = identity ? Number(identity[1]) : undefined
    const result = identity?.[2] ? Number(identity[2]) : undefined
    if (identity && (!number.safeParse(task).success || result && !number.safeParse(result).success)) return
    let operand = identity ? part.replace(identity[0], '原片').replace(/^改用/u, '把') : part
    const parsed = groupsOf(operand, true)
    const [episode, pack, extra] = parsed?.groups ?? []
    const rest = parsed?.rest ?? operand
    const predicate = rest.replace(/[◉◌]的?/gu, '')
    if (episode?.unit === 'episode' && !pack && episode.negative && rest === '◍') {
      for (const value of episode.values) excluded.add(value)
      continue
    }
    if (episode?.unit === 'episode' && episode.values.length === 1 && !episode.negative && !episode.edge
      && pack?.unit === 'pack' && pack.negative && !pack.edge && !extra && !task && /^◉的?◍$/u.test(rest)) {
      for (const owner of episode.values) {
        packHolds.set(owner, new Set([...(packHolds.get(owner) ?? []), ...pack.values]))
      }
      continue
    }
    if (!part.includes('高清')) {
      if (generationOnly(part)) {
        const order = boardRequest(clause, source, { round: null })
        for (const value of wholeOutput(order) ?? []) productionEpisodes.add(value)
        if (order?.mode === 'execute' && !order.choice && !order.terms.missing) {
          const episode = order.objects.points[0]?.values[0]
          const pack = singlePackLabel(order.objects.points)
          if (episode && pack) {
            const selected = productionPacks.get(episode) ?? new Set<number>()
            selected.add(pack)
            productionPacks.set(episode, selected)
          }
        }
        continue
      }
      if (finishingRole(part)) continue
      if (separatedEpisodes?.length && production?.production === clause) continue
      if (episode?.unit === 'episode' && !episode.negative && !episode.edge && !pack && !task && editorialInstead(predicate)) {
        for (const value of episode.values) excluded.add(value)
        continue
      }
      const continuity = prior && !pack && !task && intact.exec(predicate)
      if (continuity) {
        const basis = predicate.slice(0, continuity.index)
        if (!episode && operatorParts.isolatedComplement.test(basis)) {
          keepsRemainder = true
          continue
        }
        if (episode?.unit === 'episode' && !episode.negative && !episode.edge && priorArrangement.test(basis)) {
          if (episode.values.some(value => !prior.slots.some(item => item.episodes.includes(value)))) return
          for (const value of episode.values) unchanged.add(value)
          continue
        }
      }
      if (operatorParts.hdPeriod.test(part) && isOrder(part.replace(operatorParts.hdPeriod, ''), '')) continue
      if (slots.at(-1)?.result && postWaiver.test(part) && part.endsWith('结果')) {
        const refused = part.replace(postWaiver, '').slice(0, -2)
        const target = refused.replace(/^能?换成?/u, '')
        if (refused !== target && operatorParts.isolatedComplement.test(target)) continue
      }
      if (prior && episode?.unit === 'episode' && !episode.negative && !pack && !task && !restricted) {
        if (!attached && !prior.output && clauses.length === 2 && clause === clauses[0] && !episode.edge) {
          completed = completedHere.exec(rest)?.[1]
          if (completed) {
            if (episode.values.some(value => !prior.slots.some(item => item.episodes.includes(value)))) return
            for (const value of episode.values) excluded.add(value)
            omissions.add(completed)
            continue
          }
        }
        const [before, after] = rest.split('◉')
        const object = after?.replace(/^的/u, '')
        const action = before?.at(-1)
        const lead = before?.slice(0, -1)
        const assigned = completed && action === completed && !episode.edge && after === '' && lead?.endsWith('你')
        if (action && lead && /[只仅]/u.test(lead) && (assigned ? modifierOnly(lead.replace(/要你$/u, '你'))
          : object && existingResult.exec(object)?.[0] === object && modifierOnly(lead))) {
          restricted = { episodes: episode.values, action }
          continue
        }
      }
      const other = predicate.replace(/(?:不要|别|不)转$/u, '')
      if (slots.length && other !== predicate && operatorParts.isolatedComplement.test(other)) continue
      if (boardContext.productionStopPart(part) || boardContext.nonPayment.test(part)) return null
      return
    }
    if (hdHandoff(predicate) || postWaiver.test(predicate.replace(existingResult, ''))
      || episode?.negative || boardContext.pausedScope(part)) {
      if (!episode || pack || episode.edge || task) return null
      if (episode.unit === 'pack' && slots.length === 1 && slots[0]?.packs.length) {
        slots[0].packs = slots[0].packs.filter(value => !episode.values.includes(value))
        if (!slots[0].packs.length) return null
      } else if (episode.unit === 'episode') {
        const verb = operatorParts.hdVerb.exec(predicate)
        if (verb && postWaiver.test(predicate)) omissions.add(verb[0].slice(0, 1))
        for (const value of episode.values) excluded.add(value)
      } else return null
      continue
    }
    if ((!episode && !task) || episode && (episode.unit !== 'episode' || episode.edge) || extra
      || pack && (pack.unit !== 'pack' || pack.negative || pack.edge || episode?.values.length !== 1)
      || operatorParts.veto.test(part) || operatorParts.deferred.test(part)) return
    if (pack && !task) operand = operand.replace(splitHd, '$<limit>$<target>$<verb>高清')
    const action = upscaleAction.exec(operand)
    if (!action) return
    const subject = operand.slice(0, action.index).replace(returnedMedia, '已有的')
    const reduced = subject.replace(/^([只仅])剩(?:下|余)?/u, '$1')
    narrow ||= reduced !== subject
    const request = (reduced !== subject ? reduced.replace(/需要$/u, '') : reduced) + operand.slice(action.index)
    if (!existingVideoUpscaleOnly(request)) return
    exclusive ||= /[只仅]/u.test(predicate)
    if (slots.length && (exclusive || !episode || slots.some(item => !item.episodes.length
      || item.task && item.task === task || episode.values.some(value => item.episodes.includes(value))))) return
    const slot = { episodes: episode?.values ?? [], packs: pack?.values ?? [],
      ...(task !== undefined && { task }), ...(result !== undefined && { result }) }
    const media = existingResult.exec(request)?.[0]
    const existing = media && (/^(?:用)?(?:[已现旧]|原有)/u.test(media) || pack && /^(?:用)?原/u.test(media))
    if (task || existing) historical.add(slot)
    slots.push(slot)
  }
  const remaining = restricted?.episodes
  if (completed && !restricted) return
  if (slots.some(item => !historical.has(item) && item.episodes.some((value) => {
    if (productionEpisodes.has(value)) return true
    const packs = productionPacks.get(value)
    return !!packs && (!item.packs.length || item.packs.some(pack => packs.has(pack)))
  }))) return
  if ((keepsRemainder || unchanged.size)
    && (slots.length || [...unchanged].some(value => excluded.has(value) || packHolds.has(value)))) return
  if (restricted && (slots.length || !omissions.has(restricted.action) || prior?.slots.some(item =>
    item.episodes.some(value => !excluded.has(value) && !remaining?.includes(value))))) return
  if (prior && slots.some(item => !item.result && prior.slots.some(old => (old.task || old.packs.length || prior.frozen)
    && (old.task && old.task === item.task || !old.episodes.length || item.episodes.some(value => old.episodes.includes(value)))))) {
    if (slots.some(item => item.task || item.packs.length)) return
    narrow = true
  }
  const retaining = narrow || !slots.length
  if (retaining && (!prior || project && prior.project !== project || !excluded.size && !packHolds.size && !narrow)) return null
  const retained = prior && retaining ? prior : undefined
  const subset = remaining ?? (narrow ? slots.flatMap(item => item.episodes) : undefined)
  if (subset && (!retained || slots.some(item => item.task || item.packs.length) || subset.some(value =>
    !retained.slots.some(old => old.episodes.includes(value)) || excluded.has(value)))) return
  const available = (retained?.slots ?? slots).flatMap((item) => {
    if (!item.episodes.length) return item.task && !excluded.size && !packHolds.size ? [item] : []
    const episodes = item.episodes.filter(value => !excluded.has(value) && (!subset || subset.includes(value))
      && (item.packs.length || !packHolds.has(value)))
    const packs = item.packs.filter(pack => !episodes.some(episode => packHolds.get(episode)?.has(pack)))
    return episodes.length && (!item.packs.length || packs.length) ? [{ ...item, episodes, packs }] : []
  })
  if (!available.length || available.reduce((count, item) => count + item.episodes.length + item.packs.length, 0) > 500) return null
  return retained ? { ...retained, slots: available,
    ...(completed ? { readback: true, frozen: retained.frozen ?? seen?.map(item => item.digest) ?? [] } : {}) }
    : { source, ...(project !== undefined && { project }), slots: available }
}

const goalChange = z.object({ operation: z.string(), goal: z.object({ id: z.string(), revision: number,
  objective: z.string(), phase: z.string() }) })
const goalRound = z.object({ kind: z.literal('goal'), goalId: z.string() })
const sourceRead = z.object({ method: z.literal('sources') })
const sourceResult = z.object({ sources: z.object({ status: z.literal('available'), complete: z.literal(true),
  script_id: number, storyboard_id: number, sources: z.tuple([z.object({
    task_id: number, subtask_id: number, first_result_id: number, video_url: z.string() })]) }) })

function sourceReference(script: number, card: number, task: number, subtask: number, result: number, url: string) {
  return createHash('sha256').update(JSON.stringify([script, card, task, subtask, result, url])).digest('hex')
}

const sentReceipt = nativeOrderFacts.acceptedReceipt.extend({
  replayed: z.literal(false), put_ambiguous: z.literal(false).optional(), idempotency_key: orderKey,
  result_urls: z.array(z.string().min(1)).max(1).optional(),
})

function receiptDigest(path: string, response: string, original?: string) {
  return createHash('sha256').update(JSON.stringify([path, response, original])).digest('hex')
}

function recordSubmission(state: State, event: SessionEvent): State {
  const choice = state.choice
  if (!choice?.output || state.goal?.active === false) return state
  if (event.type === 'step/end') return choice.sending ? { ...state, choice: { ...choice, sending: undefined } } : state
  if (event.type === 'tool/call' && event.data.name === 'jubian_storyboard') {
    const call = nativeOrderFacts.submission.safeParse(stageJson(event.data.arguments))
    if (!call.success || Object.keys(choice.sending ?? {}).length >= 100
      || call.data.idempotency_key && !orderKey.safeParse(call.data.idempotency_key).success
      || call.data.video_previews?.some(item => !orderKey.safeParse(item.idempotency_key).success)) return state
    const { turn, step, callId } = event.data
    const key = nativeOrderFacts.callKey(turn, step, callId)
    return { ...state, choice: { ...choice, sending: { ...choice.sending, [key]: call.data } } }
  }
  if (event.type !== 'tool/result' || !choice.sending) return state
  const { turn, step, message } = event.data
  const identity = nativeOrderFacts.callKey(turn, step, message.toolCallId)
  const call = choice.sending[identity]
  if (!call) return state
  const { [identity]: _used, ...sending } = choice.sending
  const body = nativeOrderFacts.toolBody(message)
  const group = nativeOrderFacts.batch.safeParse(body)
  const accepted = [...choice.submitted ?? []]
  for (const row of group.success ? group.data.results : [body]) {
    const parsed = sentReceipt.safeParse(row)
    if (!parsed.success || accepted.length >= 500) continue
    const item = parsed.data
    if (call.storyboard_id && item.storyboard_id && call.storyboard_id !== item.storyboard_id
      || item.idempotency_key !== call.idempotency_key
        && !call.video_previews?.some(entry => entry.idempotency_key === item.idempotency_key)) continue
    accepted.push({ task: item.task_id, card: item.storyboard_id ?? call.storyboard_id, key: item.idempotency_key,
      returned: !!item.result_urls?.length, receipt: receiptDigest(item.preview_path, item.response_sha256, item.result_urls?.[0]) })
  }
  return { ...state, choice: { ...choice, sending, submitted: accepted } }
}

/** Session projection for the operator's selected HD source results and task scope. */
export const upscaleIntent = {
  key: 'jubianUpscaleIntent', stateSchema, stateVersion: 8,
  init: (header, inherited): State => ({ cwd: header.cwd ?? null, inherited }),
  onHistoryLoss: (state): State => ({ cwd: state.cwd, inherited: state.inherited, choice: null }),
  apply(state, event): State {
    if (event.seq < state.inherited) return state
    if (event.type === 'working-directory/change') return { ...state, cwd: event.data.cwd, choice: null }
    const type: string = event.type
    if (type === 'goal/change') {
      const change = goalChange.safeParse(event.data)
      if (!change.success) return { ...state, goal: undefined, choice: null }
      const { goal, operation } = change.data
      const definition = createHash('sha256').update(goal.objective).digest('hex')
      const same = goal.id === state.goal?.id && goal.revision === state.goal.revision + 1 && definition === state.goal.definition
      const retain = operation === 'create' && !state.goal && goal.revision === 1
        || same && (operation === 'resume' || operation === 'edit' || operation === 'block')
      return { ...state, goal: { id: goal.id, revision: goal.revision, definition, active: goal.phase === 'active' },
        choice: retain ? state.choice : null }
    }
    if (state.choice && event.type === 'tool/call' && event.data.name === 'jubian_video'
      && sourceRead.safeParse(stageJson(event.data.arguments)).success) return { ...state, reading: event.data.callId }
    if (state.choice && state.reading && event.type === 'tool/result' && event.data.message.toolCallId === state.reading) {
      const message = event.data.message
      const [block, extra] = message.content
      const receipt = sourceResult.safeParse(!message.isError && !extra && block?.type === 'text' && stageJson(block.text))
      const seen = state.seen ?? []
      const { reading: _completed, ...settled } = state
      if (!receipt.success || seen.length >= 500) return settled
      const { script_id, storyboard_id, sources: [row] } = receipt.data.sources
      if (seen.some(item => item.task === row.task_id || item.card === storyboard_id)) return settled
      const digest = sourceReference(script_id, storyboard_id, row.task_id, row.subtask_id, row.first_result_id, row.video_url)
      return { ...settled, seen: [...seen, { task: row.task_id, card: storyboard_id, digest }] }
    }
    if (event.type !== 'user/message') return recordSubmission(state, event)
    if (event.data.source.kind !== 'user') {
      const round = goalRound.safeParse(event.data.source)
      return round.success && round.data.goalId !== state.goal?.id ? { ...state, choice: null } : state
    }
    if ('principal' in event.data.source) return state
    const [block, extra] = event.data.content.filter(part => part.type === 'text')
    const text = block && !extra && event.data.content.every(part => part.type === 'text' || part.type === 'image')
      ? productionInstruction(block.text).replace(/[ \t]/gu, '') : ''
    if (state.choice && (progressAside(text) || statusAside(text, true))) return state
    if (state.choice?.output && !state.inherited && state.cwd && isAbsolute(state.cwd) && event.data.content.length === 1
      && boardContext.voiceWorkflowContinuation(text)) return state
    const choice = selectionFor(text, event.data.id, state.choice, event.data.content.length > 1, state.seen)
    const { choice: previous, reading: _reading, seen, ...rest } = state
    return { ...rest, ...(choice !== undefined && { choice }),
      ...(choice && choice.source === previous?.source && seen && { seen }) }
  },
} satisfies ProjectionDefinition<'jubianUpscaleIntent', State>

/**
 * Bind a selected HD source request to its current project for later verification.
 * @param root - Root of local production evidence.
 * @param session - Owner session identifier.
 * @param state - Current HD selection state.
 * @param source - Message identifier that supplied the selection.
 * @param video - Current production scope used to match any requested output.
 */
export function recordUpscaleProject(root: string, session: string, state: State, source: string, video: VideoState): void {
  if (!state.cwd || state.choice?.source !== source || !isAbsolute(state.cwd)) return
  if (state.choice.output && !state.choice.slots.slice(0, 1).some(({ episodes }) => sameOutput(video, episodes, source))) return
  const target = contextPath(root, session, source) + '.upscale'
  try {
    const project = Number(readVideoProject(state.cwd)?.jubian_script_id)
    if (!Number.isSafeInteger(project) || project <= 0) return
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, JSON.stringify(String(project)), { flag: 'wx', mode: 0o600, flush: true })
  } catch { return }
}

type Source = {
  task: VideoTask
  original: boolean
  slot: VideoSubtask
  media: {
    scriptId: number
    episodeId: number
    episodeCount: number
    firstResultId: number
    parentResultId: number
    videoUrl: string
    duration: number
  }
}

const taskCard = z.object({ storyboardId: number.nullish() })
const childOwner = z.object({ scriptId: number.nullish(), episodeId: number.nullish(), episodeCount: number.nullish(),
  resultList: z.array(z.object({ firstResultId: number.nullish() })).max(1).nullish() })
const providerCard = z.object({ id: number, scriptId: number, episodeId: number, episodeCount: number, storyboardName: z.string() })

async function verifySource(account: JubianClient, { task, media, slot }: Source, match: Slot, signal: AbortSignal,
  limits?: VideoSourceOptions, readback = false) {
  const changed = () => new JubianError('CONTRACT_CHANGED', '高清原片版本或归属无法核实。只读核对原任务、分包及已选结果，不按排序换片。')
  let storyboardId = slot.storyboard_id
  if (match.result) {
    if (!storyboardId) throw changed()
    const verification = { same: false }
    await readVideoSources(account, { script_id: media.scriptId, storyboard_id: storyboardId, task_id: task.task_id },
      limits ?? resolveVideoSourceOptions(), signal, {
        selected: { scriptId: media.scriptId, episodeId: media.episodeId, storyboardId,
          taskId: task.task_id, subtaskId: slot.subtask_id, firstResultId: media.firstResultId },
        record: (current) => {
          verification.same = !!current && current.episodeCount === media.episodeCount && current.parentResultId === media.parentResultId
            && current.durationSeconds === media.duration && current.originalUrlSha256 === createHash('sha256').update(media.videoUrl).digest('hex')
        },
      })
    if (!verification.same) throw changed()
  } else {
    const { data } = await account.request({ method: 'GET', path: `/admin/aigc/video/task/${task.task_id}`, signal })
    const latest = readTaskPage(data)
    if (latest.task_id !== task.task_id || latest.task_type !== task.task_type || latest.status !== task.status
      || latest.script_id !== task.script_id
      || latest.episode_id !== task.episode_id || latest.episode_count !== task.episode_count
      || latest.task_name !== task.task_name) throw changed()
    const owner = taskCard.safeParse(data)
    if (!owner.success || owner.data.storyboardId && storyboardId && owner.data.storyboardId !== storyboardId) throw changed()
    storyboardId ??= owner.data.storyboardId ?? undefined
    const raw = (await account.request({ method: 'POST', signal,
      path: '/admin/aigc/video/task/sub/list?orderByColumn=createTime&orderBy=desc', body: { aigcVideoTaskId: task.task_id } })).data
    const page = readSubtaskPage(raw)
    const ready = page.rows.filter(row => row.video_url !== null && (row.status === null
      || (SUCCESS_STATUSES as readonly string[]).includes(row.status.trim().toLowerCase())))
    const [current] = ready
    if (page.total !== page.rows.length || ready.length !== 1 || !current || current.status !== slot.status
      || current.parent_task_id !== task.task_id || current.storyboard_id !== slot.storyboard_id || current.subtask_id !== slot.subtask_id
      || current.first_result_id !== media.firstResultId || current.parent_result_id !== media.parentResultId
      || current.duration_seconds !== media.duration || current.video_url !== media.videoUrl || current.upscaled) throw changed()
    const child = childOwner.safeParse(responseRecords(raw)[page.rows.indexOf(current)])
    if (!child.success || child.data.scriptId && child.data.scriptId !== media.scriptId
      || child.data.episodeId && child.data.episodeId !== media.episodeId
      || child.data.episodeCount && child.data.episodeCount !== media.episodeCount
      || child.data.resultList?.some(row => row.firstResultId && row.firstResultId !== media.firstResultId)) throw changed()
  }
  if (!readback && !match.packs.length && (match.result || !storyboardId)) return
  if (!storyboardId) throw changed()
  const card = providerCard.safeParse((await account.request({ method: 'GET', path: `/aigc/storyboard/${storyboardId}`, signal })).data)
  if (card.success && card.data.id === storyboardId && card.data.scriptId === media.scriptId
    && card.data.episodeId === media.episodeId && card.data.episodeCount === media.episodeCount) {
    const label = inventoryVideoPack(card.data.storyboardName)
    if (label.episode !== null && label.episode !== media.episodeCount) throw changed()
    const pack = inventoryVideoPack(task.task_name).pack
    if (readback && pack !== label.pack) throw changed()
    if (!match.packs.length || label.episode === media.episodeCount && label.pack === pack) return
  }
  throw changed()
}

function originalOutputOrder(choice: NonNullable<State['choice']>, { task, slot }: Source) {
  const card = slot.storyboard_id
  if (!card) return
  const [order, duplicate] = choice.submitted?.filter(item => item.task === task.task_id) ?? []
  if (!order || duplicate || order.card && order.card !== card
    || choice.submitted?.some(item => item !== order && item.key === order.key)) return
  return { order, card }
}

function originalOutputMedia(directory: Awaited<ReturnType<typeof recoveryProject>>, { media, slot }: Source) {
  return directory.scriptId === media.scriptId && slot.base_video_url === media.videoUrl && !slot.upscaled
}

async function readOriginalOutput(ledger: JubianLedger, session: string, round: string, source: Source,
  { order, card }: NonNullable<ReturnType<typeof originalOutputOrder>>, directory: Awaited<ReturnType<typeof recoveryProject>>,
  signal: AbortSignal) {
  if (!originalOutputMedia(directory, source)) return
  const { task, media } = source
  const original = await ledger.find(order.key)
  if (original?.outcome !== 'accepted' || original.retained_video_reservation || !original.before_task_ids
    || original.before_task_ids.includes(String(task.task_id)) || original.script_id !== media.scriptId
    || original.video_storyboard_id !== card
    || original.video_episode_id !== undefined && original.video_episode_id !== media.episodeId
    || !original.response_sha256 || !original.video_preview_path
    || receiptDigest(original.video_preview_path, original.response_sha256, order.returned ? media.videoUrl : undefined)
      !== order.receipt) return
  const saved = await recordedVideoPreview(original, directory, signal)
  if (!saved) return
  for (const frozen of await readVideoBatchPreviews([{ preview_path: saved, idempotency_key: order.key }], 1)) {
    const target = paymentTarget(saved, frozen.preview)
    const label = inventoryVideoPack(task.task_name)
    if (target.scriptId !== media.scriptId || target.storyboardId !== card || target.episode !== media.episodeCount
      || target.providerEpisodeId !== media.episodeId || label.pack !== undefined && label.pack !== target.pack
      || !await hasCurrentPreview(ledger.root, session, target, round)) return
    return { frozen, target }
  }
}

async function confirmsOriginalOutput(account: JubianClient, ledger: JubianLedger, taskId: number,
  { frozen, target }: NonNullable<Awaited<ReturnType<typeof readOriginalOutput>>>, signal: AbortSignal) {
  const verified = await reconcileRecordedVideo(account, ledger, frozen, signal)
  return verified?.status === 'submitted' && verified.task_id === String(taskId) && verified.outcome === 'accepted'
    && await currentShotVersion(account, target)
}

async function namedOutputWitness(ledger: JubianLedger, account: JubianClient, session: string, start: State,
  video: VideoState, source: Source, signal: AbortSignal, inspect: boolean) {
  const { choice, cwd } = start
  const { task, media, slot } = source
  if (!choice?.output || !cwd || !video.human || video.messageId !== choice.source || video.grantId !== choice.source
    || video.inherited || video.interrupted || video.clarify || video.conditions || video.projectRedirect || video.scopeNote
    || video.parkedEpisodes || video.parkedPack || video.pausedBudget || video.stoppedOrder || video.trialOrigin
    || video.projectCeilings?.length || video.previewRequest || !video.cwd || !sameVideoProjectDirectory(cwd, video.cwd)) return
  const range = nativeOrderFacts.scopedEpisodes(video, choice.source, false)
  const terms = range?.terms
  const [all, more] = choice.slots
  if (!range || !terms?.missing || !terms.title || !terms.modelId || !terms.resolution || !terms.selectedModel
    || terms.orientation || video.projectId !== media.scriptId || terms.project !== media.scriptId || !all || more
    || all.packs.length || all.task || all.result || all.episodes.length !== range.episodes.length
    || range.episodes.some((episode, index) => all.episodes[index] !== episode)) return
  const accepted = originalOutputOrder(choice, source)
  if (!accepted) return
  const seen = start.seen?.find(item => item.card === accepted.card || item.task === task.task_id)
  if (seen && seen.digest !== sourceReference(media.scriptId, accepted.card, task.task_id,
    slot.subtask_id, media.firstResultId, media.videoUrl)) return
  const root = ledger.root
  const path = contextPath(root, session, choice.source)
  const project = { scriptId: media.scriptId, projectDir: cwd }
  const witness = await readNamedProjectWitness(root, session, choice.source, terms.title, project, signal)
  if (!witness || await readEpisodeBytes(path + '.upscale', 256, signal)
    || (await readEpisodeBytes(path + '.pack', 256, signal))?.toString() !== scopeWitness(video)
    || !matchesTaskRecord((await readEpisodeBytes(actionPointer(root, session), 256 * 1024, signal))?.toString() ?? null,
      session, video)) return
  const directory = await recoveryProject(cwd, signal, 256 * 1024)
  const version = witness + directory.configSha256
  if (!inspect) return originalOutputMedia(directory, source) ? version : undefined
  const proof = await readOriginalOutput(ledger, session, choice.source, source, accepted, directory, signal)
  if (!proof || proof.target.model?.modelId !== terms.modelId || proof.target.model.resolution !== terms.resolution) return
  const config = await readEpisodeBytes(join(cwd, 'project_config.json'), 256 * 1024, signal)
  const local = config && nativeOrderFacts.scopeConfig.safeParse(stageJson(config.toString('utf8').replace(/^\uFEFF/u, '')))
  if (!local?.success || local.data.project_bible && !local.data.project_bible.title?.trim()) return
  await assertNamedVideoProject(root, session, video, { ...proof.target, readProjectTitle: async () => {
    const result = await account.request({ method: 'GET', path: '/aigc/script/' + String(media.scriptId), signal })
    const live = readProjectDetail(result.data)
    return live.script_id === media.scriptId ? live.name ?? undefined : undefined
  } })
  if (await confirmsOriginalOutput(account, ledger, task.task_id, proof, signal)) return version
}

async function submittedOutputMatches(ledger: JubianLedger, account: JubianClient, session: string, choice: NonNullable<State['choice']>,
  cwd: string, source: Source, signal: AbortSignal, inspect: boolean): Promise<boolean> {
  const accepted = originalOutputOrder(choice, source)
  if (!accepted) return false
  const directory = await recoveryProject(cwd, signal, 256 * 1024)
  const proof = await readOriginalOutput(ledger, session, choice.source, source, accepted, directory, signal)
  return !!proof && (!inspect || await confirmsOriginalOutput(account, ledger, source.task.task_id, proof, signal))
}

/**
 * Capture the original source and recheck the same HD selection at quote, reservation and dispatch.
 * @param handle - Session projection holding the current HD selection.
 * @param agent - Current operator-owned agent, if available.
 * @param taskId - Original generation task requested for HD.
 * @param ledger - Original order ledger and evidence root.
 * @param video - Current production-scope projection.
 * @param directory - Reads the current project directory for a live check.
 * @param signal - Cancellation for source and authorization reads.
 * @returns The selected result and a verification callback for the paid path.
 */
export function upscaleCheck(handle: ProjectionHandle<State> | undefined, agent: Agent | undefined, taskId: number | undefined,
  ledger: JubianLedger, video: ProjectionHandle<VideoState> | undefined, directory: () => string | undefined, signal: AbortSignal): {
  result: number | undefined
  verify: (account: JubianClient, client: JubianClient, source: Source,
    phase: 'quote' | 'reserve' | 'dispatch', limits?: VideoSourceOptions) => Promise<void>
} {
  const root = ledger.root
  const start = agent && handle?.stateOf(agent.session)
  let namedWitness: string | undefined
  const results = start?.choice?.slots.filter(item => item.task === taskId && item.result)
  const verify = async (account: JubianClient, client: JubianClient, source: Source,
    phase: 'quote' | 'reserve' | 'dispatch', limits?: VideoSourceOptions) => {
    const { task, original, media } = source
    const choice = start?.choice
    const label = inventoryVideoPack(task.task_name)
    const match = choice?.slots.find(item => (!item.task || item.task === task.task_id)
      && (!item.result || item.result === media.firstResultId)
      && (item.episodes.length ? item.episodes.includes(media.episodeCount) : !!item.task)
      && (!item.packs.length || label.pack !== undefined && item.packs.includes(label.pack)))
    if (!agent || !handle || agent.session.header.origin === 'subagent' || !start?.cwd || !isAbsolute(start.cwd)
      || start.goal && !start.goal.active || !choice || choice.project && choice.project !== media.scriptId || !match) {
      throw new JubianError('INVALID_ARGUMENT', '未核实当前高清选片覆盖该原片。保留原单，只读核对本人委托、项目和原任务，不扩集或换键。')
    }
    if (!original || task.script_id !== media.scriptId || task.episode_count !== media.episodeCount
      || label.episode !== null && label.episode !== media.episodeCount) {
      throw new JubianError('CONTRACT_CHANGED', '高清原片未能关联项目、集数和原生成任务。仅核对原单，勿改用相邻任务。')
    }
    const frozen = choice.frozen ?? (choice.readback ? start.seen?.map(item => item.digest) ?? [] : undefined)
    const card = source.slot.storyboard_id
    const mismatch = () => new JubianError('CONTRACT_CHANGED', '无法对应原先回读的任务及结果，先只读核对原片，不按新版本提交。')
    if (choice.readback && media.firstResultId !== media.parentResultId) throw mismatch()
    if (frozen && (!card || !frozen.includes(sourceReference(media.scriptId, card, task.task_id,
      source.slot.subtask_id, media.firstResultId, media.videoUrl)))) throw mismatch()
    const record = contextPath(root, agent.session.id, choice.source)
    const current = choice.output ? video?.stateOf(agent.session) : undefined
    const checkNamed = async (inspect: boolean) => {
      const witness = current && await namedOutputWitness(ledger, account, agent.session.id, start, current, source,
        signal, inspect).catch(() => { signal.throwIfAborted(); return undefined })
      if (!witness || namedWitness && witness !== namedWitness || video?.stateOf(agent.session) !== current) {
        throw new JubianError('INVALID_ARGUMENT', '无法核实本批补缺原片。只读核对原项目剧名、本轮原卡预览和已受理的生成原单，不换片或重发。')
      }
      namedWitness = witness
    }
    if (namedWitness || current?.board?.terms.missing && current.board.terms.title) {
      await checkNamed(phase !== 'reserve')
    } else {
      let binding = await readFile(record + '.upscale', 'utf8').catch(() => undefined)
      if (binding === undefined) {
        if (!choice.output || current && sameOutput(current, match.episodes, choice.source)
          && await readFile(record + '.pack', 'utf8').catch(() => undefined) === scopeWitness(current)) {
          binding = await readFile(record, 'utf8').catch(() => undefined)
        }
      }
      if (binding === undefined ? choice.output || !choice.project : binding !== JSON.stringify(String(media.scriptId))) {
        throw new JubianError('INVALID_ARGUMENT', '缺少同一项目的原始高清选片记录，先只读核对原项目、选片和任务归属。')
      }
      if (choice.output && !await submittedOutputMatches(ledger, account, agent.session.id, choice,
        start.cwd, source, signal, phase !== 'reserve')
        .catch(() => { signal.throwIfAborted(); return false })) {
        throw new JubianError('INVALID_ARGUMENT', '无法核实本批生成原单及回片。先只读核对本轮已受理任务，不使用旧片或重发。')
      }
    }
    if (phase !== 'reserve') await verifySource(account, source, match, signal, limits, choice.readback)
    if (phase === 'dispatch' && choice.readback && card) {
      const history = await readVideoSources(account, { script_id: media.scriptId, storyboard_id: card },
        limits ?? resolveVideoSourceOptions(), signal)
      const [current, extra] = history.sources
      const competing = history.tasks.some(row => row.task_id !== task.task_id
        && !(FAILED_STATUSES as readonly string[]).includes(row.status.trim().toLowerCase()))
      if (competing || !history.complete || !current || extra || current.task_id !== task.task_id
        || current.subtask_id !== source.slot.subtask_id || current.first_result_id !== media.firstResultId
        || current.video_url !== media.videoUrl) throw mismatch()
    }
    if (phase === 'dispatch' && (await projectOrders(account, media.scriptId, signal)).some(order =>
      order.parent_result_id === media.firstResultId || order.parent_result_id === media.parentResultId)) {
      throw new JubianError('CONTRACT_CHANGED', '原片已有高清单，先按原单核对状态及预留，不换键重发。')
    }
    await validateProjectBinding(start.cwd, media.scriptId)
    if (await account.readOfficialCredential() !== await client.readOfficialCredential()) {
      throw new JubianError('CONTRACT_CHANGED', '高清处理期间账号已切换，保留原任务待核对。')
    }
    if (namedWitness && phase === 'dispatch') await checkNamed(false)
    signal.throwIfAborted()
    if (pendingOperator(agent) || handle.stateOf(agent.session) !== start
      || !sameVideoProjectDirectory(start.cwd, directory() ?? '')) {
      throw new JubianError('INVALID_ARGUMENT', '高清委托或项目已有变化。先核对最新停改和原单，不重发。')
    }
  }
  return { result: results?.length === 1 ? results[0]?.result : undefined, verify }
}
