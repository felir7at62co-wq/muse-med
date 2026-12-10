/**
 * Word main-body XML: read paragraphs through tracked changes, and mark how a document differs from an earlier text
 * as tracked changes an editor can accept or reject one by one in Word. No office program is involved.
 */
import { diffArrays, diffChars } from 'diff'
import { XMLParser } from 'fast-xml-parser'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'

/** One tracked change as the Word file records it. */
export interface WordRevision {
  kind: 'insert' | 'delete'
  /** Name Word recorded for whoever made it; empty when the file names nobody. */
  author: string
  date?: string
  text: string
}

/** Main-body text of a Word document, seen from both sides of its tracked changes. */
export interface WordBody {
  /** Every tracked change accepted: what the editor means the document to say. */
  text: string
  /** Every tracked change rejected; equals `text` when there is none. */
  original: string
  /** Tracked changes in reading order, adjacent pieces of one change joined. */
  revisions: WordRevision[]
}

type XmlNode = Record<string, unknown>

const ATTRIBUTES = ':@'
const BODY_PART = 'word/document.xml'

const isNode = (value: unknown): value is XmlNode => typeof value === 'object' && value !== null && !Array.isArray(value)
const isNodeList = (value: unknown): value is XmlNode[] => Array.isArray(value) && value.every(isNode)
const tagOf = (node: XmlNode): string => Object.keys(node).find(name => name !== ATTRIBUTES) ?? ''
const localName = (tag: string): string => tag.slice(tag.indexOf(':') + 1)
const childrenOf = (node: XmlNode): XmlNode[] => {
  const value = node[tagOf(node)]
  return isNodeList(value) ? value : []
}
const textOf = (node: XmlNode): string => {
  const value = node['#text']
  return typeof value === 'string' ? value : ''
}
const attribute = (node: XmlNode, name: string): string | undefined => {
  const attributes = node[ATTRIBUTES]
  const value = isNode(attributes) ? attributes[`@_${name}`] : undefined
  return typeof value === 'string' ? value : undefined
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

/** Resolve XML's own entities and numeric character references in one pass, so an escaped reference stays text. */
function decode(value: string): string {
  return value.replace(/&(#x[\da-fA-F]+|#\d+|[a-z]+);/gu, (match, name: string) => {
    if (!name.startsWith('#')) return NAMED[name] ?? match
    const code = name.startsWith('#x') ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10)
    return code <= 0x10ffff ? String.fromCodePoint(code) : match
  })
}

function parse(xml: string): XmlNode[] {
  const parsed: unknown = new XMLParser({ preserveOrder: true, ignoreAttributes: false, parseTagValue: false,
    parseAttributeValue: false, trimValues: false, processEntities: false,
    tagValueProcessor: (_name, value) => decode(value), attributeValueProcessor: (_name, value) => decode(value) }).parse(xml)
  return isNodeList(parsed) ? parsed : []
}

const XML_TEXT: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }
const XML_QUOTED: Record<string, string> = { '"': '&quot;', '\t': '&#9;', '\n': '&#10;', '\r': '&#13;' }

const escapeText = (text: string): string => text.replace(/[&<>]/gu, match => XML_TEXT[match] ?? match)

/** Write parsed nodes back as XML. */
function serialize(nodes: XmlNode[]): string {
  return nodes.map((node) => {
    const tag = tagOf(node)
    if (tag === '#text') return escapeText(textOf(node))
    const raw = node[ATTRIBUTES]
    const attributes = isNode(raw) ? Object.entries(raw).map(([name, value]) => typeof value === 'string'
      ? ` ${name.slice(2)}="${escapeText(value).replace(/["\t\n\r]/gu, match => XML_QUOTED[match] ?? match)}"` : '').join('') : ''
    if (tag.startsWith('?')) return `<${tag}${attributes}?>`
    const children = childrenOf(node)
    return children.length ? `<${tag}${attributes}>${serialize(children)}</${tag}>` : `<${tag}${attributes}/>`
  }).join('')
}

const SYMBOLS: Record<string, string> = { tab: '\t', noBreakHyphen: '‑', softHyphen: '­', br: '\n', cr: '\n' }
/** Elements recording earlier formatting; what they hold is not content. */
const FORMER_FORMAT = new Set(['pPrChange', 'rPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange'])
const INSERTED = new Set(['ins', 'moveTo'])
const DELETED = new Set(['del', 'moveFrom'])

interface Paragraph {
  accepted: string
  original: string
  /** The paragraph break itself is a tracked change, so one side runs this paragraph into the next. */
  mark?: 'insert' | 'delete' | 'gone'
}

