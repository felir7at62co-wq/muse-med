// The edit card in a Bot's chat (tool `muse_cut_card`): what the host sends is made into what the card shows, and what the
// card hands over is made into what the host reads. No React and no network here, so a test can run it without a browser.

export const CUT_TOOL = 'muse_cut_card'

/**
 * The address of a route or file of the host, from the document the chat runs in.
 * @param {string} path - Relative to the page, as `/api/video` is.
 * @param {Record<string, string>} [params] - Query parameters.
 * @param {string} [base] - The address of the page.
 * @returns {string} The absolute address.
 */
export function hostUrl(path, params = {}, base = document.baseURI) {
  const url = new URL(path, base)
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
  return url.href
}

/**
 * Where the picture of a file in the project plays from: the host's session-bound video route.
 * @param {string} sessionId - The conversation.
 * @param {string} path - Absolute path of the file in the project.
 * @param {string} [base] - The address of the page.
 * @returns {string} The address the card plays.
 */
export function videoUrl(sessionId, path, base) {
  return hostUrl('api/video', { sessionId, path }, base)
}

/** The file a video address of {@link videoUrl} stands for; anything else is returned as it is. */
export function pathOfVideo(src) {
  try { return new URL(src).searchParams.get('path') ?? src } catch { return src }
}

/**
 * One episode as the host lists it, in the form the card takes.
 * @param {object} episode - The host's entry: number, state, shots, cues, video (a path), cut, versions.
 * @param {(path: string) => string} url - Turns a file path into the address the card plays.
 * @param {ReadonlySet<string>} [busy] - Segments that were asked for again and have no new version yet.
 * @param {number} [epoch] - Goes up when the card has to start the episode again from its cut (the cut on disk changed under it).
 * @returns {object} The card's episode. An episode whose picture is not ready is shown as being made, or, when the host lists the
 *   packages of its production plan, as a plan the card edits with placeholders.
 */
export function episodeOf(episode, url, busy = new Set(), epoch = 0) {
  const versions = Object.fromEntries(Object.entries(episode.versions ?? {}).map(([id, version]) => [id, { src: url(version.src), ms: version.ms }]))
  const ready = episode.state === 'done' && typeof episode.video === 'string'
  // Before the episode is finished, its production plan opens the card: placeholders for the packages, filled as each one arrives.
  const planned = !ready && Array.isArray(episode.packages) && episode.packages.length > 0
  const packages = Array.isArray(episode.packages)
    ? episode.packages.map(item => ({ ...item, ...(typeof item.video === 'string' ? { video: url(item.video) } : {}) }))
    : undefined
  // A placeholder segment has no file; only real files become addresses.
  const src = path => (path === '' ? '' : url(path))
  return {
    number: episode.number, state: ready ? 'done' : planned ? 'plan' : 'make',
    ...(planned ? { progress: Math.round(packages.filter(item => item.status === 'ready').length / packages.length * 100) } : {}),
    ...(ready ? { video: url(episode.video), shots: episode.shots, cues: episode.cues } : {}),
    ...(planned ? { shots: episode.shots, cues: episode.cues ?? [] } : {}),
    ...(packages === undefined ? {} : { packages }),
    ...((ready || planned) && episode.cut !== undefined ? { cut: { ...episode.cut, segments: episode.cut.segments.map(segment => ({ ...segment, src: src(segment.src) })) } } : {}),
    versions, busy: [...busy].filter(id => versions[id] === undefined), epoch,
    ...(ready && (episode.stale?.length ?? 0) > 0 ? { stale: true } : {}),
    ...(episode.byShot === true ? { byShot: true } : {}),
    ...(episode.place !== undefined ? { place: episode.place } : {}),
  }
}

/**
 * The cut the card saved, with the addresses of its pictures turned back into the files they play.
 * @param {object} cut - The card's cut state.
 * @returns {object} The same state with file paths for `src`.
 */
export function wireCut(cut) {
  return { ...cut, segments: cut.segments.map(segment => ({ ...segment, src: pathOfVideo(segment.src) })) }
}

/**
 * The episodes as the card starts them. A cut this card handed to the host stays the one an episode starts from until the host
 * has a newer one saved from somewhere else: what the host lists can be older than a save the card made a moment ago.
 * @param {readonly object[]} polled - The episodes as the host lists them, each with the cut saved on disk (and its revision).
 * @param {ReadonlyMap<number, object>} own - The last cut this card handed over for an episode, with file paths.
 * @param {ReadonlyMap<number, number>} known - The revision of the saved cut each episode's edits in this card are based on.
 * @returns {{ episodes: object[], superseded: number[] }} The episodes with the card's own cuts in their place, and the episodes
 *   whose own cut the host has replaced with a newer one (the card should forget it).
 */
export function withOwnCuts(polled, own, known) {
  const superseded = []
  const episodes = polled.map((episode) => {
    const mine = own.get(episode.number)
    if (mine === undefined) return episode
    if ((episode.cut?.revision ?? 0) > (known.get(episode.number) ?? 0)) { superseded.push(episode.number); return episode }
    return { ...episode, cut: mine }
  })
  return { episodes, superseded }
}

