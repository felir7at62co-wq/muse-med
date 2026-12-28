// The edit card in a Bot's chat. The tool `muse_cut_card` says which project it is for; the card itself is the bundle the host
// serves (/api/muse-cut/asset): the shot card (`shot-card.js`, integrations/muse-cut/shot-card). The earlier edit card
// (`edit-card.js`, integrations/muse-cut/card) is an optional standalone build. It runs in a frame of its own, so the
// styles it sets stay inside it. It reads the episodes from
// /api/muse-cut/episodes every few seconds (a new episode joins the list), saves each edit through /api/muse-cut/save, exports a
// video through /api/muse-cut/export or a 剪映 draft through /api/muse-cut/draft, opens what it made through /api/muse-cut/open,
// plays its pictures through /api/video, and asks the Bot for a segment to be made again with a message.
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CUT_TOOL, citation, episodeOf, exportFailure, exportState, hostUrl, needsNewFrame, packagesOf, pathOfVideo, regenerateText, regenerationQuote, videoUrl, wireCut, withOwnCuts } from './cut-card-model.js'
import { language, t } from './i18n.js'
import { quoteToInput } from './card-quote.js'
import { canReadLegacyCard, LegacyCardSummary, missingCardRoute } from './legacy-card.js'

export { CUT_TOOL }

const POLL_MS = 4000
const MIN_HEIGHT = 560
/** The card bundle the frame loads; `edit-card` is the earlier card, kept but not used. */
const CARD = 'shot-card'

const SHELL = '<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light dark"><link rel="stylesheet" href="%CSS%"><style>html,body,#root{margin:0;height:auto;overflow:visible;background:transparent}</style></head><body><div id="root"></div></body></html>'

