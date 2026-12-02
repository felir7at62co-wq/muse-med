/** Exact manuscript quotation identities shared by independent review results. */
import { z } from 'zod'

/** Optional columns distinguish repeated spans on one extracted line using one-based Unicode code points. */
export const manuscriptReviewEvidenceSchema = z.strictObject({
  role: z.enum(['current', 'reference', 'candidate']), path: z.string().min(1),
  file_sha256: z.string().regex(/^[a-f0-9]{64}$/u), text_sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  line: z.number().int().positive(), quote: z.string().min(1).refine(value => value.trim().length > 0),
  column: z.number().int().positive().optional(),
})
/** A quoted original location, not a model paraphrase or an automatically inferred event. */
export type ManuscriptReviewEvidence = z.infer<typeof manuscriptReviewEvidenceSchema>

/** Longest prefix, in code points, of the actual line that a rejection message repeats. */
const DESCRIBED_LINE_CHARS = 60

/**
 * Name one rejected quotation by where it points and what the file says there. The reviewer's quotation itself is not
 * repeated: it may be text the reviewer produced, and a writer reading it would take it for the manuscript.
 * @param evidence - The reviewer's parsed quotation.
 * @param actual - The supplied line's actual text, or undefined when that line was not among the supplied lines.
 * @returns The file path, one-based line and that line's actual text.
 */
export function describeReviewEvidence(evidence: ManuscriptReviewEvidence, actual: string | undefined): string {
  const note = '(the reviewer\'s quotation is not repeated here)'
  if (actual === undefined) return `${evidence.path} line ${evidence.line}, which is not among the supplied lines ${note}`
  const characters = Array.from(actual.trim())
  const shown = characters.length > DESCRIBED_LINE_CHARS ? `${characters.slice(0, DESCRIBED_LINE_CHARS).join('')}…` : actual.trim()
  return `${evidence.path} line ${evidence.line}, which actually reads "${shown}" ${note}`
}

/** Match a literal quotation, checking its exact starting column when supplied.
 * @param text - Actual extracted line text returned to the reviewer.
 * @param evidence - Parsed quotation and optional Unicode column.
 * @returns Whether the line contains the quotation at its declared position.
 */
export function manuscriptQuotationMatches(text: string, evidence: Pick<ManuscriptReviewEvidence, 'quote' | 'column'>): boolean {
  if (evidence.column === undefined) return text.includes(evidence.quote)
  const characters = Array.from(text), quoted = Array.from(evidence.quote)
  return characters.slice(evidence.column - 1, evidence.column - 1 + quoted.length).join('') === evidence.quote
}
