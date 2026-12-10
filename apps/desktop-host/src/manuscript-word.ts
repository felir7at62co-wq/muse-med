/** Word main-body XML, read through its tracked changes. No office program is involved. */
import { XMLParser } from 'fast-xml-parser'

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

const SYMBOLS: Record<string, string> = { tab: '\t', noBreakHyphen: '‑', softHyphen: '­', br: '\n', cr: '\n' }
/** Elements recording earlier formatting; what they hold is not content. */
const FORMER_FORMAT = new Set(['pPrChange', 'rPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange'])
const INSERTED = new Set(['ins', 'moveTo'])
const DELETED = new Set(['del', 'moveFrom'])

interface Paragraph {
  accepted: string
  original: string
  /** The paragraph break itself is a tracked change, so one side runs this paragraph into the next. */
  mark?: 'insert' | 'delete'
}

function body(nodes: XmlNode[]): { paragraphs: Paragraph[]; revisions: WordRevision[] } {
  const paragraphs: Paragraph[] = [], revisions: WordRevision[] = []
  let paragraph: Paragraph = { accepted: '', original: '' }
  let open: XmlNode | undefined
  const add = (text: string, change: XmlNode | undefined): void => {
    const kind = change === undefined ? undefined : INSERTED.has(localName(tagOf(change))) ? 'insert' : 'delete'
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
          if (INSERTED.has(name)) paragraph.mark = 'insert'
          else if (DELETED.has(name)) paragraph.mark = 'delete'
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
    if (paragraph.mark === gone) carried = text
    else { lines.push(text); carried = '' }
  }
  if (carried) lines.push(carried)
  return lines.join('\n')
}

/**
 * Extract main-body paragraphs, table cells included, from `word/document.xml`.
 * @param xml - Well-formed part text; the caller has already rejected document types and entities.
 * @returns Accepted and original text with the tracked changes between them.
 */
export function readWordBody(xml: string): WordBody {
  const { paragraphs, revisions } = body(parse(xml))
  return { text: join(paragraphs, 'accepted'), original: join(paragraphs, 'original'), revisions }
}
