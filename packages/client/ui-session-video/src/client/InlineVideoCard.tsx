/** Video director cards that belong to recorded deliveries and settled generation results. */
import { Button, IconLoadingOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { UserMessageNode } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { SessionVideoSource } from '@deepseek-ai/dsh-session-video/types'
import type { VideoCardPlacement, VideoShared, VideoWorkspaceProps } from './face.ts'
import type { GeneratedVideoNode, GenerationProgressNode } from './generated-video-node.ts'
import { viewingTargets, type VideoViewRequestNode } from './video-view-request.ts'
import { parseVideoWorkspaceAddress, type VideoTarget, videoWorkspaceAddress } from './target-selection.ts'
import { videoEditions } from './video-editions.ts'
import { videoSelectionRule } from './user-text-rules.ts'
import { VideoWorkspace } from './VideoWorkspace.tsx'
import { ProjectShotDirector } from './ProjectShotDirector.tsx'
import studio from './StudioCards.module.css'
import inline from './VideoCard.module.css'

interface ReturnedShot {
  readonly target: Extract<VideoTarget, { kind: 'shot' }>
  readonly episode: number
  readonly shot: number
  readonly edition: number
  readonly requested: boolean
}

function inputBeforeDelivery(chat: ChatSnapshot, seq: number): UserMessageNode | undefined {
  const turn = chat.timeline.turnOrder.findLast((number) => {
    const location = chat.timeline.turns.get(number)
    return location?.start !== undefined && location.end !== undefined && location.start.seq < seq && seq < location.end.seq
  })
  return turn === undefined ? undefined : chat.nodes.turnDataSource(turn, 'user').getSnapshot().findLast(message => message.seq < seq)
}

function hasGeneratedDirector(chat: ChatSnapshot, sources: readonly SessionVideoSource[], path: string | null | undefined): boolean {
  if (path == null) return false
  const generated = sources.filter(item => item.origin === 'generated' && item.path === path && item.playbackUrl !== null)
  return generated.length > 0 && chat.nodes.values().some(node => isVideoResult(node)
    && generated.some(item => isOutputSource(item, node)))
}

type ChatRow = ReturnType<ChatSnapshot['nodes']['values']>[number]

function isVideoResult(node: ChatRow): node is GeneratedVideoNode {
  return node.kind === 'muse-generated-video'
}

function isGenerationProgress(node: ChatRow): node is GenerationProgressNode {
  return node.kind === 'muse-video-generation-progress'
}

function isOutputSource(source: SessionVideoSource, result: GeneratedVideoNode): boolean {
  return source.eventSeq === result.data.resultSeq && source.callId === result.data.callId
}

function requestedShots(input: UserMessageNode | undefined, sessionId: SessionId): readonly Extract<VideoTarget, { kind: 'shot' }>[] {
  return input?.content.flatMap((block) => {
    if (block.type !== 'text') return []
    const result: Extract<VideoTarget, { kind: 'shot' }>[] = []
    for (let match = videoSelectionRule.match(block.text, 0); match !== undefined;
      match = videoSelectionRule.match(block.text, match.end)) {
      if (match.data.sessionId !== sessionId) continue
      for (const item of match.data.items) {
        const target = parseVideoWorkspaceAddress(item.reviewLink)?.target
        if (target?.kind === 'shot') result.push(target)
      }
    }
    return result
  }) ?? []
}

function returnedShots(
  source: SessionVideoSource, sources: readonly SessionVideoSource[], requested: ReturnType<typeof requestedShots>,
): ReturnedShot[] {
  const version = source.version
  const playbackUrl = source.playbackUrl
  const episode = source.production?.episodeNumber
  if (version === null || playbackUrl === null || episode === undefined) return []
  return (source.production?.shotRanges ?? []).flatMap((range) => {
    const comparison = videoEditions(sources, source, range.shotNumber)
    if (comparison === null || comparison.current.number === 1) return []
    const { current } = comparison
    const earlierRecordings = comparison.items.filter(item => item.number < current.number
      && (source.path === null || source.path !== item.source.path)
      && (source.remoteUrl === null || source.remoteUrl !== item.source.remoteUrl))
    if (earlierRecordings.length === 0) return []
    const selected = requested.some(target => earlierRecordings.some(item => item.source.id === target.sourceId
      && item.source.version === target.sourceVersion && item.shotId === target.shotId
      && item.startSeconds === target.startSeconds && item.endSeconds === target.endSeconds))
    return [{ episode, shot: range.shotNumber, edition: current.number, requested: selected, target: {
      kind: 'shot', sourceId: source.id, sourceVersion: version, shotId: current.shotId,
      startSeconds: current.startSeconds, endSeconds: current.endSeconds,
    } }]
  })
}

type InlineVideoCardProps = VideoShared & Pick<VideoWorkspaceProps, 'sessionId' | 'useResource' | 'useInput' | 'inputActions'> & {
  readonly placement: Exclude<VideoCardPlacement, 'footer'>
  readonly source: SessionVideoSource | undefined
  readonly sources: readonly SessionVideoSource[]
  readonly requested: ReturnType<typeof requestedShots>
  readonly sourceUrl: string
  readonly label: string
}

/** Show the result director immediately with the source it belongs to.
 * @param props - Authorized media, transcript location, and the Session's video and composer controls.
 * @returns A persistent player and its result-specific controls.
 */
export function InlineVideoCard(props: InlineVideoCardProps) {
  const { sessionId, placement, source, sources, requested, sourceUrl, label, openWorkspace, useVideoCard, t } = props
  const request = useVideoCard(value => value?.placement === placement ? value : null)
  const cardClass = placement.startsWith('delivered:') ? `${inline.card} ${inline.delivered}` : inline.card
  const related = source === undefined ? [] : returnedShots(source, sources, requested)
  const chosen = related.filter(item => item.requested)
  const revisions = chosen.length === 0 ? related : chosen
  const first = revisions[0]
  const summary = (revision: ReturnedShot) => [t('episodeLabel', { episode: revision.episode }),
    t('authoredShot', { index: revision.shot }), t('revisionNumber', { number: revision.edition })].join(' · ')
  const compare = t('compareOriginal')
  return <div className={cardClass} data-muse-inline-video data-muse-revised-video={first === undefined ? undefined : true}>
    {first !== undefined && <div className={studio.revision}>
      <strong className={studio.revisionTitle}>{t('revisedDelivery')}</strong>
      {revisions.length === 1 && <span className={studio.revisionMeta}>{summary(first)}</span>}
      <div className={studio.revisionChoices}>
        {revisions.map(revision => <Button key={revision.target.shotId} variant="ghost" className={studio.revisionChoice}
          onClick={() => { openWorkspace(placement, { sessionId, target: revision.target, compareVersions: true }) }}>
          {revisions.length === 1 ? compare : `${summary(revision)} · ${compare}`}
        </Button>)}
      </div>
    </div>}
    {source?.playbackUrl == null
      ? <section className={inline.fallback} data-muse-video-director data-muse-video-workspace aria-label={t('director')}>
        <h2>{t('director')}</h2>
        <UnindexedVideo url={sourceUrl} label={label} />
      </section>
      : <VideoWorkspace {...props} director={{ placement, source }}
        navigation={request?.navigation ?? null} navigationKey={request?.revision ?? 0} />}
  </div>
}

function UnindexedVideo({ url, label }: { readonly url: string; readonly label: string }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const element = video.current
    if (element === null) return
    element.src = url
    return () => { element.pause(); element.removeAttribute('src'); element.load() }
  }, [url])
  return <video ref={video} className={inline.nativePlayer} src={url} aria-label={label} controls playsInline preload="metadata" />
}

