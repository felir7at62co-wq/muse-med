/** Authorize the exact local bytes a decoder may borrow from the Session filesystem. */
import { createHash } from 'node:crypto'
import { lstat } from 'node:fs/promises'
import { extname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { FsError, type FsTarget } from '@deepseek-ai/dsh-fs'
import { ToolArgsError } from '@deepseek-ai/dsh-tools'

function inside(root: string, path: string) {
  const part = relative(root, path)
  return part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part)
}

function denied() {
  return new FsError('仅可核验本会话工作区内的本地独立文件。请检查读取权限、目录和链接。', 'FS_SANDBOX_DENIED')
}

function stale() {
  return new FsError('文件或工作区在读取期间变化。请对当前版本重新核验。', 'FS_STALE_VERSION')
}

/** File identity retained until the decoder returns its own content hashes. */
interface CheckedMediaFile {
  readonly role: string
  readonly path: string
  readonly sha256: string
  readonly record?: string
  readonly assertCurrent: () => Promise<void>
}

/**
 * Confine every input to the same local workspace, including in unrestricted sandbox mode.
 * @param fs - Session filesystem that grants or rejects the actual byte reads.
 * @param workspace - Sandbox root of this Session.
 * @param cwd - Current directory for relative arguments.
 * @param signal - Tool invocation lifetime.
 * @param assertSession - Check that the initiating turn and directory still own this operation.
 * @returns Canonical workspace and a reader with a shared per-invocation input limit.
 */
export async function productionReader(fs: Context['fs'], workspace: string, cwd: string, signal: AbortSignal, assertSession: () => void) {
  if (!isAbsolute(workspace) || /^[/\\]{2}/u.test(workspace) || fs.processPathFromHostPath(workspace) === undefined) throw denied()
  if ((await fs.lstat(workspace, {}, signal))?.type !== 'directory') throw denied()
  const directory = await fs.resolve(workspace, { signal })
  const root = fs.processPath(directory)
  if (!isAbsolute(root) || root === parse(root).root || /^[/\\]{2}/u.test(root) || fs.processPathFromHostPath(root) !== root
    || (await fs.stat(directory, signal))?.type !== 'directory') throw denied()
  let remaining = 4 * 1024 ** 3
  const files: CheckedMediaFile[] = []

  async function targetFor(path: string): Promise<FsTarget> {
    assertSession()
    if ((await fs.resolve(workspace, { signal })).targetKey !== directory.targetKey) throw stale()
    // Resolve only after checking every path component, so a link cannot select another reference.
    const parts = relative(root, path).split(sep)
    let entry = root
    for (const [i, part] of parts.entries()) {
      entry = join(entry, part)
      const info = await fs.lstat(entry, {}, signal)
      if (!info) throw new FsError('未找到成片或参考文件，请检查工作区内的文件路径。', 'FS_NOT_FOUND')
      if (info.type !== (i === parts.length - 1 ? 'file' : 'directory')) throw denied()
    }
    const target = await fs.resolve(path, { signal })
    if (!fs.contains(directory, target) || fs.processPath(target) !== path || fs.processPathFromHostPath(path) !== path) throw denied()
    // FsPathInfo omits link counts. Reject aliases before any content read.
    const physical = await lstat(path).catch((cause: unknown) => {
      throw new FsError('无法确认本地文件身份，请检查读取权限。', 'FS_IO_ERROR', { cause })
    })
    if (!physical.isFile() || physical.nlink !== 1) throw denied()
    return target
  }

  async function read(name: string, role: string): Promise<CheckedMediaFile> {
    signal.throwIfAborted()
    const local = process.platform === 'win32' ? name.replace(/^[a-z]:[\\/]/iu, '') : name
    if (!name.trim() || name.length > 4096 || name.includes('\0') || local.includes(':') || /^([/\\]{2}|~)/u.test(name)
      || name.split(/[/\\]/u).includes('..')) throw denied()
    const suffix = extname(name).toLowerCase()
    const record = role === 'source-record'
    const formats = record ? ['.json'] : role === 'subtitles' ? ['.srt', '.ass'] : role === 'film' || role === 'effect' || role.startsWith('shot-')
      ? ['.mp4', '.mov'] : ['.mp3', '.wav', '.flac', '.ogg', '.aac', '.m4a', '.mp4', '.mov']
    if (!formats.includes(suffix) || record && !name.endsWith('.source-record.json')) throw new ToolArgsError(['请核对成片、来源记录和参考文件的格式。'])
    const requested = resolve(cwd, name)
    const path = inside(workspace, requested) ? resolve(root, relative(workspace, requested)) : requested
    if (!inside(root, path)) throw denied()
    const target = await targetFor(path)
    const info = await fs.stat(target, signal)
    if (info?.type !== 'file' || !info.size) throw new FsError('核验需要非空常规文件。', 'FS_NOT_REGULAR_FILE')
    if (info.size > remaining || (record || role === 'subtitles') && info.size > 1024 ** 2) {
      throw new FsError('字幕和来源记录各限 1 MiB，所有输入合计上限为 4 GiB。请按集核验。', 'FS_TOO_LARGE')
    }
    remaining -= info.size
    const hash = createHash('sha256')
    const chunks: Uint8Array[] = []
    for (let offset = 0; offset < info.size;) {
      assertSession()
      const length = Math.min(1024 ** 2, info.size - offset)
      const bytes = await fs.readByteRange(target, { offset, length }, signal)
      if (!bytes.length || bytes.length > length) throw stale()
      hash.update(bytes)
      if (record) chunks.push(bytes)
      offset += bytes.length
    }
    const assertCurrent = async () => {
      const current = await targetFor(path)
      if (current.targetKey !== target.targetKey || (await fs.stat(current, signal))?.version !== info.version) throw stale()
    }
    await assertCurrent()
    const sha256 = hash.digest('hex')
    if (files[0]?.sha256 === sha256) throw new ToolArgsError(['请用独立的参考素材，不能用送检成片自身作对照。'])
    const checked = { role, path, sha256, assertCurrent, ...(record ? { record: Buffer.concat(chunks).toString('utf8') } : {}) }
    files.push(checked)
    return checked
  }

  return { root, files, read }
}
