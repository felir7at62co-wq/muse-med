/** Visible tool names an unknown-tool failure suggests; internal to the tools package. */

/** How many similar visible tool names one unknown-tool failure may name. */
export const UNKNOWN_TOOL_SUGGESTION_LIMIT = 5

/**
 * Choose the visible tool names close enough to an unknown name to be worth
 * naming.
 *
 * A name is similar when one is a prefix or suffix of the other, or when their
 * edit distance is one or two: the shapes a typo, an abbreviation, or a renamed
 * tool takes. Only names the caller passes are considered, so the suggestions
 * come from the calling agent's own visible set and never another agent's.
 * @param requested - the unknown tool name the model asked for.
 * @param visible - tool names the calling agent can call.
 * @returns up to {@link UNKNOWN_TOOL_SUGGESTION_LIMIT} names, nearest first.
 */
export function similarToolNames(requested: string, visible: Iterable<string>): string[] {
  const ranked: { readonly name: string; readonly rank: number }[] = []
  for (const name of visible) {
    if (name === requested) continue
    const rank = similarityRank(requested, name)
    if (rank !== undefined) ranked.push({ name, rank })
  }
  ranked.sort((left, right) => left.rank - right.rank || (left.name < right.name ? -1 : 1))
  return ranked.slice(0, UNKNOWN_TOOL_SUGGESTION_LIMIT).map(entry => entry.name)
}

/**
 * Rank one candidate name: a prefix or suffix relation outranks an edit distance.
 * @param requested - the unknown tool name.
 * @param candidate - one visible tool name.
 * @returns the rank, or undefined when the names are not similar.
 */
function similarityRank(requested: string, candidate: string): number | undefined {
  if (requested.startsWith(candidate) || requested.endsWith(candidate)
    || candidate.startsWith(requested) || candidate.endsWith(requested)) return 0
  return editDistanceIsNear(requested, candidate) ? 1 : undefined
}

/**
 * Whether two names are within the distance one or two edits produce.
 * @param left - first compared name.
 * @param right - second compared name.
 * @returns whether the Levenshtein distance is between one and two.
 */
function editDistanceIsNear(left: string, right: string): boolean {
  if (Math.abs(left.length - right.length) > 2) return false
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index)
  for (let row = 1; row <= left.length; row += 1) {
    const current: number[] = [row]
    for (let column = 1; column <= right.length; column += 1) {
      current.push(Math.min(
        (previous[column] as number) + 1,
        (current[column - 1] as number) + 1,
        (previous[column - 1] as number) + (left[row - 1] === right[column - 1] ? 0 : 1),
      ))
    }
    previous = current
  }
  const distance = previous[right.length] as number
  return distance >= 1 && distance <= 2
}
