/** Bounded local manuscript extraction for revision comparisons; source files remain unchanged. */
import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { extname, resolve } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { XMLParser } from 'fast-xml-parser'
import { SyntaxValidator } from 'fast-xml-validator'
import { HarnessError } from '@deepseek-ai/dsh-llm'

/** Exact source identity and extracted reading text. */
export interface ManuscriptDocument {
  path: string
  sha256: string
  text: string
}

/** Body and original bytes decoded from the same bounded file read. */
export interface ManuscriptFile {
  document: ManuscriptDocument
  bytes: Uint8Array
}

/** Limits enforced before decompression and comparison. */
export interface DocumentLimits {
  maxFileBytes: number
  maxTextChars: number
}

/** Why one path could not be read as manuscript text; each names a condition the caller reports per file. */
export type ManuscriptReadCode = 'MANUSCRIPT_FORMAT' | 'MANUSCRIPT_FILE' | 'MANUSCRIPT_SIZE'
  | 'MANUSCRIPT_INVALID_DOCX' | 'MANUSCRIPT_INVALID_TEXT' | 'MANUSCRIPT_TRACKED_CHANGES' | 'MANUSCRIPT_DOCX_TEXTBOX'

/**
 * One path cannot supply manuscript text: it is not a supported format, not a plain file within the
 * limits, or its bytes are not a readable Word body or UTF-8 text. The failure is confined to that
 * path; a batch that needs every file reports it, and one that can proceed skips only this file.
 */
export class ManuscriptReadError extends HarnessError {
  declare readonly code: ManuscriptReadCode

  /**
   * @param message - What could not be read and the condition that stopped it.
   * @param code - Which read condition failed.
   * @param options - The decoder or parser failure, when one caused it.
   */
  constructor(message: string, code: ManuscriptReadCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'ManuscriptReadError'
  }
}

/** @param path - File name. @returns Whether this reader supports its manuscript format. */
export function isManuscript(path: string): boolean {
  return ['.md', '.txt', '.docx'].includes(extname(path).toLowerCase())
}

function wordText(xml: string): string {
  if (/<!DOCTYPE|<!ENTITY/u.test(xml)) throw new ManuscriptReadError('MANUSCRIPT_INVALID_DOCX: Word 正文不接受自定义实体。', 'MANUSCRIPT_INVALID_DOCX')
  try { SyntaxValidator.validate(xml, { multipleRoots: false }) }
  catch (error) {
    throw new ManuscriptReadError('MANUSCRIPT_INVALID_DOCX: Word XML 无法解析。', 'MANUSCRIPT_INVALID_DOCX', { cause: error })
  }
  // Revision marks need an explicit editorial decision; neither silently accept nor reject them.
  if (/<(?:\w+:)?(?:ins|del|moveFrom|moveTo)\b/u.test(xml)) {
    throw new ManuscriptReadError('MANUSCRIPT_TRACKED_CHANGES: 请先在 Word 中确认修订，再比较最终正文；源文件未改动。',
      'MANUSCRIPT_TRACKED_CHANGES')
  }
  if (/<(?:\w+:)?txbxContent\b/u.test(xml)) {
    throw new ManuscriptReadError('MANUSCRIPT_DOCX_TEXTBOX: 文本框正文暂不支持可靠排序，请另存为普通段落后比较。', 'MANUSCRIPT_DOCX_TEXTBOX')
  }
  const parsed: unknown = new XMLParser({ preserveOrder: true, ignoreAttributes: true,
    parseTagValue: false, trimValues: false, processEntities: true }).parse(xml)
  const paragraphs: string[] = []
  let paragraph = ''
  const walk = (value: unknown, inText = false): void => {
    if (!Array.isArray(value)) return
    const nodes: unknown[] = value
    for (const node of nodes) {
      if (node === null || typeof node !== 'object') continue
      for (const [key, children] of Object.entries(node)) {
        const local = key.split(':').at(-1)
        if (key === '#text') { if (inText) paragraph += String(children); continue }
        if (local === 'tab') { paragraph += '\t'; continue }
        if (local === 'noBreakHyphen') { paragraph += '\u2011'; continue }
        if (local === 'softHyphen') { paragraph += '\u00ad'; continue }
        if (local === 'br' || local === 'cr') { paragraph += '\n'; continue }
        if (local === 'p') {
          const previous = paragraph
          paragraph = ''
          walk(children)
          paragraphs.push(paragraph)
          paragraph = previous
        } else walk(children, inText || local === 't')
      }
    }
  }
  walk(parsed)
  return paragraphs.join('\n')
}