/** Replace a delivered video's preview through the owner's chain slot.
 * @param props - Declared file coordinates and the shared Session store.
 * @returns A director card when this source has no director in the loaded Chat; native file actions remain with Deliverables.
 */
export function DeliveredVideoCard(props: PropsRuntime<'deliverables.video'> & VideoShared) {
  const sources = props.useResource<'session-video'>(videoWorkspaceAddress(props.sessionId)).value?.sources ?? []
  const source = sources.find(item => item.eventSeq === props.seq && item.presentedIndex === props.index)
  const input = props.useChat(chat => inputBeforeDelivery(chat, props.seq))
  const hasDirector = props.useChat(chat => hasGeneratedDirector(chat, sources, source?.path))
  if (hasDirector) return null
  return <InlineVideoCard {...props} placement={`delivered:${props.seq}:${props.index}`}
    source={source} sources={sources} requested={requestedShots(input, props.sessionId)} />
}

type GenerationRowProps = Pick<PropsRuntime<'conversation.chat.footer'>,
  'sessionId' | 'useResource' | 'useInput' | 'inputActions' | 'useChat'> & VideoShared

function indexVideoRows(nodes: readonly ChatRow[], sources: readonly SessionVideoSource[]) {
  const results = nodes.filter(isVideoResult)
  const submissions = nodes.filter(isGenerationProgress).sort((a, b) => a.anchorSeq - b.anchorSeq)
  const receipts = new Map<string, readonly string[]>()
  const states = new Map<string, NonNullable<GeneratedVideoNode['data']['observations']>[number]['status']>()
  for (const { data } of results.toSorted((a, b) => a.data.resultSeq - b.data.resultSeq)) {
    if (data.receipt !== undefined) receipts.set(data.receipt.requestKey, data.receipt.taskIds)
    for (const observation of data.observations ?? []) states.set(observation.taskId, observation.status)
  }
  for (const { data: { requestKey, taskIds } } of submissions) {
    if (requestKey !== undefined) receipts.set(requestKey, [...new Set([...(receipts.get(requestKey) ?? []), ...taskIds])])
  }
  const ownerByTask = new Map<string, string>()
  const ownerByRequest = new Map<string, string>()
  const ownedTasks = new Map<string, readonly string[]>()
  const hidden = new Set<string>()
  for (const submission of submissions) {
    const { requestKey, taskIds } = submission.data
    if (requestKey !== undefined && ownerByRequest.has(requestKey)) { hidden.add(submission.key); continue }
    if (requestKey !== undefined) ownerByRequest.set(requestKey, submission.key)
    const ids = [...new Set([...taskIds, ...(requestKey === undefined ? [] : receipts.get(requestKey) ?? [])])]
    const owned = ids.filter(task => !ownerByTask.has(task))
    if (ids.length > 0 && owned.length === 0) { hidden.add(submission.key); continue }
    for (const task of owned) ownerByTask.set(task, submission.key)
    ownedTasks.set(submission.key, owned)
  }
  const resultByCall = new Map(results.map(result => [result.data.callId, result]))
  const directOwners = new Map(submissions.filter(item => item.data.name === 'video_generate').map(item => [item.data.callId, item.key]))
  const clips: { readonly source: SessionVideoSource; readonly owner: string | undefined; readonly task: string | undefined }[] = []
  const seenUrls = new Set<string>()
  for (const source of sources) {
    if (source.origin !== 'generated' || source.presentedIndex !== null || source.playbackUrl === null || source.callId === null) continue
    if (source.remoteUrl !== null && seenUrls.has(source.remoteUrl)) continue
    if (source.remoteUrl !== null) seenUrls.add(source.remoteUrl)
    const result = resultByCall.get(source.callId)
    if (result === undefined || !isOutputSource(source, result)) continue
    const task = result.data.media?.find(media => media.url === source.remoteUrl)?.taskId
    const owner = task === undefined ? directOwners.get(source.callId) : ownerByTask.get(task)
    clips.push({ source, owner, task })
  }
  return { clips, hidden, ownedTasks, states }
}