/**
 * Whether the card has to make its frame again. The chat can move a card while its frame is still loading the editor: the frame's
 * document is then replaced by the move, its script never finishes, and the card would stay empty for as long as it is in the page.
 * @param {{ connected: boolean, hasFrame: boolean, documentIsOwn: boolean }} now - Whether the element is in the page, whether a frame
 *   was made, and whether that frame still holds the document the card wrote into it.
 * @returns {boolean} True when the card should take its frame down and make a new one.
 */
export function needsNewFrame({ connected, hasFrame, documentIsOwn }) {
  return connected && (!hasFrame || !documentIsOwn)
}

/**
 * The video packages (`EPnn-P<n>`) the shots of a request belong to, so the Bot can find their storyboard cards.
 * @param {readonly {id: string, package?: number}[]} shots - The shots of the episode, as the host lists them.
 * @param {readonly string[]} ids - The shots of the request.
 * @returns {number[]} The package numbers, ascending, each once.
 */
export function packagesOf(shots, ids) {
  const found = shots.filter(shot => ids.includes(shot.id) && typeof shot.package === 'number').map(shot => shot.package)
  return [...new Set(found)].toSorted((left, right) => left - right)
}

/**
 * The message that asks the Bot to make one segment again. The cost goes through the usual confirm card of the video tool. A run of shots
 * of a video project names the ids Muse makes it with; the new clip comes back to the card by itself.
 * @param {{ episode: number, segment: string, shots: readonly string[], fromMs: number, ms: number,
 *   place?: { project_id: string, episode_id: string, shot_ids: readonly string[] } }} request - What the card asked for.
 * @param {readonly number[]} [packages] - The video packages the shots are in, when known.
 * @returns {string} The user message.
 */
export function regenerateText(request, packages = []) {
  const seconds = (request.ms / 1000).toFixed(1)
  if (request.place !== undefined) {
    const { project_id: projectId, episode_id: episodeId, shot_ids: shotIds } = request.place
    return `重新生成第 ${request.episode} 集的镜头 ${shotIds.join('、')}（视频项目 ${projectId}，分集 ${episodeId}，共 ${seconds} 秒），合成一条视频重做。`
  }
  const where = packages.length === 0 ? '' : `（它们在视频包 ${packages.map(number => `EP${String(request.episode).padStart(2, '0')}-P${number}`).join('、')} 里）`
  return `重新生成第 ${request.episode} 集的片段 ${request.segment}（镜头 ${request.shots.join('、')}，约 ${seconds} 秒${where}），这几个镜头合成一条视频重做。`
    + '先用剧变报价，等我在确认卡里点头再提交；做好下载到项目里后，调用 muse_cut_version 登记'
    + `（episode=${request.episode}，segment=${request.segment}），卡片会把这一段换成新版本。`
}

/**
 * What the composer shows when a segment is to be made again, and what the Bot reads once the person has written how to change it:
 * the episode and segment, where it lies in the edit, its shots and packages, its subtitle lines, and the request to change the shots'
 * prompts as the person says and make the segment again, with the price confirmed first.
 * @param {string} project - The project folder.
 * A run of shots of a video project (`place` set) is quoted as facts only: where it lies, its length, the ids Muse makes it again
 * with, and its lines; the money card before any submit is the person's say.
 * @param {{ episode: number, segment: string, shots: readonly string[], fromMs: number, ms: number, index?: number, atMs?: number,
 *   toMs?: number, lines?: readonly string[], place?: { project_id: string, episode_id: string, shot_ids: readonly string[] } }} request -
 *   What the card asked for; `atMs` and `toMs` are on the edited timeline.
 * @param {readonly number[]} [packages] - The video packages the shots are in, when known.
 * @returns {{ label: string, title: string, detail: string, body: string, text: string }} The composer summary and the text for the Bot.
 */
export function regenerationQuote(project, request, packages = []) {
  const episode = `第 ${request.episode} 集`
  if (request.place !== undefined) return shotsQuote(project, request, episode)
  const part = request.index === undefined ? `片段 ${request.segment}` : `第 ${request.index} 段`
  const range = request.atMs === undefined || request.toMs === undefined ? `约 ${secondsText(request.ms)} 秒` : `${secondsText(request.atMs)}–${secondsText(request.toMs)} 秒`
  const lines = request.lines ?? []
  const text = [
    `【剪辑卡·重新生成】${episode} · ${part}，剪辑后的 ${range}`,
    `项目：${project}`,
    ...(lines.length === 0 ? ['这段没有字幕'] : [`这段字幕：${lines.join(' / ')}`]),
    '用户在这条引用后面写的话，就是这一段要怎么改：照着改这几个镜头原来的提示词再重做；他没写要求，就先问他想怎么改，不要直接提交。',
    regenerateText(request, packages),
  ]
  return { label: `${episode} · ${part} · 重新生成`, title: `${episode} · ${part} · 重新生成`, detail: range, body: '', text: text.join('\n') }
}

