// Another folder for the same drama (feedback 4a7fc9b9): a Bot that set up a second workspace for a drama worked there,
// 30 episodes went under the default workspace while the standard 转写生产 folder showed 0, and the originals were
// copied twice (359 MB). When a Bot's working folder is set, the folders that already hold the same drama are named, so
// whoever set it can move back before work splits. A drama is known by the 19-digit Hongguo series id in its folder
// name; without one, by the same folder name, when the other folder already holds drama work. Nothing is moved here.

import { readdir } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'

const HONGGUO_ID = /(?<!\d)\d{19}(?!\d)/u
// What a drama folder holds once work has started (progress.js counts the same places).
const DRAMA_MARKS = new Set(['原片', 'episodes', 'transcript', 'final', 'qa', '原片-已移到TOS.json'])
/** How deep below a team folder another drama folder is looked for (team → 转写生产 → drama, and one more). */
export const TWIN_DEPTH = 3
// A bound on the folders one look reads, so a huge tree costs a bounded time.
const TWIN_READS_MAX = 2000

const entriesOf = async (dir) => {
  try {
    return await readdir(dir, { withFileTypes: true })
  } catch {
    // A folder that cannot be read holds no twin this look can see.
    return []
  }
}
const isDramaWork = entries => entries.some(entry => DRAMA_MARKS.has(entry.name))
const inside = (path, root) => {
  const rel = relative(root, path)
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !rel.startsWith(sep))
}

/**
 * The other folders that hold the drama of `dir`.
 * @param {string} dir The working folder being set, absolute.
 * @param {{ roots: { path: string, depth: number }[] }} where Folders to look under and how many levels deep.
 * @returns {Promise<string[]>} Absolute paths of other folders of the same drama, sorted, without `dir`, its parents or its subfolders.
 */
export async function dramaTwinsOf(dir, { roots }) {
  const target = resolve(dir)
  const name = basename(target)
  const id = HONGGUO_ID.exec(name)?.[0]
  if (name === '') return []
  const found = new Set()
  const seen = new Set()
  let reads = 0
  const visit = async (folder, depth) => {
    if (seen.has(folder) || reads >= TWIN_READS_MAX) return
    seen.add(folder)
    reads += 1
    const entries = await entriesOf(folder)
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      const path = join(folder, entry.name)
      const same = id !== undefined ? HONGGUO_ID.exec(entry.name)?.[0] === id : entry.name === name
      if (same && !inside(path, target) && !inside(target, path)) {
        if (id !== undefined || isDramaWork(await entriesOf(path))) found.add(path)
        continue
      }
      if (depth > 1) await visit(path, depth - 1)
    }
  }
  for (const root of roots) {
    if (typeof root?.path === 'string' && root.path !== '') await visit(resolve(root.path), root.depth)
  }
  return [...found].sort()
}
