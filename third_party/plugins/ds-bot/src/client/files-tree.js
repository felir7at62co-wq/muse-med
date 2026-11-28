// Muse: the file tree of the panel's Files tab — the working folder of the Bot `owner`, read
// through its conversation's part `sessionId`, one level at a time. A folder row opens in
// place; a file row opens the file in a tab of the panel `panel` names (file-view.js).
import { createElement as h, useEffect, useState } from 'react'
import { FolderIcon, TextIcon } from './icons.js'
import { t } from './i18n.js'

const INDENT = 22
// The folders each Bot's tree had open, so the row tab and a file tab can be visited in turn,
// and the conversation can move on to a new part, without folding the tree back to its root.
const openFolders = new Map()

export function FilesTree({ sessionId, owner, panel, actions }) {
  // Listings by folder path ('' is the working folder itself): { entries, truncated } or { error }.
  const [levels, setLevels] = useState({})
  const [open, setOpen] = useState(() => new Set(openFolders.get(owner) ?? ['']))
  const [name, setName] = useState('')
  // The working folder's real path, which a file tab keeps to know its folder.
  const [root, setRoot] = useState(undefined)
  const load = path => Promise.resolve(actions.workFiles(sessionId, path)).then(
    (listing) => {
      if (path === '') { setName(listing.name); setRoot(listing.root) }
      setLevels(map => ({ ...map, [path]: { entries: listing.entries, truncated: listing.truncated === true } }))
    },
    error => setLevels(map => ({ ...map, [path]: { error: error?.message ?? String(error) } })),
  )
  useEffect(() => {
    const shown = new Set(openFolders.get(owner) ?? [''])
    setLevels({})
    setOpen(shown)
    for (const path of shown) void load(path)
  }, [sessionId, owner])
  const toggle = (path) => {
    const next = new Set(open)
    if (next.has(path)) next.delete(path)
    else { next.add(path); if (levels[path] === undefined) void load(path) }
    openFolders.set(owner, next)
    setOpen(next)
  }
  const rows = []
  const walk = (path, depth) => {
    const level = levels[path]
    if (level === undefined) { rows.push(h('div', { key: `${path}:wait`, className: 'bt-ft-note', style: { paddingLeft: 8 + depth * INDENT } }, t('Loading…'))); return }
    if (level.error) { rows.push(h('div', { key: `${path}:error`, className: 'bt-ft-note', role: 'alert', style: { paddingLeft: 8 + depth * INDENT } }, level.error)); return }
    if (level.entries.length === 0) rows.push(h('div', { key: `${path}:empty`, className: 'bt-ft-note', style: { paddingLeft: 8 + depth * INDENT } }, t('Empty folder')))
    for (const entry of level.entries) {
      const child = path === '' ? entry.name : `${path}/${entry.name}`
      rows.push(entry.dir
        ? h('button', { key: child, type: 'button', className: 'bt-ft-row', 'aria-expanded': open.has(child), style: { paddingLeft: 8 + depth * INDENT }, onClick: () => toggle(child) },
          h(FolderIcon), h('span', { className: 'bt-ft-name' }, entry.name))
        : h('button', { key: child, type: 'button', className: 'bt-ft-row', title: entry.name, style: { paddingLeft: 8 + depth * INDENT }, onClick: () => actions.openFileTab(panel, { path: child, root }) },
          h(TextIcon), h('span', { className: 'bt-ft-name' }, entry.name)))
      if (entry.dir && open.has(child)) walk(child, depth + 1)
    }
    if (level.truncated) rows.push(h('div', { key: `${path}:more`, className: 'bt-ft-note', style: { paddingLeft: 8 + depth * INDENT } }, t('Some items are not shown')))
  }
  walk('', 1)
  return h('div', { className: 'bt-ft', role: 'tree', 'aria-label': t('Files') },
    h('div', { className: 'bt-ft-row bt-ft-root' }, h(FolderIcon), h('span', { className: 'bt-ft-name' }, name || t('Working folder'))),
    rows)
}

export const FILES_TREE_CSS = `
.bt-ft{display:flex;flex-direction:column;gap:1px;padding:4px 0 16px}
.bt-ft-row{display:flex;align-items:center;gap:8px;width:100%;min-height:32px;padding:0 8px;border:0;border-radius:8px;background:none;color:var(--bt-ink);font:inherit;font-size:13px;text-align:left;cursor:pointer}
button.bt-ft-row:hover{background:var(--bt-hover)}
.bt-ft-row svg{flex:none;width:15px;height:15px;color:var(--bt-ink-2)}
.bt-ft-root{font-weight:600;cursor:default}
.bt-ft-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.bt-ft-note{min-height:28px;display:flex;align-items:center;font-size:12px;color:var(--bt-ink-3)}
`