/** {@link regenerationQuote} for a run of shots of a video project. */
function shotsQuote(project, request, episode) {
  const { project_id: projectId, episode_id: episodeId, shot_ids: shotIds } = request.place
  const count = shotIds.length
  const part = request.index === undefined ? `${count} 个镜头` : count > 1 ? `第 ${request.index}–${request.index + count - 1} 段` : `第 ${request.index} 段`
  const range = request.atMs === undefined || request.toMs === undefined ? '' : `剪辑后的 ${secondsText(request.atMs)}–${secondsText(request.toMs)} 秒，`
  const lines = request.lines ?? []
  const text = [
    `【剪辑卡·引用】${episode} · ${part}，${range}共 ${secondsText(request.ms)} 秒`,
    `项目：${project}`,
    `视频项目 ${projectId} · 分集 ${episodeId} · 镜头 ${shotIds.join('、')}`,
    ...(lines.length === 0 ? ['这段没有字幕'] : [`这段字幕：${lines.join(' / ')}`]),
  ]
  const title = `${episode} · ${part} · 引用`
  return { label: title, title, detail: `${secondsText(request.ms)} 秒`, body: '', text: text.join('\n') }
}

/**
 * What the card shows when the export request itself failed — no answer, a network error, a page reloaded mid-request. Without it the
 * card would keep saying it is exporting and keep the button grey until the page is reloaded.
 * @param {'video' | 'draft'} kind - What was asked for.
 * @param {unknown} error - What the request threw.
 * @param {(message: string) => string} [failed] - The words for a failure, around the host's reason.
 * @returns {{ status: 'failed', kind: string, message: string }} The failed state to show.
 */
export function exportFailure(kind, error, failed = message => message) {
  return { status: 'failed', kind, message: failed(error instanceof Error ? error.message : String(error)) }
}

/**
 * What the card shows after an export: the file it made, or why it made none.
 * @param {'video' | 'draft'} kind - What was asked for.
 * @param {{ output?: string, name?: string, path?: string, notes?: readonly string[], error?: string }} answer - The host's answer:
 *   a video names its `output`, a draft its `name` and folder `path`.
 * @param {(message: string) => string} [failed] - The words for a failure, around the host's reason.
 * @returns {{ status: 'done', kind: string, name: string, path: string, notes: string[] } | { status: 'failed', kind: string, message: string }}
 */
export function exportState(kind, answer, failed = message => message) {
  if (answer.error !== undefined) return { status: 'failed', kind, message: failed(answer.error) }
  const path = kind === 'video' ? answer.output : answer.path
  if (typeof path !== 'string' || path === '') return { status: 'failed', kind, message: failed('') }
  const name = kind === 'video' ? path.split(/[\\/]/u).pop() : answer.name
  return { status: 'done', kind, name: name ?? path, path, notes: [...(answer.notes ?? [])] }
}

const secondsText = ms => (ms / 1000).toFixed(1)

/**
 * What the composer shows for a citation from the edit card, and what the Bot reads when the message is sent: the episode and segment,
 * where it lies in the edit and in its video file, its shots and subtitle lines, and the saved cut, so the Bot does not have to guess
 * which stretch is meant.
 * @param {string} project - The project folder.
 * @param {{ episode: number, segment?: string, index?: number, fromMs: number, toMs: number, src?: string, srcInMs?: number, srcOutMs?: number,
 *   lines: readonly string[], shots: readonly string[] }} request - What the card cited.
 * @returns {{ label: string, title: string, detail: string, body: string, text: string }} The composer summary and the text for the Bot.
 */
export function citation(project, request) {
  const episode = `第 ${request.episode} 集`
  const part = request.index === undefined ? '整集' : `第 ${request.index} 段`
  const range = `${secondsText(request.fromMs)}–${secondsText(request.toMs)}`
  const cutFile = `${project.replace(/[\\/]+$/u, '')}/exports/cut/ep${String(request.episode).padStart(2, '0')}/cut.json`
  const lines = [
    `【剪辑卡引用】${episode} · ${part}，剪辑后的 ${range} 秒`,
    `项目：${project}`,
    `剪辑：${cutFile}（用户在卡片里剪过才有）`,
    ...(request.segment === undefined ? [] : [`片段编号：${request.segment}`]),
    ...(request.src === undefined ? [] : [`画面来源：${pathOfVideo(request.src)} 的 ${secondsText(request.srcInMs ?? 0)}–${secondsText(request.srcOutMs ?? 0)} 秒`]),
    ...(request.shots.length === 0 ? [] : [`镜头：${request.shots.join('、')}`]),
    ...(request.lines.length === 0 ? ['这段没有字幕'] : [`这段字幕：${request.lines.join(' / ')}`]),
  ]
  return { label: `${episode} · ${part}`, title: `${episode} · ${part}`, detail: `${range} 秒`, body: '', text: lines.join('\n') }
}
