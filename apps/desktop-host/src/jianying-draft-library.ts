/** Read the explicit Windows JianyingPro draft root without changing editor settings. */
import { open } from 'node:fs/promises'
import { join, win32 } from 'node:path'

const MAX_SETTINGS_BYTES = 256 * 1024

function configuredRoot(settings: string): string | undefined {
  const general = /(?:^|\r?\n)\[General\][\t ]*\r?\n([^]*?)(?=\r?\n\[|$)/u.exec(settings)?.[1]
  const values = [...(general ?? '').matchAll(/^currentCustomDraftPath=(.*)$/gmu)]
  if (values.length !== 1) return undefined
  const value = values[0]?.[1]?.trim() ?? ''
  const unescaped = value.replaceAll('\\\\', '\\')
  const candidate = value.startsWith('\\\\') && !unescaped.startsWith('\\\\') ? `\\${unescaped}` : unescaped
  if (!/^(?:[a-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+)/iu.test(candidate)
    || /[\x00-\x1f"]/u.test(candidate)) return undefined
  return win32.normalize(candidate)
}

/** Saved draft root that differs from the root JianyingPro is configured to browse. */
export interface DraftLibraryMismatch {
  readonly active_root: string
  readonly saved_root: string
}

/**
 * Explain a different editor library without changing editor settings or the saved candidate.
 * @param mismatch - Saved and configured roots.
 * @returns Model- and user-facing recovery guidance shared by single-episode and batch results.
 */
export function draftLibraryWarning(mismatch: DraftLibraryMismatch): string {
  return `草稿已保存至 ${mismatch.saved_root}，但剪映当前保存设置中的草稿根目录是 ${mismatch.active_root}。`
    + '当前候选可能不会出现在草稿箱。如果要在草稿箱中使用，请先核对剪映设置中的草稿目录，'
    + '用 drama_draft_dir 保存确认的根目录，再以唯一新名称生成；保留已保存的候选。'
}

/**
 * Read the editor's explicit custom library without changing its settings.
 * @param localAppData - Windows per-user application data directory.
 * @returns The saved absolute root when the setting can be read and has one valid value.
 */
export async function readJianyingDraftLibraryRoot(localAppData = process.env.LOCALAPPDATA): Promise<string | undefined> {
  if (!localAppData || !win32.isAbsolute(localAppData)) return undefined
  const file = join(localAppData, 'JianyingPro', 'User Data', 'Config', 'globalSetting')
  try {
    const handle = await open(file, 'r')
    try {
      if (!(await handle.stat()).isFile()) return undefined
      const contents = Buffer.alloc(MAX_SETTINGS_BYTES + 1)
      const { bytesRead } = await handle.read({ buffer: contents })
      if (bytesRead > MAX_SETTINGS_BYTES) return undefined
      return configuredRoot(contents.toString('utf8', 0, bytesRead).replace(/^\uFEFF/u, ''))
    } finally { await handle.close() }
  } catch { return undefined }
}

/**
 * Compare a requested root with the saved editor setting on Windows.
 * @param requestedRoot - Explicit target supplied for draft generation.
 * @param localAppData - Windows per-user application data directory.
 * @returns Both roots when the editor is configured to browse a different location, or undefined otherwise.
 */
export async function jianyingDraftLibraryMismatch(requestedRoot: string,
  localAppData = process.env.LOCALAPPDATA): Promise<DraftLibraryMismatch | undefined> {
  const active = await readJianyingDraftLibraryRoot(localAppData)
  const canonical = (path: string) => win32.normalize(path).replace(/\\+$/u, '').toLowerCase()
  if (active === undefined || canonical(active) === canonical(requestedRoot)) return undefined
  return { active_root: active, saved_root: requestedRoot }
}
