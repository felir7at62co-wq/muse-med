/**
 * Bound on the closing text a finished child hands to its parent, so several long reports that arrive together cannot
 * flood the parent's context.
 *
 * @module @deepseek-ai/dsh-subagent/report-bound
 */

import type { ContentBlock } from '@deepseek-ai/dsh-llm'

/** Deployment limits of a child's closing text, in characters. */
export interface ReportLimits {
  /** Longest closing text delivered to the parent whole; zero disables the bound. */
  readonly maxChars: number
  /** Characters the closing texts of one parent's simultaneous children may add up to; zero shares nothing. */
  readonly budgetChars: number
}

/** Smallest share a child keeps when many children settle together, unless `maxChars` is lower. */
const SHARE_FLOOR_CHARS = 2000
/** Part of the shown characters that comes from the start of the report; the rest comes from its end. */
const HEAD_SHARE = 0.6

/**
 * The longest closing text one settling child may deliver.
 * @param limits - configured limits.
 * @param children - the settling child plus the siblings still running under the same parent.
 * @returns the cap in characters, or `undefined` when the bound is disabled.
 */
export function reportCap(limits: ReportLimits, children: number): number | undefined {
  if (limits.maxChars === 0) return undefined
  if (limits.budgetChars === 0) return limits.maxChars
  const share = Math.max(Math.min(SHARE_FLOOR_CHARS, limits.maxChars), Math.floor(limits.budgetChars / Math.max(1, children)))
  return Math.min(limits.maxChars, share)
}

/**
 * Characters of the text blocks a child's closing message delivers.
 * @param output - the child's final output blocks.
 * @returns the length of its text, joined as the notice joins it.
 */
export function closingTextLength(output: readonly ContentBlock[]): number {
  return closingText(output).length
}

function closingText(output: readonly ContentBlock[]): string {
  return output.flatMap(block => block.type === 'text' && block.text.length > 0 ? [block.text] : []).join('\n\n')
}

function sliceStart(text: string, length: number): string {
  const cut = text.slice(0, length)
  return /[\uD800-\uDBFF]$/u.test(cut) ? cut.slice(0, -1) : cut
}

function sliceEnd(text: string, length: number): string {
  const cut = text.slice(text.length - length)
  return /^[\uDC00-\uDFFF]/u.test(cut) ? cut.slice(1) : cut
}

/**
 * Bound a child's closing text. Text beyond the cap is saved whole and replaced by its start and end around a note
 * that names the saved file, so the parent can read the part it needs.
 * @param output - the child's final output blocks.
 * @param cap - longest text delivered whole, in characters.
 * @param save - stores the complete text and returns where the parent can read it, or `undefined` when it could not be stored.
 * @returns `output` itself when its text fits, otherwise one text block with the bounded text followed by the blocks that are not text.
 */
export async function boundClosingText(
  output: readonly ContentBlock[], cap: number, save: (text: string) => Promise<string | undefined>,
): Promise<readonly ContentBlock[]> {
  const full = closingText(output)
  if (full.length <= cap) return output
  const path = await save(full)
  const head = sliceStart(full, Math.floor(cap * HEAD_SHARE)), tail = sliceEnd(full, cap - Math.floor(cap * HEAD_SHARE))
  const omitted = full.length - head.length - tail.length
  const note = `[This report has ${full.length} characters; the ${omitted} in the middle are omitted here. `
    + (path === undefined ? 'The complete report could not be saved.]'
      : `The complete report is saved at ${path}; read the part you need from that file.]`)
  return [{ type: 'text', text: `${head}\n\n${note}\n\n${tail}` }, ...output.filter(block => block.type !== 'text')]
}
