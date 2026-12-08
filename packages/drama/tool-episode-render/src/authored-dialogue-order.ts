/** Locate strongly recognized lines in source audio and compare their chronology to the authored order. */
import type { LinePlanShot } from './speech.ts'
import { speechCoverageTextKey, type SpeechCoverageWord } from './speech-coverage.ts'

interface DialogueAnchor {
  readonly line_index: number
  readonly text: string
  readonly recognized: string
  readonly anchors: readonly string[]
  readonly start_seconds: number
  readonly end_seconds: number
}

/** Two independently located lines spoken in reverse order within one selected shot. */
export interface AuthoredDialogueOrderFinding {
  readonly kind: 'authored_dialogue_out_of_order'
  readonly shot: number
  readonly start_seconds: number
  readonly end_seconds: number
  readonly expected: readonly [DialogueAnchor, DialogueAnchor]
}

interface WordRun {
  text: string
  readonly owners: SpeechCoverageWord[]
}

function wordRuns(words: readonly SpeechCoverageWord[]): WordRun[] {
  const runs: WordRun[] = []
  let run: WordRun | undefined
  let previousEnd = -Infinity
  for (const word of [...words].sort((first, second) => first.start_seconds - second.start_seconds)) {
    const text = speechCoverageTextKey(word.text)
    if (text.length === 0) continue
    if (run === undefined || word.start_seconds - previousEnd > 1) {
      run = { text: '', owners: [] }
      runs.push(run)
    }
    run.text += text
    for (let index = 0; index < text.length; index++) run.owners.push(word)
    previousEnd = Math.max(previousEnd, word.end_seconds)
  }
  return runs
}

function exactFragments(line: string, recognized: string): readonly string[] {
  if (line === recognized) return [line]
  // A longer line may contain ASR substitutions. Require two separate literal
  // anchors with at least 80% of the whole line matching.
  if (line.length < 12) return []
  const fragments: string[] = []
  let start = 0
  let differences = 0
  for (let index = 0; index <= line.length; index++) {
    if (index < line.length && line[index] === recognized[index]) continue
    if (index - start >= 4) fragments.push(line.slice(start, index))
    start = index + 1
    if (index < line.length && ++differences > line.length / 5) return []
  }
  return fragments.length >= 2 ? fragments : []
}

function locateLine(text: string, normalized: string, lineIndex: number, runs: readonly WordRun[]): DialogueAnchor | undefined {
  let match: DialogueAnchor | undefined
  for (const run of runs) {
    for (let offset = 0; offset + normalized.length <= run.text.length; offset++) {
      const end = offset + normalized.length
      const first = run.owners[offset]
      const last = run.owners[end - 1]
      if (first === undefined || last === undefined
        || first === run.owners[offset - 1] || last === run.owners[end]) continue
      const recognized = run.text.slice(offset, end)
      const anchors = exactFragments(normalized, recognized)
      if (anchors.length === 0) continue
      if (match !== undefined) return undefined
      match = { line_index: lineIndex + 1, text, recognized, anchors,
        start_seconds: first.start_seconds, end_seconds: last.end_seconds }
    }
  }
  return match
}

/**
 * Compare adjacent authored lines using unmodified, source-verified recognition words.
 * Reports only uniquely located, non-overlapping reversals. Missing or ambiguous evidence remains for listening review.
 * @param plan - The authored lines, bound by the caller to this render's source record.
 * @param words - Recognition words verified against the selected source and mapped onto the episode clock.
 * @returns Affected shots with both measured line ranges in authored order.
 */
export function reviewAuthoredDialogueOrder(plan: readonly LinePlanShot[],
  words: readonly SpeechCoverageWord[]): AuthoredDialogueOrderFinding[] {
  const wordsByShot = new Map<number, SpeechCoverageWord[]>()
  for (const word of words) {
    const shotWords = wordsByShot.get(word.shot)
    if (shotWords === undefined) wordsByShot.set(word.shot, [word])
    else shotWords.push(word)
  }
  const findings: AuthoredDialogueOrderFinding[] = []
  for (const { shot, lines } of plan) {
    const shotWords = wordsByShot.get(shot)
    if (shotWords === undefined || lines.length < 2 || new Set(shotWords.map(word => word.clip_index)).size !== 1) continue
    const runs = wordRuns(shotWords)
    const keys = lines.map(speechCoverageTextKey)
    const located = lines.map((line, index) => {
      const key = keys[index]
      if (key === undefined || key.length < 4 || keys.some((other, sibling) => sibling !== index && other.includes(key))) {
        return undefined
      }
      return locateLine(line, key, index, runs)
    })
    for (let index = 1; index < located.length; index++) {
      const first = located[index - 1]
      const second = located[index]
      if (first === undefined || second === undefined || second.end_seconds > first.start_seconds) continue
      findings.push({ kind: 'authored_dialogue_out_of_order', shot, start_seconds: second.start_seconds,
        end_seconds: first.end_seconds, expected: [first, second] })
    }
  }
  return findings
}
