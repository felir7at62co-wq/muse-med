// An archived muse_asset_card call names a project. Only hosts with live card routes can select or quote images.
import { createElement as h, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ASSET_TOOL, CATEGORIES, aspectOf, generateText, madeOf, money, pickedOf, quoteOf, requestIdOf, spentOf, stateOf, summaryOf } from './asset-card-model.js'
import { hostUrl } from './cut-card-model.js'
import { t } from './i18n.js'
import { canReadLegacyCard, LegacyCardSummary, missingCardRoute } from './legacy-card.js'

export { ASSET_TOOL }

const FAST_MS = 2500
const SLOW_MS = 10_000
// A request the Bot has not turned into images within this time stops showing as asked.
const ASKED_MS = 120_000

const svg = (paths, extra = null) => h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
  ...paths.map(d => h('path', { key: d, d })), extra)
const GLYPHS = {
  character: () => svg(['M4 21a8 8 0 0 1 16 0'], h('circle', { cx: 12, cy: 8, r: 4 })),
  scene: () => svg(['M3 20l6-9 4 6 3-4 5 7z'], h('circle', { cx: 17, cy: 6, r: 2 })),
  prop: () => svg(['M14 4l6 6-9 9H5v-6z', 'M12 6l6 6']),
  poster: () => svg(['M9 16h6'], h('rect', { x: 6, y: 3, width: 12, height: 18, rx: 1.5 })),
}
const AgainIcon = () => svg(['M20 11a8 8 0 1 0-2.3 5.7', 'M20 4v7h-7'])
const QuoteIcon = () => svg(['M10 7H6a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h3v1a3 3 0 0 1-3 3', 'M20 7h-4a2 2 0 0 0-2 2v3a2 2 0 0 0 2 2h3v1a3 3 0 0 1-3 3'])

// A successful HTTP response alone cannot identify the saved image. Never use the "latest" fallback
// for a broken explicit selection, or accept another file with the same version number as a receipt.
function confirmedCard(body, project, choice) {
  const card = body?.card
  if (!Array.isArray(card?.items) || body.error !== undefined || (body.project !== undefined && body.project !== project)) return false
  if (card.title !== undefined && typeof card.title !== 'string') return false
  const ids = new Set()
  for (const item of card.items) {
    if (typeof item?.id !== 'string' || ids.has(item.id) || typeof item.name !== 'string' || !Array.isArray(item.versions)) return false
    if (!CATEGORIES.some(entry => entry.key === item.category) || (item.ratio !== undefined && typeof item.ratio !== 'string')) return false
    ids.add(item.id)
    const versions = new Set()
    for (const version of item.versions) {
      if (!Number.isSafeInteger(version?.n) || versions.has(version.n)) return false
      versions.add(version.n)
      if (!['done', 'making', 'failed'].includes(version.state)) return false
      if (version.state === 'done' && (typeof version.file !== 'string' || !version.file)) return false
      if (version.reason !== undefined && typeof version.reason !== 'string') return false
    }
    if (item.picked !== undefined && pickedOf(item)?.n !== item.picked) return false
  }
  if (!choice) return true
  const item = card.items.find(each => each.id === choice.id)
  const picked = item && pickedOf(item)
  return item?.picked === choice.version.n && picked?.file === choice.version.file && picked?.ref === choice.version.ref
}

// Where the version in use stands in the drama's 剧变 asset library; posters have no place there.
function jubianMark(item, version) {
  const jubian = version?.jubian
  if (item.category === 'poster' || jubian === undefined) return null
  if (jubian.state === 'done') return h('span', { className: 'bt-ac-jb ok', title: jubian.asset_id ? `ID ${jubian.asset_id}` : undefined }, t('In 剧变'))
  if (jubian.state === 'syncing') return h('span', { className: 'bt-ac-jb' }, t('Saving to 剧变'))
  if (jubian.state === 'no-project') return h('span', { className: 'bt-ac-jb' }, t('No 剧变 project'))
  return h('span', { className: 'bt-ac-jb bad', title: jubian.reason ?? '' }, t('Not saved to 剧变'))
}

/**
 * @param {object} props - The tool call and its conversation's actions.
 * @returns {object | null} The card for this project, or nothing until the project is known.
 */
