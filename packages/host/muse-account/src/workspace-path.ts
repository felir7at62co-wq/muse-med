/** Lexical comparisons for paths used by Muse workspace tools. */
import { isAbsolute, relative, sep } from 'node:path'

/**
 * Compare paths using the host's path rules. Callers resolve symbolic links where required.
 * @param root - Directory allowed by the calling tool.
 * @param path - Candidate path to compare with the directory.
 * @returns Whether the path names the root itself or one of its descendants.
 */
export function within(root: string, path: string): boolean {
  const inside = relative(root, path)
  return inside === '' || (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside))
}