function useVideoRows(props: GenerationRowProps & { readonly node: GeneratedVideoNode | GenerationProgressNode }) {
  const sources = props.useResource<'session-video'>(videoWorkspaceAddress(props.sessionId)).value?.sources ?? []
  const nodes = props.useChat(chat => chat.nodes.values())
  const rows = useMemo(() => indexVideoRows(nodes.some(node => node.key === props.node.key) ? nodes : [...nodes, props.node], sources),
    [nodes, props.node, sources])
  return { sources, ...rows }
}

function inputForNode(chat: ChatSnapshot, { location, anchorSeq }: GeneratedVideoNode | GenerationProgressNode):
  UserMessageNode | undefined {
  const turn = location.kind === 'turn' || location.kind === 'step' ? location.turn.turn : undefined
  return turn === undefined ? undefined : chat.nodes.turnDataSource(turn, 'user').getSnapshot().findLast(message => message.seq < anchorSeq)
}

function distinctMedia(sources: readonly SessionVideoSource[]) {
  const seen = new Set<string>()
  return sources.filter((source) => {
    const media = source.remoteUrl ?? source.path ?? source.id
    if (seen.has(media)) return false
    seen.add(media)
    return true
  })
}

function inputTitles(input: UserMessageNode | undefined): string {
  return input?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') ?? ''
}