export function AssetCard({ block, hold, assetSession, assetSend, inputActions }) {
  const meta = block?.meta
  const project = meta?.kind === ASSET_TOOL && typeof meta.project === 'string' ? meta.project : undefined
  useLayoutEffect(() => {
    hold(project !== undefined)
    return () => hold(false)
  }, [hold, project])
  if (project === undefined) return null
  if (!canReadLegacyCard(assetSession)) return h(LegacyCardSummary, { title: t('Asset card'), project })
  // A new session or project must not inherit the previous card's data, selection or pending confirmation.
  return h(LiveAssetCard, { key: JSON.stringify([assetSession, project]), project, assetSession, assetSend, inputActions })
}

function LiveAssetCard({ project, assetSession, assetSend, inputActions }) {
  const [view, setView] = useState({ phase: 'loading', card: null })
  const [note, setNote] = useState('')
  const [category, setCategory] = useState(null)
  const [selected, setSelected] = useState(null)
  const [confirm, setConfirm] = useState(null)
  // Assets asked of the Bot that show no new version yet: id → when they were asked, with the number of versions they had.
  const [asked, setAsked] = useState({})
  const askedRef = useRef(asked)
  useLayoutEffect(() => { askedRef.current = asked }, [asked])
  const image = path => hostUrl('api/muse-asset/image', { sessionId: assetSession, project, path })

  useEffect(() => {
    const scope = { sessionId: assetSession, project }
    let current
    let request
    let timer
    let awaitingPick
    const update = (phase, card = current?.card ?? null) => {
      // A second click may arrive before React commits the disabled buttons. Only the last
      // published view can act, even in that window or while a previous view is unmounting.
      const next = { phase, card, isCurrent: () => current === next, load }
      current = next
      setView(next)
    }
    // One owner serializes picks and polling. A click invalidates even a poll whose response
    // has arrived but whose body is still being decoded. Only a read can recover an uncertain write.
    const load = async (choice) => {
      clearTimeout(timer)
      request?.abort()
      request = new AbortController()
      const { signal } = request
      if (choice) {
        awaitingPick = choice.id
        update('saving')
      } else if (current?.phase !== 'ready') update('loading')
      const failed = choice ? 'unconfirmed' : 'unavailable'
      let body
      try {
        const response = choice
          ? await fetch(hostUrl('api/muse-asset/pick'), {
            method: 'POST', credentials: 'same-origin', signal, headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...scope, id: choice.id, n: choice.version.n }),
          })
          : await fetch(hostUrl('api/muse-asset/card', scope), { credentials: 'same-origin', cache: 'no-store', signal })
        if (signal.aborted) return
        if (missingCardRoute(response.status) || response.headers?.get('content-type')?.startsWith('text/html')) return update('history', null)
        if (!response.ok) return update(failed)
        body = await response.json()
      } catch {
        if (!signal.aborted) update(failed)
        return
      }
      if (signal.aborted) return
      if (!confirmedCard(body, project, choice)) return update(failed)
      // Older manifests may omit a selection and display the newest image. That default cannot
      // resolve a lost receipt. A refresh must identify the saved version or remove the asset.
      if (awaitingPick !== undefined && body.card.items.some(item => item.id === awaitingPick && item.picked === undefined)) {
        return update('unconfirmed')
      }
      awaitingPick = undefined
      update('ready', body.card)
      setNote('')
      const now = Date.now()
      const still = Object.fromEntries(Object.entries(askedRef.current).filter(([id, mark]) => {
        const item = body.card.items.find(each => each.id === id)
        return item !== undefined && item.versions.length === mark.versions && now - mark.at < ASKED_MS
      }))
      setAsked(still)
      const fast = body.card.items.some(item => stateOf(item) === 'making') || Object.keys(still).length > 0
      timer = setTimeout(() => void load(), fast ? FAST_MS : SLOW_MS)
    }
    void load()
    return () => { current = undefined; request?.abort(); clearTimeout(timer) }
  }, [project, assetSession])

  const { card, phase } = view
  const locked = phase !== 'ready'
  const canAct = () => !locked && view.isCurrent()
  if (phase === 'history') return h(LegacyCardSummary, { title: t('Asset card'), project })
  const needsRead = phase === 'unconfirmed' || phase === 'unavailable'
  const message = phase === 'unconfirmed' ? t('Version not confirmed. Refresh before quoting.')
    : phase === 'unavailable' ? t('Could not load the saved assets.')
      : phase === 'saving' ? t('Saving…') : phase === 'loading' ? t('Refreshing…') : note
  const notice = message === '' ? null : h('div', { className: 'bt-ac-note', role: 'status' }, message,
    needsRead ? h('button', { type: 'button', className: 'bt-ac-btn', onClick: () => {
      if (view.isCurrent()) void view.load()
    } }, t('Refresh')) : null)
  if (card === null) return h('div', { className: 'bt-ac bt-ac-empty' }, t('Asset card'), notice)

  const items = card.items
  const sum = summaryOf(card)
  const shown = selected === null ? undefined : items.find(item => item.id === selected)
  const busy = item => stateOf(item) === 'making' || asked[item.id] !== undefined

  const ask = (list) => {
    if (!canAct()) return
    const fen = list.some(item => typeof item.quote_fen !== 'number') ? null : list.reduce((total, item) => total + item.quote_fen, 0)
    const at = Date.now()
    setAsked(current => ({ ...current, ...Object.fromEntries(list.map(item => [item.id, { at, versions: item.versions.length }])) }))
    setConfirm(null)
    void Promise.resolve(assetSend?.(generateText({ project, items: list, fen, requestId: requestIdOf(at) }))).catch((error) => {
      setAsked(current => Object.fromEntries(Object.entries(current).filter(([id]) => !list.some(item => item.id === id))))
      setNote(t('The request could not reach the Bot: {reason}', { reason: error instanceof Error ? error.message : String(error) }))
    })
  }
  const pick = (item, version) => {
    if (!canAct() || item.picked === version.n) return
    setConfirm(null)
    void view.load({ id: item.id, version })
  }
  const quote = (item) => {
    if (!canAct()) return
    const { text, summary } = quoteOf(item, pickedOf(item))
    inputActions?.insertQuote?.(text, summary)
  }

  const open = sum.open.filter(item => !busy(item))
  const openFen = open.some(item => typeof item.quote_fen !== 'number') ? null : open.reduce((total, item) => total + item.quote_fen, 0)
  const head = h('div', { className: 'bt-ac-head' },
    h('b', { className: 'bt-ac-title' }, card.title ?? t('Asset card')),
    h('span', { className: 'bt-ac-sp' }),
    h('span', { className: 'bt-ac-bar', role: 'img', 'aria-label': `${sum.done}/${sum.total}` },
      ...CATEGORIES.map(each => h('i', { key: each.key, style: { width: `${sum.total === 0 ? 0 : sum.byCategory[each.key].done / sum.total * 100}%`, background: each.color } }))),
    h('span', { className: 'bt-ac-num bt-ac-dim' }, `${sum.done}/${sum.total}`),
    sum.spent > 0 ? h('span', { className: 'bt-ac-num' }, money(sum.spent)) : null,
    open.length > 0 && confirm === null
      ? h('button', { type: 'button', className: 'bt-ac-btn bt-ac-primary', disabled: locked, onClick: () => setConfirm({ items: open }) },
        h(AgainIcon), h('span', null, t('Generate all')), h('span', { className: 'bt-ac-num bt-ac-soft' }, [String(open.length), money(openFen)].filter(Boolean).join(' · ')))
      : null)

  const confirmRow = confirm === null ? null : (() => {
    const fen = confirm.items.some(item => typeof item.quote_fen !== 'number') ? null : confirm.items.reduce((total, item) => total + item.quote_fen, 0)
    const words = confirm.items.length === 1 ? confirm.items[0].name : t('{count} assets', { count: confirm.items.length })
    return h('div', { className: 'bt-ac-confirm' },
      h('span', null, h('b', null, words), fen === null ? null : h('b', { className: 'bt-ac-num bt-ac-price' }, ` · ${money(fen)}`)),
      h('span', { className: 'bt-ac-sp' }),
      h('button', { type: 'button', className: 'bt-ac-btn', onClick: () => setConfirm(null) }, t('Cancel')),
      h('button', { type: 'button', className: 'bt-ac-btn bt-ac-primary', disabled: locked, onClick: () => ask(confirm.items) }, t('Generate')))
  })()

  const chips = h('div', { className: 'bt-ac-cats' },
    h('button', { type: 'button', className: `bt-ac-cat bt-ac-all${category === null ? ' on' : ''}`, onClick: () => setCategory(null) }, t('All'), h('span', { className: 'bt-ac-num' }, String(sum.total))),
    ...CATEGORIES.filter(each => sum.byCategory[each.key].total > 0).map(each => h('button', { type: 'button', key: each.key, className: `bt-ac-cat${category === each.key ? ' on' : ''}`, style: { '--c': each.color }, onClick: () => setCategory(each.key) },
      GLYPHS[each.key](), t(each.label), h('span', { className: 'bt-ac-num' }, String(sum.byCategory[each.key].total)))))

  const tile = (item) => {
    const state = stateOf(item)
    const version = pickedOf(item)
    const made = madeOf(item)
    const failed = state === 'failed' ? item.versions.at(-1) : undefined
    const spent = spentOf(item)
    return h('button', { type: 'button', key: item.id, className: `bt-ac-tile${selected === item.id ? ' on' : ''}`, onClick: () => setSelected(item.id), 'aria-label': item.name },
      h('span', { className: 'bt-ac-pic', style: { aspectRatio: aspectOf(item) } },
        version === undefined ? null : h('img', { src: image(version.file), alt: '', loading: 'lazy', draggable: false }),
        busy(item) ? h('span', { className: 'bt-ac-making' }, version === undefined ? h('span', null, t('Making')) : null) : null,
        version === undefined && !busy(item) && failed === undefined ? h('span', { className: 'bt-ac-wait', style: { color: CATEGORIES.find(each => each.key === item.category)?.color } }, GLYPHS[item.category]?.()) : null,
        failed !== undefined && !busy(item) ? h('span', { className: 'bt-ac-fail' }, h('b', null, '✕'), failed.reason ?? '') : null,
        made.length > 1 ? h('span', { className: 'bt-ac-dots' }, ...made.map(each => h('i', { key: each.n, className: each.n === version?.n ? 'on' : '' }))) : null),
      h('span', { className: 'bt-ac-meta' }, h('span', { className: 'bt-ac-name' }, item.name), spent > 0 ? h('span', { className: 'bt-ac-num bt-ac-dim' }, money(spent)) : null))
  }

  const wall = h('div', { className: 'bt-ac-wall' }, items.length === 0
    ? h('div', { className: 'bt-ac-none' }, t('No assets yet'))
    : CATEGORIES.filter(each => (category === null || category === each.key) && sum.byCategory[each.key].total > 0).map(each => {
      const list = items.filter(item => item.category === each.key)
      return h('section', { key: each.key, className: `bt-ac-sec bt-ac-${each.key}`, style: { '--c': each.color } },
        h('h3', null, h('i'), t(each.label), h('span', { className: 'bt-ac-num' }, `${sum.byCategory[each.key].done}/${list.length}`)),
        h('div', { className: `bt-ac-grid${each.key === 'poster' ? ' bt-ac-posters' : ''}` }, ...list.map(tile)))
    }))

  const bar = shown === undefined ? null : (() => {
    const state = stateOf(shown)
    const made = madeOf(shown)
    const version = pickedOf(shown)
    const label = made.length > 0 ? t('Another version') : state === 'failed' ? t('Retry') : t('Generate')
    return h('div', { className: 'bt-ac-sel' },
      h('span', { className: 'bt-ac-glyph', style: { color: CATEGORIES.find(each => each.key === shown.category)?.color } }, GLYPHS[shown.category]?.()),
      h('b', { className: 'bt-ac-selname' }, shown.name),
      made.length === 0 ? null : h('span', { className: 'bt-ac-vers' }, ...made.map(each => h('button', { type: 'button', key: each.n, className: each.n === version?.n ? 'on' : '', disabled: locked, 'aria-pressed': each.n === version?.n, onClick: () => pick(shown, each), 'aria-label': t('Version {n}', { n: each.n }), title: t('Version {n}', { n: each.n }) },
        h('img', { src: image(each.file), alt: '', draggable: false }), money(each.cost_fen ?? each.quote_fen) === null ? null : h('span', { className: 'bt-ac-num' }, money(each.cost_fen ?? each.quote_fen))))),
      jubianMark(shown, version),
      h('span', { className: 'bt-ac-sp' }),
      h('button', { type: 'button', className: 'bt-ac-btn', 'aria-label': t('Quote'), onClick: () => quote(shown), disabled: locked || inputActions?.insertQuote === undefined }, h(QuoteIcon), h('span', { className: 'bt-ac-lbl' }, t('Quote'))),
      h('button', { type: 'button', className: 'bt-ac-btn', disabled: locked || busy(shown), onClick: () => setConfirm({ items: [shown] }) },
        h(AgainIcon), h('span', { className: 'bt-ac-lbl' }, busy(shown) ? t('Making') : label), money(shown.quote_fen) === null ? null : h('span', { className: 'bt-ac-num bt-ac-dim' }, money(shown.quote_fen))))
  })()

  return h('div', { className: 'bt-ac' }, head, confirmRow, chips, wall, bar, notice)
}

