// Muse: a file of a Bot's working folder, open as a tab of the Bot's panel. The strip shows
// the tab beside the side chats and terminals (`FileStripTab`), and the drawer shows the
// file under it (`FileTabView`): Markdown as the chat draws it, text and code as written, a
// Word file's paragraphs and tables, an image. Other documents, and a file shown only from its
// beginning, open in DSH's own file preview in the right column (`openFullPreview`). The
// header puts the file into the message box. Contents come from the host's `files-read`
// (src/host/work-file.js), always through the Bot's current part, so a tab outlives the part
// it was opened in.
import { createElement as h, useEffect, useState } from 'react'
import { FileTypeIcon, IconPanelLeftOutlineMedium, IconPaperclipOutlineMedium, MarkdownText, PathLabel } from '@deepseek-ai/dsh-client-ui-primitives'
import { mdLabels, t } from './i18n.js'

// How long `openFullPreview` keeps asking for a Session's right column that is still mounting.
const PREVIEW_TRIES = 60
const PREVIEW_EVERY_MS = 100

/** The last segment of a `/`-separated path: the name a file tab shows. */
export const fileName = path => String(path ?? '').split('/').filter(Boolean).at(-1) ?? ''

/**
 * DSH's address of a file read through a Session, `dsh-resource://file/session/<id>/<path>`,
 * each segment component-encoded with `:` kept literal, as DSH spells it.
 * @param {string} sessionId the Session whose workspace holds the file
 * @param {string} path the file's `/`-separated path in that workspace
 */
export function workFileAddress(sessionId, path) {
  const encode = segment => encodeURIComponent(segment).replace(/%3A/gi, ':')
  return `dsh-resource://file/session/${encode(sessionId)}/${String(path).split('/').map(encode).join('/')}`
}

// A Word paragraph style that names a heading, and its level (Title is the first).
export function headingLevel(style) {
  if (typeof style !== 'string') return 0
  if (/^title$/i.test(style)) return 1
  const match = /^(?:heading|标题)\s*([1-6])$/i.exec(style) ?? /^([1-6])$/.exec(style)
  return match ? Number(match[1]) : 0
}

/** One open file in the panel's strip: its type icon and name, closed with × or a middle click. */
export function FileStripTab({ entry, shown, onShow, onClose }) {
  const name = fileName(entry.path)
  return h('button', {
    type: 'button', role: 'tab', 'aria-selected': shown, 'data-file': entry.key, className: 'bt-ptab', title: entry.path,
    onClick: onShow,
    onAuxClick: (event) => { if (event.button === 1) { event.preventDefault(); onClose() } },
  },
    h('span', { className: 'bt-ptab-globe bt-ptab-file', 'aria-hidden': true }, h(FileTypeIcon, { path: name, size: 16 })),
    h('span', { className: 'bt-ptab-title' }, name),
    h('span', {
      className: 'bt-ptab-x', role: 'button', 'aria-label': t('Close file'), title: t('Close file'),
      onClick: (event) => { event.stopPropagation(); onClose() },
    }, '×'))
}

function DocxBlocks({ blocks }) {
  return h('div', { className: 'bt-fv-doc' }, blocks.map((block, index) => {
    if (block.type === 'table') {
      return h('div', { key: index, className: 'bt-fv-table' }, h('table', null, h('tbody', null,
        block.rows.map((row, at) => h('tr', { key: at }, row.map((cell, column) => h('td', { key: column, colSpan: cell.span ?? 1 }, cell.merged ? '' : cell.text)))))))
    }
    const level = headingLevel(block.style)
    return h(level === 0 ? 'p' : `h${Math.min(level + 1, 4)}`, { key: index, className: level === 0 ? undefined : 'bt-fv-heading' }, block.text)
  }))
}

// The body for a file the panel does not draw: what it is, why, and the full preview.
function Unshown({ file, text, preview }) {
  return h('div', { className: 'bt-fv-center' },
    h(FileTypeIcon, { path: file.name, size: 40 }),
    h('div', { className: 'bt-fv-name' }, file.name),
    h('div', { className: 'bt-fv-why' }, text),
    preview ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: preview }, t('Full preview')) : null)
}

