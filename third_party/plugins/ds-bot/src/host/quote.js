// Quoted lines for message_bot (feedback d5a01694): a Bot that passes on what a file says names the file and its line
// range instead of retelling it, so 「看不出」 cannot turn into 「没有」 on the way. The lines are read when the message
// is sent, numbered as in the file, and go along word for word; a file that cannot be read, a range past its end, or
// `contains` text the lines do not hold fails the send with what to fix.

import { readFile } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'

/** The most lines one quote carries. */
export const QUOTE_LINES_MAX = 200
/** The most characters one quote carries. */
export const QUOTE_CHARS_MAX = 20_000

// A fence longer than any backtick run in the text, so the quote cannot close it early.
const fenceFor = (text) => {
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map(match => match[0].length))
  return '`'.repeat(Math.max(3, longest + 1))
}

/**
 * Read one quote for a message.
 * @param {{ path?: unknown, start_line?: unknown, end_line?: unknown, contains?: unknown }} quote The tool's `quote` argument.
 * @param {{ base?: string, closedTo?: (path: string) => Promise<string | undefined> }} where `base`: the folder a
 *   relative path starts from; `closedTo`: why a path may not be read by this Bot, if it may not.
 * @returns {Promise<{ text: string } | { error: string }>} The block that goes after the message, or why nothing is sent.
 */
export async function readQuote(quote, { base, closedTo } = {}) {
  const path = typeof quote?.path === 'string' ? quote.path.trim() : ''
  if (path === '') return { error: 'Not sent: quote.path names no file.' }
  const start = quote.start_line
  const end = quote.end_line ?? start
  if (!Number.isSafeInteger(start) || start < 1 || !Number.isSafeInteger(end) || end < start) {
    return { error: 'Not sent: quote.start_line must be a line number from 1, and quote.end_line, when given, no smaller than it.' }
  }
  if (end - start + 1 > QUOTE_LINES_MAX) return { error: `Not sent: a quote carries at most ${QUOTE_LINES_MAX} lines; this one asks for ${end - start + 1}. Quote the part that matters, or send the path for the other Bot to read.` }
  const full = isAbsolute(path) || base === undefined ? path : resolve(base, path)
  const closed = await closedTo?.(full)
  if (closed !== undefined) return { error: `Not sent: ${closed}` }
  let content
  try {
    content = await readFile(full, 'utf8')
  } catch (error) {
    return { error: `Not sent: ${path} cannot be read (${error?.code ?? 'error'}). Check the path; a relative one starts from ${base ?? 'the working folder'}.` }
  }
  const lines = content.replace(/\r\n?/g, '\n').split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (end > lines.length) return { error: `Not sent: ${path} has ${lines.length} lines, so lines ${start}–${end} are not all there. Read the file again and quote the lines it has now.` }
  const picked = lines.slice(start - 1, end)
  const body = picked.join('\n')
  if (typeof quote.contains === 'string' && quote.contains !== '' && !body.includes(quote.contains)) {
    return { error: `Not sent: lines ${start}–${end} of ${path} do not contain "${quote.contains}". Read them again and quote the lines that say it, or say what they do say.` }
  }
  if (body.length > QUOTE_CHARS_MAX) return { error: `Not sent: lines ${start}–${end} of ${path} are ${body.length} characters; a quote carries at most ${QUOTE_CHARS_MAX}. Quote fewer lines.` }
  const range = start === end ? `line ${start}` : `lines ${start}–${end}`
  const fence = fenceFor(body)
  return { text: `Quoted word for word from ${full}, ${range}, as the file read when this was sent:\n${fence}\n${body}\n${fence}` }
}