const post = async (path, body) => {
  const response = await fetch(hostUrl(path), { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const answer = await response.json().catch(() => ({}))
  return response.ok ? answer : { ...answer, error: answer.error ?? `${response.status}`, status: response.status }
}

/**
 * Put the card into an element.
 * @param {HTMLElement} element - Where the frame goes.
 * @param {{ sessionId: string, project: string, send?: (text: string) => unknown, quote?: (citation: object) => unknown, note?: (text: string) => void,
 *   leaveFull?: () => void, unavailable?: () => void, ready?: () => void }} options - `unavailable` replaces a missing editor
 *   with the saved tool metadata. An active edit stays mounted if the host stops serving episodes.
 * @returns {(() => void) & { setFull: (full: boolean) => void }} Takes the card away; `setFull` tells the card it fills the window or not.
 */
export function mountCard(element, { sessionId, project, send, quote, note = () => undefined, leaveFull, unavailable, ready }) {
  let frame
  let observer
  let polling = false
  const controller = new AbortController()
  // The document the card wrote the editor into; a move of the card in the page replaces it, and the editor never loads there.
  let view
  const busy = new Map()
  // The revision of the saved cut each episode is based on, set when the card first sees the episode and after each save; a save names
  // it, so a card that is out of date cannot overwrite a newer cut. `epochs` makes the card start an episode again when that happens.
  const known = new Map()
  const epochs = new Map()
  const pending = new Map()
  const saving = new Set()
  // The last cut this card handed over for each episode: a card that is made again (the frame moved in the page) starts the
  // episode from it, not from the last list of the host, which may come from before the save.
  const own = new Map()
  let stopped = false
  let timer
  let card
  let latest = []
  // What the host says this machine can do, and the last export of each episode.
  let machine = { draft: false, canOpen: false, fileManager: null, library: [] }
  let full = false
  const exports = {}
  const url = path => videoUrl(sessionId, path)
  const setting = () => ({ language: language(), ...machine, full, exports: { ...exports } })
  const show = () => card?.update(latest.map(episode => episodeOf(episode, url, busy.get(episode.number), epochs.get(episode.number) ?? 0)), setting())
  const idle = async (episode) => { while (saving.has(episode)) await new Promise(resolve => setTimeout(resolve, 20)) }
  // The cut on disk is newer than the one the card started from: the card takes it and says so.
  const takeNewer = (episode, answer) => {
    own.delete(episode)
    known.set(episode, answer.revision ?? 0)
    epochs.set(episode, (epochs.get(episode) ?? 0) + 1)
    latest = latest.map(item => (item.number === episode ? { ...item, cut: answer.cut ?? undefined } : item))
    note(t('The cut of this episode was changed somewhere else; the card shows the newest one'))
    show()
  }
  // Saves of one episode go one after the other, each from the revision the one before made; edits that wait are merged into the last.
  const queueSave = (cut) => {
    own.set(cut.episode, wireCut(cut))
    latest = withOwnCuts(latest, own, known).episodes
    pending.set(cut.episode, cut)
    if (saving.has(cut.episode)) return
    saving.add(cut.episode)
    void (async () => {
      try {
        while (pending.has(cut.episode)) {
          const next = pending.get(cut.episode)
          pending.delete(cut.episode)
          const answer = await post('api/muse-cut/save', sessionBody({ cut: wireCut(next), base: known.get(cut.episode) }))
          if (answer.conflict === true) { pending.delete(cut.episode); takeNewer(cut.episode, answer) } else if (answer.error !== undefined) note(t('The cut could not be saved: {reason}', { reason: answer.error }))
          else {
            if (typeof answer.revision === 'number') known.set(cut.episode, answer.revision)
            // A segment whose video the host could not measure is still saved; the card says which one, and why, instead of failing.
            const unmeasured = Array.isArray(answer.unmeasured) ? answer.unmeasured : []
            if (unmeasured.length > 0) {
              const [first] = unmeasured
              note(t('The video of segment {name} could not be read, so the card cannot tell when it changes: {reason}', { name: pathOfVideo(first?.src ?? ''), reason: first?.reason ?? '' }))
            }
          }
        }
      } finally { saving.delete(cut.episode) }
    })()
  }
  const sessionBody = extra => ({ sessionId, project, ...extra })
  const soundUrl = path => hostUrl('api/muse-cut/sound', { sessionId, project, path })
  const host = {
    quote: () => null,
    cite: (request) => {
      if (quote === undefined) return
      void Promise.resolve().then(() => quote(citation(project, request))).catch((error) => { note(t('The quote could not reach the message box: {reason}', { reason: error instanceof Error ? error.message : String(error) })) })
    },
    library: async (kind) => {
      const response = await fetch(hostUrl('api/muse-cut/library', { sessionId, project, kind }), { credentials: 'same-origin' })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(body.error ?? `${response.status}`)
      return body.entries ?? []
    },
    fetchSound: async (kind, id) => {
      const answer = await post('api/muse-cut/fetch-sound', sessionBody({ kind, id }))
      if (answer.error !== undefined) throw new Error(answer.error)
      return { path: answer.path, src: soundUrl(answer.path), name: answer.name, ...(typeof answer.ms === 'number' ? { ms: answer.ms } : {}) }
    },
    soundUrl,
    versionHost: {
      versions: async (episodeId, shotId, signal) => {
        const response = await fetch(hostUrl('api/muse-cut/versions', { sessionId, project, episodeId, shotId }), { credentials: 'same-origin', signal })
        const answer = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(answer.error ?? `${response.status}`)
        if (answer?.shotId !== shotId || !Array.isArray(answer.versions)) throw new Error(t('Connection lost. Refresh to retry'))
        return answer
      },
      versionPreview: (episodeId, shotId, clipId) => hostUrl('api/muse-cut/version-preview', { sessionId, project, episodeId, shotId, clipId }),
      chooseVersion: async (episodeId, shotId, clipId, expectedClipId) => {
        const answer = await post('api/muse-cut/version-choose', sessionBody({ episodeId, shotId, clipId, expectedClipId }))
        if (answer?.error !== undefined) throw new Error(answer.error)
        if (typeof answer?.changed !== 'boolean' || (answer.previousId !== undefined && answer.previousId !== expectedClipId)) {
          throw new Error(t('Version not confirmed. Refresh before quoting.'))
        }
        return answer
      },
    },
    leaveFull: () => { leaveFull?.() },
    // Put a segment in the message box for the person to describe the change. Video-project references require that box.
    regenerate: (request) => {
      const shots = latest.find(episode => episode.number === request.episode)?.shots ?? []
      const packages = packagesOf(shots, request.shots)
      if (quote !== undefined) {
        void Promise.resolve().then(() => quote(regenerationQuote(project, request, packages, shots))).catch((error) => { note(t('The quote could not reach the message box: {reason}', { reason: error instanceof Error ? error.message : String(error) })) })
        return
      }
      if (request.place !== undefined) {
        note(t('The quote could not reach the message box: {reason}', { reason: t('Message box is not available') }))
        return
      }
      const set = busy.get(request.episode) ?? new Set()
      busy.set(request.episode, set.add(request.segment))
      show()
      void Promise.resolve(send?.(regenerateText(request, packages)))
        .catch((error) => { set.delete(request.segment); show(); note(t('The request could not reach the Bot: {reason}', { reason: error instanceof Error ? error.message : String(error) })) })
    },
    save: queueSave,
    export: (cut, kind = 'video') => {
      own.set(cut.episode, wireCut(cut))
      latest = withOwnCuts(latest, own, known).episodes
      exports[cut.episode] = { status: 'running', kind }
      show()
      const path = kind === 'draft' ? 'api/muse-cut/draft' : 'api/muse-cut/export'
      const failed = reason => (kind === 'draft' ? t('The 剪映 draft was not made: {reason}', { reason }) : t('The video was not exported: {reason}', { reason }))
      void idle(cut.episode).then(() => post(path, sessionBody({ cut: wireCut(cut), base: known.get(cut.episode) }))).then((answer) => {
        if (answer.conflict === true) { delete exports[cut.episode]; takeNewer(cut.episode, answer); return }
        if (typeof answer.revision === 'number') known.set(cut.episode, answer.revision)
        exports[cut.episode] = answer.needsDraftsRoot === true
          ? { status: 'failed', kind, message: t('Choose the 剪映 draft folder first: ask Muse to set it') }
          : exportState(kind, answer, failed)
        show()
      }).catch((error) => {
        // A request that never came back is a failed export too: the card must stop saying it is exporting and say why, or the button
        // stays grey until the page is reloaded.
        exports[cut.episode] = exportFailure(kind, error, failed)
        show()
      })
    },
    open: (file, action) => {
      void post('api/muse-cut/open', sessionBody({ path: file, action })).then((answer) => {
        if (answer.error !== undefined) note(t('The file could not be opened: {reason}', { reason: answer.error }))
      })
    },
    reset: (episode) => {
      pending.delete(episode)
      own.delete(episode)
      void idle(episode).then(() => post('api/muse-cut/reset', sessionBody({ episode }))).then((answer) => {
        if (answer.error !== undefined) { note(t('The episode could not start again: {reason}', { reason: answer.error })); return }
        known.set(episode, 0)
        epochs.set(episode, (epochs.get(episode) ?? 0) + 1)
        latest = latest.map(item => (item.number === episode ? { ...item, cut: undefined, stale: undefined } : item))
        show()
      })
    },
  }
  const load = async () => {
    try {
      const response = await fetch(hostUrl('api/muse-cut/episodes', { sessionId, project }), {
        credentials: 'same-origin', signal: controller.signal, cache: 'no-store',
      })
      if (stopped) return
      if (!response.ok) return pause(missingCardRoute(response.status))
      const body = await response.json()
      if (stopped) return
      if (!Array.isArray(body?.episodes) || (body.project !== undefined && body.project !== project)) return pause(true)
      machine = { draft: body.draft === true, canOpen: body.desktop?.open === true, fileManager: body.desktop?.fileManager ?? null,
        library: Array.isArray(body.library) ? body.library.filter(kind => kind === 'bgm' || kind === 'sfx') : [] }
      for (const episode of body.episodes) if (episode.state === 'done' && !known.has(episode.number)) known.set(episode.number, episode.cut?.revision ?? 0)
      const merged = withOwnCuts(body.episodes, own, known)
      for (const number of merged.superseded) own.delete(number)
      latest = merged.episodes
      // Probe the real episodes route before loading the frame's script and stylesheet.
      if (!polling) return keep()
      show()
    } catch {
      if (!stopped) pause(false)
      return
    }
    if (!stopped) timer = setTimeout(load, POLL_MS)
  }
  const start = () => {
    const win = frame?.contentWindow
    if (typeof win?.EditCard?.mount !== 'function') return pause(true)
    // The timeline asks this for the frames and the sound of a clip; only pictures the host plays can have them.
    const preview = kind => src => hostUrl(`api/muse-cut/${kind}`, { sessionId, project, path: pathOfVideo(src) })
    win.museClipPreview = { previewable: src => typeof src === 'string' && src.includes('/api/video?'), filmstrip: preview('filmstrip'), waveform: preview('waveform') }
    card = win.EditCard.mount(win.document.getElementById('root'), { episodes: [], host, setting: setting() })
    const mine = frame
    // The frame takes the height the card needs: an episode with many subtitle lines makes it taller, and a shorter one makes it shorter
    // again. Only the card's own content counts, so the frame cannot grow by its own height.
    const fit = () => { mine.style.height = `${Math.max(MIN_HEIGHT, win.document.body.getBoundingClientRect().height)}px` }
    if (win.ResizeObserver === undefined) fit()
    else {
      observer = new win.ResizeObserver(fit)
      observer.observe(win.document.body)
    }
    show()
    if (!polling) {
      polling = true
      ready?.()
      timer = setTimeout(load, POLL_MS)
    }
  }
  const takeDown = () => {
    observer?.disconnect()
    observer = undefined
    view = undefined
    try { card?.destroy() } catch (error) { note(t('The edit card did not close cleanly: {reason}', { reason: error instanceof Error ? error.message : String(error) })) }
    card = undefined
    frame?.remove()
    frame = undefined
  }
  // The frame is made when the element stands in the page: the chat keeps a card in a detached element until its bubble exists, and a
  // frame that is moved in the page loads again and loses what was written into it, so it is made again when that happens.
  const setup = () => {
    frame = document.createElement('iframe')
    frame.className = 'bt-cut-frame'
    frame.title = t('Edit card')
    frame.style.cssText = `width:100%;height:${MIN_HEIGHT}px;border:0;display:block;background:transparent`
    element.append(frame)
    const doc = frame.contentDocument
    view = doc
    doc.open()
    doc.write(SHELL.replace('%CSS%', hostUrl('api/muse-cut/asset', { name: `${CARD}.css` })))
    doc.close()
    const script = doc.createElement('script')
    script.src = hostUrl('api/muse-cut/asset', { name: `${CARD}.js` })
    // A detached frame can finish after a newer frame has replaced it.
    const current = () => !stopped && view === doc && frame?.contentDocument === doc
    script.onload = () => {
      if (!current()) return
      try { start() } catch { pause(true) }
    }
    script.onerror = () => { if (current()) pause(true) }
    doc.head.append(script)
  }
  let watch
  const keep = () => {
    if (stopped) return
    // The frame still holds the document the card wrote into it: a move of the card in the page replaces it, and then the script the card
    // wrote there never finishes, so a frame is made again rather than left empty. A frame that has loaded is kept as it is.
    const documentIsOwn = view !== undefined && frame?.contentWindow?.document === view
    if (needsNewFrame({ connected: element.isConnected, hasFrame: frame !== undefined, documentIsOwn })) {
      takeDown()
      setup()
    }
    if (!stopped) watch = setTimeout(keep, 250)
  }
  const stop = () => {
    if (stopped) return
    stopped = true
    controller.abort()
    clearTimeout(timer)
    clearTimeout(watch)
    takeDown()
  }
  const pause = (missing) => {
    if (polling && (own.size > 0 || !missing)) {
      // Preserve edits if the connection fails, but never retry a dead route in the background.
      clearTimeout(timer)
      clearTimeout(watch)
      note(t('Connection lost. Refresh to retry'))
      return
    }
    stop()
    if (unavailable) unavailable()
    else note(t('The edit card is not installed'))
  }
  stop.setFull = (value) => {
    full = value === true
    show()
  }
  if (canReadLegacyCard(sessionId)) void load()
  else pause(true)
  return stop
}

/**
 * @param {object} props - The tool result and its conversation's actions.
 * @returns {object | null} The editor or a summary of the saved project and episode.
 */
export function CutCard({ block, hold, cutSession, cutSend, inputActions, full = false, setFull }) {
  const meta = block?.meta
  const project = meta?.kind === CUT_TOOL && typeof meta.project === 'string' ? meta.project : undefined
  useLayoutEffect(() => {
    hold(project !== undefined)
    return () => hold(false)
  }, [hold, project])
  if (project === undefined) return null
  const episode = meta.episode
  if (!canReadLegacyCard(cutSession)) return h(LegacyCardSummary, { title: t('Edit card'), project, episode })
  return h(LiveCutCard, { key: JSON.stringify([cutSession, project]), project, episode, cutSession, cutSend, inputActions, full, setFull })
}

function LiveCutCard({ project, episode, cutSession, cutSend, inputActions, full, setFull }) {
  const box = useRef(null)
  const [text, setText] = useState('')
  const [phase, setPhase] = useState('loading')
  const mounted = useRef(null)
  const leave = useRef(setFull)
  const input = useRef(inputActions)
  useLayoutEffect(() => {
    leave.current = setFull
    input.current = inputActions
  }, [setFull, inputActions])
  useEffect(() => {
    if (box.current === null) return undefined
    const stop = mountCard(box.current, { sessionId: cutSession, project, send: cutSend, quote: citation => {
      if (!quoteToInput(input.current, citation)) throw new Error(t('Message box is not available'))
    }, note: setText, leaveFull: () => leave.current?.(false), ready: () => setPhase('ready'), unavailable: () => setPhase('history') })
    mounted.current = stop
    return () => { mounted.current = null; stop() }
  }, [project, cutSession])
  // Full screen is the block's style; the card inside its frame is told, so it lays itself out over the window.
  useEffect(() => { mounted.current?.setFull(full) }, [full])
  if (phase === 'history') return h(LegacyCardSummary, { title: t('Edit card'), project, episode })
  // In full screen the frame fills the block, so the card's own wrappers take its whole height.
  return h('div', { className: 'bt-cut-card', style: full ? { height: '100%', display: 'flex', flexDirection: 'column' } : undefined },
    phase === 'loading' ? h('div', { className: 'bt-ac-empty', role: 'status' }, t('Edit card'), ' · ', t('Refreshing…')) : null,
    h('div', { ref: box, style: full ? { flex: 1, minHeight: 0 } : undefined }),
    text === '' ? null : h('div', { className: 'bt-cut-note', style: { fontSize: 12, opacity: 0.8, padding: '6px 2px 0' } }, text))
}