function body(nodes: XmlNode[], settled?: string): { paragraphs: Paragraph[]; revisions: WordRevision[] } {
  const paragraphs: Paragraph[] = [], revisions: WordRevision[] = []
  let paragraph: Paragraph = { accepted: '', original: '' }
  let open: XmlNode | undefined
  const add = (text: string, change: XmlNode | undefined): void => {
    const kind = change === undefined ? undefined : INSERTED.has(localName(tagOf(change))) ? 'insert' : 'delete'
    if (change !== undefined && settled !== undefined && attribute(change, 'w:author') === settled) {
      // A settled change is part of the text on both sides: its insertions stand and its deletions are gone.
      if (kind === 'insert') { paragraph.accepted += text; paragraph.original += text }
      open = undefined
      return
    }
    if (kind !== 'delete') paragraph.accepted += text
    if (kind !== 'insert') paragraph.original += text
    if (change === undefined || kind === undefined) { open = undefined; return }
    const last = revisions.at(-1), author = attribute(change, 'w:author') ?? '', date = attribute(change, 'w:date')
    if (open !== undefined && last?.kind === kind && last.author === author) last.text += text
    else revisions.push({ kind, author, ...date === undefined ? {} : { date }, text })
    open = change
  }
  const walk = (list: XmlNode[], inText: boolean, change: XmlNode | undefined): void => {
    for (const node of list) {
      const tag = tagOf(node)
      if (tag === '#text') { if (inText) add(textOf(node), change); continue }
      const local = localName(tag), children = childrenOf(node), symbol = SYMBOLS[local]
      if (FORMER_FORMAT.has(local)) continue
      if (symbol !== undefined) { add(symbol, change); continue }
      if (local === 'p') {
        const outer = paragraph
        paragraph = { accepted: '', original: '' }
        open = undefined
        walk(children, false, change)
        paragraphs.push(paragraph)
        paragraph = outer
      } else if (local === 'pPr') {
        const run = children.find(child => localName(tagOf(child)) === 'rPr')
        for (const mark of run ? childrenOf(run) : []) {
          const name = localName(tagOf(mark))
          const known = settled !== undefined && attribute(mark, 'w:author') === settled
          if (INSERTED.has(name) && !known) paragraph.mark = 'insert'
          else if (DELETED.has(name)) paragraph.mark = known ? 'gone' : 'delete'
        }
        walk(children.filter(child => child !== run), false, change)
      } else {
        walk(children, inText || local === 't' || local === 'delText', INSERTED.has(local) || DELETED.has(local) ? node : change)
      }
    }
  }
  walk(nodes, false, undefined)
  return { paragraphs, revisions }
}

function join(paragraphs: readonly Paragraph[], side: 'accepted' | 'original'): string {
  const gone = side === 'accepted' ? 'delete' : 'insert'
  const lines: string[] = []
  let carried = ''
  for (const paragraph of paragraphs) {
    const text = carried + paragraph[side]
    if (paragraph.mark === gone || paragraph.mark === 'gone') carried = text
    else { lines.push(text); carried = '' }
  }
  if (carried) lines.push(carried)
  return lines.join('\n')
}

/**
 * Extract main-body paragraphs, table cells included, from `word/document.xml`.
 * @param xml - Well-formed part text; the caller has already rejected document types and entities.
 * @param settled - Author whose tracked changes count as already agreed: they appear on both sides and are not listed.
 * @returns Accepted and original text with the tracked changes between them.
 */
export function readWordBody(xml: string, settled?: string): WordBody {
  const { paragraphs, revisions } = body(parse(xml), settled)
  return { text: join(paragraphs, 'accepted'), original: join(paragraphs, 'original'), revisions }
}

/**
 * @param bytes - A Word document.
 * @returns Its main-body part, empty when it has none.
 */
export function wordBodyXml(bytes: Uint8Array): string {
  const part = unzipSync(bytes, { filter: entry => entry.name === BODY_PART })[BODY_PART]
  return part === undefined ? '' : strFromU8(part)
}

/**
 * @param lines - Paragraphs of plain text.
 * @returns The smallest Word document holding them, for a draft that exists only as text.
 */