function Content({ file, preview }) {
  switch (file.kind) {
    case 'markdown':
      return h('div', { className: 'bt-fv-md' }, h(MarkdownText, { text: file.text, labels: mdLabels() }))
    case 'code':
    case 'text':
      return h('pre', { className: file.kind === 'code' ? 'bt-fv-code' : 'bt-fv-text' }, file.text)
    case 'docx':
      return h(DocxBlocks, { blocks: file.blocks })
    case 'image':
      return h('div', { className: 'bt-fv-image' }, h('img', { src: `data:${file.mime};base64,${file.base64}`, alt: file.name }))
    case 'binary':
      return h(Unshown, { file, text: t('This file cannot be shown here.') })
    case 'too-large':
      return h(Unshown, { file, text: t('This file is too large to show here.'), preview })
    case 'office-unavailable':
      return h(Unshown, { file, text: t('This Word file could not be read here.'), preview })
    // The folder this file was opened in is not the Bot's working folder anymore.
    case 'moved':
      return h(Unshown, { file, text: t('The working folder has changed since this file was opened. Open it again from the file tree.') })
    // `preview`, and any kind a later host adds: DSH's preview shows it.
    default:
      return h(Unshown, { file, text: t('This kind of file opens in the full preview.'), preview })
  }
}

// What the drawer last showed for each open tab, so coming back to a tab shows it at once
// while it is read again. It is keyed by the tab's own entry and goes with the tab.
const lastShown = new WeakMap()

/**
 * Opens DSH's file preview of a working-folder file in the right column of `session`: the
 * Session opens first when another one is on screen, the drawer gives the column its space,
 * and the preview is asked for until that Session's column takes it.
 * @param {object} options `session` and `path` name the file; `sidebar` is DSH's right Sidebar,
 *   `mainView()` the Session on screen; `openSession`, `closePanel` and `notice` are the panel's
 *   actions; `every`/`stop` schedule the next try
 */
export function openFullPreview({ session, path, sidebar, mainView, openSession, closePanel, notice, every = setInterval, stop = clearInterval }) {
  if (sidebar === undefined) throw new Error(t('This window cannot open the full preview.'))
  const address = workFileAddress(session, path)
  closePanel()
  if (mainView() !== session) openSession(session)
  const opened = () => {
    if (mainView() !== session) return false
    try {
      sidebar.openResource(address)
    } catch {
      // The Session's column is still mounting; the next try asks again.
      return false
    }
    return true
  }
  if (opened()) return
  let left = PREVIEW_TRIES
  const timer = every(() => {
    if (opened()) stop(timer)
    else if ((left -= 1) <= 0) {
      stop(timer)
      notice(t('This window cannot open the full preview.'))
    }
  }, PREVIEW_EVERY_MS)
}

/**
 * One open file under the strip. `entry` is the tab, `{ key, path, root }`: the file's path in
 * the working folder and that folder's real path when it opened. `session` is the current part
 * of the Bot `owner`, through which the file is read, previewed and put into the message box.
 */
export function FileTabView({ entry, session, owner, actions }) {
  const [state, setState] = useState(() => (lastShown.has(entry) ? { file: lastShown.get(entry) } : { file: null }))
  const [round, setRound] = useState(0)
  useEffect(() => {
    let current = true
    Promise.resolve(actions.workFile(session, entry.path, entry.root)).then(
      (file) => {
        if (!current) return
        lastShown.set(entry, file)
        setState({ file })
      },
      // A failed read keeps what was shown and says why above it.
      (error) => { if (current) setState(previous => ({ ...previous, error: error?.message ?? String(error) })) },
    )
    return () => { current = false }
  }, [entry, session, round])
  const retry = () => { setState(previous => ({ file: previous.file })); setRound(value => value + 1) }
  const { file, error } = state
  // A file of a folder the Bot left names nothing in its working folder now.
  const moved = file?.kind === 'moved'
  const canPreview = actions.canFullPreview?.() === true && !moved
  const preview = canPreview
    ? () => {
        try {
          actions.openFullPreview(session, entry.path)
        } catch (failure) {
          setState(previous => ({ ...previous, error: failure?.message ?? String(failure) }))
        }
      }
    : undefined
  // The message box of the Bot's chat, which comes on screen first where another chat is.
  const putInMessage = () => {
    actions.openSession?.(owner)
    actions.quote(session, entry.path, { plain: true })
  }
  const notice = error ? h('div', { className: 'bt-fv-notice', role: 'alert' },
    h('span', null, error),
    h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: retry }, t('Try again'))) : null
  let body
  if (file === null) {
    body = error
      ? h('div', { className: 'bt-fv-center' }, h('div', { className: 'bt-fv-why', role: 'alert' }, error),
          h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: retry }, t('Try again')))
      : h('div', { className: 'bt-fv-center', role: 'status', 'aria-label': t('Loading…') }, h('i', { className: 'bt-loading-spin', 'aria-hidden': true }))
  } else {
    body = [
      h(Content, { key: 'content', file, preview }),
      file.truncated === true ? h('div', { key: 'cut', className: 'bt-fv-cut' },
        h('span', null, t('Only the beginning of this file is shown here.')),
        preview ? h('button', { type: 'button', className: 'bt-soft bt-soft-sm', onClick: preview }, t('Full preview')) : null) : null,
    ]
  }
  return h('div', { className: 'bt-fv' },
    h('div', { className: 'bt-fv-head' },
      h(PathLabel, { path: entry.path, className: 'bt-fv-path' }),
      preview && file?.kind !== 'binary' ? h('button', {
        type: 'button', className: 'bt-icon-btn', 'aria-label': t('Full preview'), title: t('Full preview'), onClick: preview,
      }, h(IconPanelLeftOutlineMedium, { size: 16 })) : null,
      moved ? null : h('button', {
        type: 'button', className: 'bt-icon-btn', 'aria-label': t('Put this file into the message box'), title: t('Put this file into the message box'),
        onClick: putInMessage,
      }, h(IconPaperclipOutlineMedium, { size: 16 }))),
    file !== null ? notice : null,
    h('div', { className: 'bt-fv-body', 'data-kind': file?.kind }, body))
}

