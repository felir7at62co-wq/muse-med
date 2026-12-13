/** Conservative display suggestions over an already-authorized complete text page. */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-api-workspace-files'
import { manuscriptDialogue } from './manuscript-advisories.ts'
import { manuscriptScenes } from './manuscript-scenes.ts'

/**
 * Recognize a complete plain screenplay using the existing scene and dialogue parsers.
 * Unknown lines, formatted content and incomplete scenes retain their existing viewer.
 * @param text - Complete text within the caller's existing read limits.
 * @returns Whether every nonblank line has an ordinary screenplay role.
 */
export function plainManuscriptReading(text: string): boolean {
  if (/[`*_~<>\[\]{}|\\$@]/u.test(text) || /\b(?:https?:\/\/|www\.)/iu.test(text)) return false
  const scenes = manuscriptScenes(text)
  if (scenes.length === 0) return false
  for (const scene of scenes) {
    if (!/^\d+:\d+(?::occurrence-\d+)?$/u.test(scene.id)) return false
    if (scene.prefix.split('\n').some(line => line.trim() !== ''
      && !/^第\s*[\d一二三四五六七八九十百零〇]+\s*集$/u.test(line.trim()))) return false
    const lines = scene.text.split('\n').map((quote, index) => ({ quote, line: scene.startLine + index }))
      .filter(line => line.quote.trim() !== '')
    const [heading, castLine, ...body] = lines
    if (heading?.quote.trim() !== scene.heading || castLine === undefined || body.length === 0) return false
    const cast = /^人物\s*[：:]\s*(.+)$/u.exec(castLine.quote.trim())?.[1]
    if (cast === undefined) return false
    const names = cast.split(/[、，,]/u).map(name => name.trim())
    if (names.some(name => !/^[\p{L}][\p{L}\p{N}·・\s]*$/u.test(name))) return false
    for (const line of body) {
      if (/^\s*[▲△]\s*\S/u.test(line.quote)) continue
      const dialogue = manuscriptDialogue({ path: '', scene: scene.id, episode: scene.episode, ...line })
      if (dialogue === undefined || !names.includes(dialogue.speaker)) return false
    }
  }
  return true
}

/**
 * Register only a display preference; no file, history, account or model is read here.
 * @param ctx - Owner of this provider's effect lifetime.
 */
export function installManuscriptReading(ctx: Context): void {
  ctx.on('workspace-files/presentation', async (_scope, page, signal, next) => {
    const existing = await next()
    signal.throwIfAborted()
    return existing ?? (plainManuscriptReading(page.text) ? 'source-lines' : undefined)
  })
}