function namedVideoSources(chat: ChatSnapshot | null, candidates: readonly SessionVideoSource[], node: VideoViewRequestNode) {
  const request = node.data.text.toLowerCase()
  const named = candidates.filter((source) => {
    const label = source.label.toLowerCase()
    const stem = label.replace(/\.[a-z0-9]{2,5}$/u, '')
    return [label, stem].some(value => value.length >= 3 && request.includes(value))
  })
  if (named.length > 0 || chat === null) return named
  const nodes = chat.nodes.values()
  const { clips } = indexVideoRows(nodes, candidates)
  return candidates.filter((source) => {
    const owner = clips.find(clip => clip.source.id === source.id)?.owner
    const anchor = nodes.find(item => (isGenerationProgress(item) && item.key === owner)
      || owner === undefined && isVideoResult(item) && isOutputSource(source, item))
    const input = anchor !== undefined && (isGenerationProgress(anchor) || isVideoResult(anchor))
      ? inputForNode(chat, anchor) : inputBeforeDelivery(chat, source.eventSeq)
    const text = inputTitles(input).toLowerCase()
    return node.data.titles.some(title => text.includes(`《${title.toLowerCase()}》`)
      || text.includes(`"${title.toLowerCase()}"`) || text.includes(`“${title.toLowerCase()}”`))
  })
}

function viewingCandidates(chat: ChatSnapshot | null, sources: readonly SessionVideoSource[], node: VideoViewRequestNode,
  targets: ReturnType<typeof viewingTargets>): { readonly items: readonly SessionVideoSource[]; readonly choiceRequired?: true } {
  if (node.data.references.length > 0) {
    return { items: sources.filter(source => source.eventSeq <= node.anchorSeq && source.playbackUrl !== null
      && targets.some(({ target, remoteUrl }) => source.id === target.sourceId && (source.version === target.sourceVersion
        || target.kind === 'source' && /^url:[a-f0-9]{64}$/u.test(target.sourceVersion) && source.status === 'local'
          && remoteUrl !== null && source.remoteUrl === remoteUrl))) }
  }
  const eligible = sources.filter(source => source.playbackUrl !== null && (source.eventSeq < node.anchorSeq
    || source.eventSeq === node.anchorSeq && source.origin === 'attachment'))
    .toSorted((left, right) => right.eventSeq - left.eventSeq)
  const attached = eligible.filter(source => source.eventSeq === node.anchorSeq)
  if (attached.length > 0) return { items: distinctMedia(attached) }
  const named = namedVideoSources(chat, eligible, node)
  if (named.length > 0) return { items: distinctMedia(named) }
  const related = distinctMedia(node.data.generated ? eligible.filter(source => source.origin === 'generated') : eligible)
  if (node.data.titles.length > 0) return { items: related, choiceRequired: true }
  return { items: node.data.mostRecent ? related.filter(source => source.eventSeq === related[0]?.eventSeq) : related }
}

/** Bring recorded footage into the Chat row beside the request that needs it.
 * @param props - Logged viewing intent, owning conversation and authorized video controls.
 * @returns A director for the resolved source or an in-place source choice.
 */
export function VideoViewRequestCard(props: GenerationRowProps & { readonly node: VideoViewRequestNode }) {
  const { projectId } = props.node.data
  return projectId === undefined ? <RecordedVideoViewRequestCard {...props} />
    : <div className={inline.card} data-muse-video-view-request>
      <ProjectShotDirector projectId={projectId} sessionId={props.sessionId} anchorSeq={props.node.anchorSeq}
        useResource={props.useResource} pixelsPerSecond={props.pixelsPerSecond} t={props.t} />
    </div>
}