export const FILE_VIEW_CSS = `
.bt-ptab-globe.bt-ptab-file svg{width:16px;height:16px}
.bt-fv{flex:1 1 auto;min-height:0;display:flex;flex-direction:column}
.bt-fv-head{display:flex;align-items:center;gap:2px;height:44px;flex:none;padding:0 8px 0 16px;border-bottom:.5px solid var(--bt-line)}
.bt-fv-path{flex:1;min-width:0;margin-right:6px;font-size:12px;line-height:18px}
.bt-fv-head .bt-icon-btn{flex:none}
.bt-fv-notice{display:flex;align-items:center;gap:10px;flex:none;padding:8px 16px;border-bottom:.5px solid var(--bt-line);font-size:12px;line-height:18px;color:var(--bt-ink-2);overflow-wrap:anywhere}
.bt-fv-notice>span{flex:1;min-width:0}
.bt-fv-body{flex:1 1 auto;min-height:0;overflow:auto;padding:16px 20px 24px;display:flex;flex-direction:column}
.bt-fv-center{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:24px 8px;text-align:center}
.bt-fv-center .bt-loading-spin{width:16px;height:16px;border-width:2px}
.bt-fv-name{max-width:100%;font-size:13px;line-height:18px;color:var(--bt-ink);overflow-wrap:anywhere}
.bt-fv-why{max-width:300px;font-size:13px;line-height:18px;color:var(--bt-ink-2);overflow-wrap:anywhere}
.bt-fv-center .bt-soft{margin-top:4px}
.bt-fv-text,.bt-fv-code{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;color:var(--bt-ink)}
.bt-fv-text{font:var(--dsw-font-markdown-base,14px/24px system-ui,sans-serif)}
.bt-fv-code{font-family:var(--dsw-font-family-mono,ui-monospace,SFMono-Regular,Menlo,monospace);font-size:12px;line-height:18px}
.bt-fv-doc{font:var(--dsw-font-markdown-base,14px/24px system-ui,sans-serif);color:var(--bt-ink);overflow-wrap:anywhere}
.bt-fv-doc>p{margin:0 0 8px;min-height:12px}
.bt-fv-doc>h2{font:var(--dsw-font-markdown-h2,600 20px/28px system-ui,sans-serif)}
.bt-fv-doc>h3{font:var(--dsw-font-markdown-h3,600 17px/26px system-ui,sans-serif)}
.bt-fv-doc>h4{font:var(--dsw-font-markdown-h4,600 15px/24px system-ui,sans-serif)}
.bt-fv-doc>.bt-fv-heading{margin:20px 0 10px}
.bt-fv-doc>.bt-fv-heading:first-child{margin-top:0}
.bt-fv-table{max-width:100%;overflow-x:auto;margin:4px 0 16px}
.bt-fv-table table{border-collapse:collapse;min-width:100%}
.bt-fv-table td{border:.5px solid var(--bt-line-2);padding:6px 10px;vertical-align:top;white-space:pre-wrap}
.bt-fv-image{display:flex;justify-content:center;align-items:flex-start}
.bt-fv-image img{max-width:100%;height:auto;border-radius:8px}
.bt-fv-cut{display:flex;align-items:center;gap:10px;margin-top:16px;padding-top:12px;border-top:.5px solid var(--bt-line);font-size:12px;line-height:18px;color:var(--bt-ink-2)}
.bt-fv-cut>span{flex:1;min-width:0}
`