export function plainWordDocument(lines: readonly string[]): Uint8Array {
  const paragraphs = lines.map(line => `<w:p><w:r><w:t xml:space="preserve">${escapeText(line)}</w:t></w:r></w:p>`).join('')
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  return zipSync({
    '[Content_Types].xml': strToU8(`${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" '
      + 'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'),
    '_rels/.rels': strToU8(`${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
      + 'Target="word/document.xml"/></Relationships>'),
    [BODY_PART]: strToU8(`${head}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">`
      + `<w:body>${paragraphs}</w:body></w:document>`),
  })
}

interface Piece { format: XmlNode | undefined; text: string }

const element = (name: string, children: XmlNode[], attributes?: Record<string, string>): XmlNode =>
  ({ [name]: children, ...attributes ? { [ATTRIBUTES]: attributes } : {} })

function run(format: XmlNode | undefined, text: string, textElement: 'w:t' | 'w:delText'): XmlNode {
  const content = text.split(/(\t|\n)/u).filter(Boolean).map(part => part === '\t' ? element('w:tab', [])
    : part === '\n' ? element('w:br', []) : element(textElement, [{ '#text': part }], { '@_xml:space': 'preserve' }))
  return element('w:r', [...format ? [format] : [], ...content])
}

/** The runs of a paragraph as formatted text, or undefined when it holds anything that cannot be split safely. */
function pieces(paragraph: XmlNode): Piece[] | undefined {
  const result: Piece[] = []
  for (const child of childrenOf(paragraph)) {
    const local = localName(tagOf(child))
    if (['pPr', 'proofErr', 'bookmarkStart', 'bookmarkEnd', '#text'].includes(local)) continue
    if (local !== 'r') return undefined
    let format: XmlNode | undefined, text = ''
    for (const part of childrenOf(child)) {
      const name = localName(tagOf(part))
      if (name === 'rPr') format = part
      else if (name === 't') text += childrenOf(part).map(textOf).join('')
      else if (name === 'tab' || name === 'br' || name === 'cr') text += SYMBOLS[name] ?? ''
      else if (name !== 'lastRenderedPageBreak' && name !== '#text') return undefined
    }
    if (text) result.push({ format, text })
  }
  return result
}

/** Character differences with single shared characters absorbed, so a rewritten phrase reads as one change. */
function phraseDiff(before: string, after: string): { removed: string; added: string; same: string }[] {
  const steps: { removed: string; added: string; same: string }[] = []
  let removed = '', added = ''
  const flush = (same: string) => {
    if (removed || added || same) steps.push({ removed, added, same })
    removed = ''; added = ''
  }
  const parts = diffChars(before, after)
  for (const [index, part] of parts.entries()) {
    if (part.removed) removed += part.value
    else if (part.added) added += part.value
    else if ((removed || added) && part.value.length < 2 && index < parts.length - 1) { removed += part.value; added += part.value }
    else flush(part.value)
  }
  flush('')
  return steps
}

/**
 * Mark how a Word document differs from an earlier version of its text, paragraph by paragraph and, inside a
 * rewritten paragraph, phrase by phrase. Accepting every change gives the document as passed in; rejecting every
 * change gives the earlier text.
 * @param bytes - Document holding the new text and no tracked changes of its own.
 * @param earlier - Paragraphs of the version the reader last saw; blank ones are ignored.
 * @param author - Name the changes are recorded under.
 * @param date - ISO time recorded with each change.
 * @returns The marked document and how many paragraphs carry a change.
 */
export function markWordChanges(bytes: Uint8Array, earlier: readonly string[], author: string, date: string):
{ bytes: Uint8Array; changed: number } {
  const parts = unzipSync(bytes)
  const part = parts[BODY_PART]
  if (part === undefined) throw Error('MANUSCRIPT_INVALID_DOCX: 缺少 Word 正文。')
  const xml = strFromU8(part)
  if (body(parse(xml)).revisions.length) {
    throw Error('MANUSCRIPT_TRACKED_CHANGES: 这份 Word 已经带修订，请给一份没有修订的新稿来标。')
  }
  const tree = parse(xml)
  const found: { node: XmlNode; siblings: XmlNode[]; text: string }[] = []
  const collect = (list: XmlNode[]): void => {
    for (const node of list) {
      if (localName(tagOf(node)) === 'p') {
        found.push({ node, siblings: list, text: body([node]).paragraphs.at(-1)?.accepted.trim() ?? '' })
      } else collect(childrenOf(node))
    }
  }
  collect(tree)
  const written = found.filter(entry => entry.text)
  const before = earlier.map(line => line.trim()).filter(Boolean)
  let id = 1, changed = 0
  const stamp = () => ({ '@_w:id': String(id++), '@_w:author': author, '@_w:date': date })
  const markBreak = (paragraph: XmlNode, name: 'w:ins' | 'w:del'): void => {
    const children = childrenOf(paragraph)
    let properties = children.find(child => localName(tagOf(child)) === 'pPr')
    if (!properties) { properties = element('w:pPr', []); children.unshift(properties) }
    const list = childrenOf(properties)
    let format = list.find(child => localName(tagOf(child)) === 'rPr')
    if (!format) {
      format = element('w:rPr', [])
      const tail = list.findIndex(child => ['sectPr', 'pPrChange'].includes(localName(tagOf(child))))
      list.splice(tail < 0 ? list.length : tail, 0, format)
    }
    // The schema puts the tracked mark ahead of every other run property; Word calls the file damaged otherwise.
    childrenOf(format).unshift(element(name, [], stamp()))
  }
  const replaceContent = (paragraph: XmlNode, content: XmlNode[]): void => {
    const children = childrenOf(paragraph)
    const kept = children.filter(child => localName(tagOf(child)) === 'pPr')
    children.splice(0, children.length, ...kept, ...content)
  }
  const inserted = (entry: (typeof written)[number]): void => {
    const own = pieces(entry.node)
    if (own) replaceContent(entry.node, [element('w:ins', own.map(piece => run(piece.format, piece.text, 'w:t')), stamp())])
    else {
      const children = childrenOf(entry.node)
      for (const [index, child] of children.entries()) {
        if (localName(tagOf(child)) === 'r') children[index] = element('w:ins', [child], stamp())
      }
    }
    markBreak(entry.node, 'w:ins')
  }
  const rewritten = (entry: (typeof written)[number], old: string): void => {
    const own = pieces(entry.node)
    if (!own) {
      childrenOf(entry.node).push(element('w:del', [run(undefined, old, 'w:delText')], stamp()))
      for (const [index, child] of childrenOf(entry.node).entries()) {
        if (localName(tagOf(child)) === 'r') childrenOf(entry.node)[index] = element('w:ins', [child], stamp())
      }
      return
    }
    const current = own.map(piece => piece.text).join('')
    const lead = current.slice(0, current.length - current.trimStart().length), tail = current.slice(current.trimEnd().length)
    let at = 0, offset = 0
    const take = (length: number): Piece[] => {
      const taken: Piece[] = []
      for (let left = length; left > 0;) {
        const piece = own[at]
        if (!piece) break
        const text = piece.text.slice(offset, offset + left)
        taken.push({ format: piece.format, text })
        left -= text.length; offset += text.length
        if (offset >= piece.text.length) { at++; offset = 0 }
      }
      return taken
    }
    const content: XmlNode[] = []
    for (const step of phraseDiff(`${lead}${old}${tail}`, current)) {
      if (step.removed) {
        const format = (own[at] ?? own.at(-1))?.format
        content.push(element('w:del', [run(format, step.removed, 'w:delText')], stamp()))
      }
      if (step.added) content.push(element('w:ins', take(step.added.length).map(piece => run(piece.format, piece.text, 'w:t')), stamp()))
      if (step.same) content.push(...take(step.same.length).map(piece => run(piece.format, piece.text, 'w:t')))
    }
    replaceContent(entry.node, content)
  }
  const removed = (old: string): XmlNode => {
    const paragraph = element('w:p', [element('w:del', [run(undefined, old, 'w:delText')], stamp())])
    markBreak(paragraph, 'w:del')
    return paragraph
  }
  // Deleted paragraphs go before the paragraph that now follows them, or after the last one.
  const placeRemoved = (lines: readonly string[], next: number): void => {
    const anchor = written[next] ?? written.at(-1)
    const siblings = anchor?.siblings ?? childrenOf(childrenOf(tree.find(node => localName(tagOf(node)) === 'document') ?? {})
      .find(node => localName(tagOf(node)) === 'body') ?? {})
    const position = anchor ? siblings.indexOf(anchor.node) + (written[next] ? 0 : 1) : 0
    siblings.splice(position, 0, ...lines.map(removed))
  }
  let oldAt = 0, newAt = 0, gone: string[] = [], came = 0
  const settle = (): void => {
    const paired = Math.min(gone.length, came), start = newAt - came
    for (let index = 0; index < came; index++) {
      const entry = written[start + index], old = gone[index]
      if (!entry) continue
      if (index < paired && old !== undefined) rewritten(entry, old)
      else inserted(entry)
    }
    if (gone.length > paired) placeRemoved(gone.slice(paired), newAt)
    changed += Math.max(gone.length, came)
    gone = []; came = 0
  }
  for (const group of diffArrays(before, written.map(entry => entry.text))) {
    if (group.removed) { gone.push(...group.value); oldAt += group.value.length }
    else if (group.added) { came += group.value.length; newAt += group.value.length }
    else { settle(); oldAt += group.value.length; newAt += group.value.length }
  }
  settle()
  parts[BODY_PART] = strToU8(serialize(tree))
  return { bytes: zipSync(parts), changed }
}