export const ASSET_CARD_CSS = `
.bt-ac{border:.5px solid var(--bt-line-2);border-radius:16px;background:var(--bt-card);overflow:hidden;container-type:inline-size;color:var(--bt-ink);font-size:13px}
.bt-ac-empty{padding:14px 16px;color:var(--bt-ink-3);overflow-wrap:anywhere}
.bt-card-block .bt-ac-empty{padding-right:48px}
.bt-ac-empty .bt-ac-note{padding:6px 0 0}
.bt-ac-head{display:flex;align-items:center;gap:10px;padding:12px 12px 6px 16px;flex-wrap:wrap}
.bt-ac-title{font-size:15px;font-weight:600}
.bt-ac-sp{flex:1}
.bt-ac-num{font-variant-numeric:tabular-nums}
.bt-ac-dim{color:var(--bt-ink-3)}
.bt-ac-soft{opacity:.85;font-weight:400}
.bt-ac-bar{display:flex;width:110px;height:4px;border-radius:4px;overflow:hidden;background:var(--bt-line)}
.bt-ac-bar i{height:100%}
.bt-ac-btn{display:inline-flex;align-items:center;gap:6px;height:30px;padding:0 12px;border-radius:999px;border:.5px solid var(--bt-line-2);background:transparent;color:var(--bt-ink);font:inherit;cursor:pointer;white-space:nowrap}
.bt-ac-btn:hover:not(:disabled){background:var(--bt-hover)}
.bt-ac-btn:disabled{opacity:.5;cursor:default}
.bt-ac-primary{background:var(--bt-accent);color:var(--bt-asset-ink);border-color:transparent;font-weight:600}
.bt-ac-primary:hover:not(:disabled){background:var(--bt-accent);filter:brightness(1.08)}
.bt-ac-confirm{display:flex;align-items:center;gap:8px;margin:0 12px 8px 16px;padding:6px 6px 6px 14px;border-radius:16px;background:var(--bt-accent-soft)}
.bt-ac-price{color:var(--bt-accent)}
.bt-ac-cats{display:flex;gap:6px;padding:2px 12px 8px 16px;overflow-x:auto;scrollbar-width:none}
.bt-ac-cat{display:inline-flex;align-items:center;gap:6px;height:28px;padding:0 11px;border-radius:999px;border:0;background:var(--bt-hover);color:var(--bt-ink-2);font:inherit;white-space:nowrap;cursor:pointer}
.bt-ac-cat svg{color:var(--c)}
.bt-ac-cat .bt-ac-num{color:var(--bt-ink-3)}
.bt-ac-cat.on{background:var(--c);color:var(--bt-asset-ink)}
.bt-ac-cat.on svg,.bt-ac-cat.on .bt-ac-num{color:var(--bt-asset-ink)}
.bt-ac-cat.bt-ac-all.on{background:var(--bt-ink);color:var(--bt-main)}
.bt-ac-cat.bt-ac-all.on .bt-ac-num{color:var(--bt-main);opacity:.7}
.bt-ac-wall{max-height:620px;overflow:auto;padding:0 12px 10px 16px;scrollbar-width:thin}
.bt-ac-none{padding:18px 0;color:var(--bt-ink-3)}
.bt-ac-sec h3{display:flex;align-items:center;gap:8px;margin:8px 0 8px;font-size:13px;font-weight:600;color:var(--bt-ink-2)}
.bt-ac-sec h3 i{width:8px;height:8px;border-radius:50%;background:var(--c)}
.bt-ac-sec h3 .bt-ac-num{color:var(--bt-ink-3);font-weight:400}
.bt-ac-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(146px,1fr));gap:10px}
.bt-ac-grid.bt-ac-posters{display:flex;flex-wrap:wrap;align-items:flex-end}
.bt-ac-posters .bt-ac-tile{flex:none}
.bt-ac-posters .bt-ac-pic{height:190px;width:auto}
.bt-ac-tile{display:block;text-align:left;border:0;border-radius:12px;padding:6px;background:var(--bt-hover);color:inherit;font:inherit;cursor:pointer;min-width:0}
.bt-ac-tile:hover{box-shadow:0 0 0 1px var(--bt-line-2)}
.bt-ac-tile.on{box-shadow:0 0 0 2px var(--bt-accent)}
.bt-ac-pic{position:relative;display:block;width:100%;border-radius:10px;overflow:hidden;background:var(--bt-card)}
.bt-ac-pic img{display:block;width:100%;height:100%;object-fit:cover}
.bt-ac-character .bt-ac-pic img,.bt-ac-prop .bt-ac-pic img{object-fit:contain;background:var(--bt-asset-paper)}
.bt-ac-making{position:absolute;inset:0;display:grid;place-items:center;color:var(--bt-ink-2);font-size:12px;background:linear-gradient(110deg,transparent 30%,color-mix(in srgb,var(--bt-card) 70%,transparent) 50%,transparent 70%),color-mix(in srgb,var(--bt-hover) 70%,transparent);background-size:300% 100%,100% 100%;animation:bt-ac-sheen 1.6s linear infinite}
@keyframes bt-ac-sheen{from{background-position:100% 0,0 0}to{background-position:-100% 0,0 0}}
@media (prefers-reduced-motion:reduce){.bt-ac-making{animation:none}}
.bt-ac-wait{position:absolute;inset:0;display:grid;place-items:center;opacity:.6}
.bt-ac-wait svg{width:22px;height:22px}
.bt-ac-fail{position:absolute;inset:0;display:grid;place-items:center;align-content:center;gap:4px;padding:8px;text-align:center;font-size:12px;color:var(--bt-danger);background:var(--bt-danger-soft);overflow:hidden}
.bt-ac-dots{position:absolute;right:6px;bottom:6px;display:flex;gap:3px;padding:3px 5px;border-radius:999px;background:var(--bt-asset-scrim)}
.bt-ac-dots i{width:5px;height:5px;border-radius:50%;background:var(--bt-asset-dot)}
.bt-ac-dots i.on{background:var(--bt-asset-ink)}
.bt-ac-meta{display:flex;align-items:center;gap:6px;padding:6px 4px 1px}
.bt-ac-name{flex:1;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-weight:500}
.bt-ac-posters .bt-ac-meta{max-width:150px}
.bt-ac-sel{display:flex;align-items:center;gap:8px;padding:8px 12px 10px 16px;border-top:.5px solid var(--bt-line);min-height:50px;flex-wrap:wrap}
.bt-ac-glyph{display:inline-flex}
.bt-ac-selname{max-width:160px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.bt-ac-vers{display:flex;gap:4px;flex-wrap:wrap}
.bt-ac-vers button{position:relative;width:46px;height:32px;padding:0;border:0;border-radius:6px;overflow:hidden;box-shadow:0 0 0 1px var(--bt-line-2);background:var(--bt-asset-paper);cursor:pointer}
.bt-ac-vers button img{width:100%;height:100%;object-fit:cover;display:block}
.bt-ac-vers button.on{box-shadow:0 0 0 2px var(--bt-accent)}
.bt-ac-vers button:disabled{opacity:.5;cursor:default}
.bt-ac-vers button span{position:absolute;left:0;right:0;bottom:0;font-size:9px;line-height:12px;color:var(--bt-asset-ink);background:var(--bt-asset-scrim);text-align:center}
.bt-ac-jb{font-size:12px;color:var(--bt-ink-3);white-space:nowrap}
.bt-ac-jb.ok{color:var(--bt-green)}
.bt-ac-jb.bad{color:var(--bt-danger)}
.bt-ac-note{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:0 16px 10px;font-size:12px;color:var(--bt-ink-3)}
.bt-card-block .bt-ac-head{padding-right:48px}
.bt-card-block.full .bt-ac{height:100%;display:flex;flex-direction:column}
.bt-card-block.full .bt-ac-wall{flex:1;max-height:none}
.bt-card-block.full .bt-ac-grid{grid-template-columns:repeat(auto-fill,minmax(190px,1fr))}
.bt-card-block.full .bt-ac-posters .bt-ac-pic{height:260px}
@container (max-width:440px){
  .bt-ac-head,.bt-ac-cats,.bt-ac-wall,.bt-ac-sel{padding-left:12px;padding-right:10px}
  .bt-ac-confirm{margin-left:12px;margin-right:10px}
  .bt-ac-grid,.bt-card-block.full .bt-ac-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
  .bt-ac-posters .bt-ac-pic,.bt-card-block.full .bt-ac-posters .bt-ac-pic{height:130px}
  .bt-ac-bar{width:64px}
  .bt-ac-sel .bt-ac-lbl{display:none}
}
`