/**
 * Read Markdown, UTF-8 text, or Word main-body paragraphs including table cells.
 * @param path - Local file path; relative paths resolve from cwd.
 * @param cwd - Owning workspace, never the process launch directory.
 * @param limits - Byte and expanded-text limits.
 * @param signal - Initiating operation cancellation.
 * @returns Canonical path, exact file hash, and body text; headers, comments and text boxes are not editorial body.
 */
export async function readManuscript(path: string, cwd: string, limits: DocumentLimits,
  signal: AbortSignal): Promise<ManuscriptDocument> {
  return (await readManuscriptFile(path, cwd, limits, signal)).document
}

/** Read exact original bytes and body together for recoverable version snapshots.
 * @param path - Explicit manuscript path.
 * @param cwd - Owning workspace.
 * @param limits - Byte and extracted-body limits.
 * @param signal - Operation cancellation.
 * @returns Original bytes and their corresponding extracted document; comments remain in Word bytes.
 */
export async function readManuscriptFile(path: string, cwd: string, limits: DocumentLimits,
  signal: AbortSignal): Promise<ManuscriptFile> {
  signal.throwIfAborted()
  const absolute = resolve(cwd, path)
  if (!isManuscript(absolute)) throw new ManuscriptReadError('MANUSCRIPT_FORMAT: 仅支持 .md、.txt 和 .docx。', 'MANUSCRIPT_FORMAT')
  const info = await lstat(absolute)
  if (!info.isFile() || info.isSymbolicLink() || info.size > limits.maxFileBytes) {
    throw new ManuscriptReadError(`MANUSCRIPT_FILE: 文稿必须是大小限制内的普通文件（当前 ${info.size} 字节，上限 ${limits.maxFileBytes} 字节；不接受符号链接）。`,
      'MANUSCRIPT_FILE')
  }
  const bytes = await readFile(absolute, { signal })
  if (bytes.length > limits.maxFileBytes) {
    throw new ManuscriptReadError(`MANUSCRIPT_SIZE: 文件读取期间超出大小限制（实际 ${bytes.length} 字节，上限 ${limits.maxFileBytes} 字节）。`,
      'MANUSCRIPT_SIZE')
  }
  let text: string
  if (extname(absolute).toLowerCase() === '.docx') {
    let expanded = 0
    let parts: Record<string, Uint8Array>
    try {
      parts = unzipSync(bytes, { filter(entry) {
        if (entry.name !== 'word/document.xml') return false
        expanded += entry.originalSize
        if (expanded > limits.maxTextChars * 8) {
          throw new ManuscriptReadError(`MANUSCRIPT_SIZE: Word 正文解压后过大（已解压 ${expanded} 字节，上限 ${limits.maxTextChars * 8} 字节）。`,
            'MANUSCRIPT_SIZE')
        }
        return true
      } })
    } catch (error) {
      if (error instanceof ManuscriptReadError) throw error
      throw new ManuscriptReadError('MANUSCRIPT_INVALID_DOCX: Word 文件无法解压，可能已损坏；请重新导出后再比较。',
        'MANUSCRIPT_INVALID_DOCX', { cause: error })
    }
    const document = parts['word/document.xml']
    if (document === undefined) throw new ManuscriptReadError('MANUSCRIPT_INVALID_DOCX: 缺少 Word 正文。', 'MANUSCRIPT_INVALID_DOCX')
    text = wordText(strFromU8(document))
  } else {
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    catch (error) {
      throw new ManuscriptReadError('MANUSCRIPT_INVALID_TEXT: 文本不是有效的 UTF-8；请另存为 UTF-8 后再比较。',
        'MANUSCRIPT_INVALID_TEXT', { cause: error })
    }
  }
  if (text.length > limits.maxTextChars) {
    throw new ManuscriptReadError(`MANUSCRIPT_SIZE: 文稿过长（提取后 ${text.length} 字，上限 ${limits.maxTextChars} 字），请按实际分集比较，不截断检查。`,
      'MANUSCRIPT_SIZE')
  }
  signal.throwIfAborted()
  return { document: { path: await realpath(absolute), sha256: createHash('sha256').update(bytes).digest('hex'), text }, bytes }
}