function RecordedVideoViewRequestCard(props: GenerationRowProps & { readonly node: VideoViewRequestNode }) {
  const { node, sessionId, t, useInput, useResource, useChat, addVideoAttachment, refreshVideos } = props
  const resource = useResource<'session-video'>(videoWorkspaceAddress(sessionId))
  const chat = useChat(value => node.data.titles.length > 0 ? value : null)
  const phase = useInput(state => state.phase)
  const targets = useMemo(() => viewingTargets(node.data, sessionId), [node.data, sessionId])
  const { items: candidates, choiceRequired } = useMemo(() => viewingCandidates(chat, resource.value?.sources ?? [], node, targets),
    [chat, node, resource.value, targets])
  const [choice, setChoice] = useState<string>('')
  const chooseSource = candidates.length > 1 || (choiceRequired === true && candidates.length > 0)
  const source = chooseSource ? candidates.find(item => item.id === choice) : candidates[0]
  const target = targets.find(item => item.target.sourceId === source?.id)?.target
  const heading = t('picker')
  return <div className={inline.card} data-muse-video-view-request>
    {chooseSource && source === undefined && <section className={inline.fallback} aria-label={heading}>
      <select className={inline.requestPick} aria-label={heading} value=""
        onChange={(event) => { setChoice(event.currentTarget.value) }}>
        <option value="" disabled>{heading}</option>
        {candidates.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
    </section>}
    {source === undefined && candidates.length === 0 && <section className={inline.fallback} aria-label={t('library')}>
      <p className={inline.progress} role="status">{resource.status === 'failed' ? t('inventoryFailed')
        : resource.status !== 'live' ? t('loading') : node.data.references.length > 0 ? t('navigationStale') : t('empty')}</p>
      {resource.status === 'failed' && <Button size="sm" variant="ghost" onClick={refreshVideos}>{t('retry')}</Button>}
      {resource.status === 'live' && node.data.references.length === 0 && <Button size="sm" variant="ghost"
        disabled={phase !== 'plain'} onClick={addVideoAttachment}>{t('addVideo')}</Button>}
    </section>}
    {source !== undefined && <VideoWorkspace {...props} key={source.id}
      director={{ placement: `viewed:${node.anchorSeq}:${source.id}`, source }}
      navigation={target?.kind === 'shot' ? { sessionId, target } : null} navigationKey={0} />}
  </div>
}

function resultDirector(props: GenerationRowProps, source: SessionVideoSource, sources: readonly SessionVideoSource[],
  requested: ReturnType<typeof requestedShots>) {
  return source.playbackUrl === null ? null : <InlineVideoCard {...props} key={source.id} placement={`generated:${source.id}`}
    source={source} sources={sources} requested={requested} sourceUrl={source.playbackUrl} label={source.label} />
}

/** Show a result at its own event when its original submission is outside the loaded Chat.
 * @param props - Result node, authorized inventory reader and conversation controls.
 * @returns Directors for playable results without a loaded submission.
 */
export function GeneratedVideoCards(props: GenerationRowProps & { readonly node: GeneratedVideoNode }) {
  const { clips, sources } = useVideoRows(props)
  const input = props.useChat(chat => inputForNode(chat, props.node))
  const requested = requestedShots(input, props.sessionId)
  return <>{clips.filter(clip => clip.owner === undefined && isOutputSource(clip.source, props.node))
    .map(clip => resultDirector(props, clip.source, sources, requested))}</>
}

/** Replace the original submission's progress with the authorized director when its video becomes available.
 * @param props - Submission node, authorized inventory reader and conversation controls.
 * @returns The anchored generation card and any playable results it owns.
 */
export function GenerationProgressCard(props: GenerationRowProps & { readonly node: GenerationProgressNode }) {
  const { clips, sources, hidden, ownedTasks, states } = useVideoRows(props)
  const { node, t } = props
  const input = props.useChat(chat => inputForNode(chat, node))
  if (hidden.has(node.key)) return null
  const requested = requestedShots(input, props.sessionId)
  const ready = clips.filter(clip => clip.owner === node.key)
  const pending = (ownedTasks.get(node.key) ?? []).filter(task => !ready.some(clip => clip.task === task))
  const statuses = pending.map(task => states.get(task) ?? node.data.status)
  const status = statuses.includes('generating') ? 'generating' : statuses.includes('finishing') ? 'finishing'
    : statuses.includes('failed') ? 'failed' : node.data.status
  const message = t(status === 'submitting' ? 'generationSubmitting' : status === 'generating' ? 'generationRunning'
    : status === 'finishing' ? 'generationFinishing' : status === 'failed' ? 'generationFailed' : 'generationChecking')
  return <div className={inline.card} data-muse-video-generation={node.id}>
    {(ready.length === 0 || pending.length > 0) && <section className={inline.fallback} aria-label={t('generationTitle')}>
      <h2>{t('generationTitle')}</h2>
      <p className={inline.progress} role="status">
        {status !== 'failed' && status !== 'checking' && <IconLoadingOutlineRegular aria-hidden="true" />}
        {message}
      </p>
    </section>}
    {ready.map(clip => resultDirector(props, clip.source, sources, requested))}
  </div>
}
