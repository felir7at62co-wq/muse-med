// A drama folder a Bot made that holds nothing yet (feedback cda72ecf): its name carries a
// 19-digit Hongguo series id, but it has no source video, in 原片/ or at its top level, and no
// script, in episodes/*.md or scripts/*.md. A Bot that typed the id wrong leaves such folders
// beside the dramas in production; list_bots marks them so they can be told apart. Nothing is
// deleted here.
import { readdir } from 'node:fs/promises'
import { basename, extname, join } from 'node:path'

const HONGGUO_ID = /(?<!\d)\d{19}(?!\d)/u
const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.flv', '.ts'])

// The entries of a folder, or undefined when it cannot be read (missing, not a folder, no access).
const entriesOf = async (dir) => {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch {
    // An unreadable folder is not judged empty: it may be elsewhere, or not a drama folder at all.
    return undefined
  }
}
const hasFile = (entries, test) => (entries ?? []).some(entry => entry.isFile() && test(entry.name))

/**
 * Whether a working folder is an empty drama shell.
 * @param {string} dir Absolute folder path.
 * @returns {Promise<{ hongguoId: string } | undefined>} the series id its name carries, when it holds no video and no script.
 */
export async function emptyShellOf(dir) {
  const hongguoId = HONGGUO_ID.exec(basename(dir))?.[0]
  if (hongguoId === undefined) return undefined
  const top = await entriesOf(dir)
  if (top === undefined) return undefined
  const isVideo = name => VIDEO.has(extname(name).toLowerCase())
  const isScript = name => extname(name).toLowerCase() === '.md'
  if (hasFile(top, isVideo)) return undefined
  if (hasFile(await entriesOf(join(dir, '原片')), isVideo)) return undefined
  if (hasFile(await entriesOf(join(dir, 'episodes')), isScript)) return undefined
  if (hasFile(await entriesOf(join(dir, 'scripts')), isScript)) return undefined
  return { hongguoId }
}
