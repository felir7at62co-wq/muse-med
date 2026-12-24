import type { posix } from 'node:path'
import { JubianError } from '@deepseek-ai/dsh-jubian'

/**
 * Bind lexical media checks to one native path implementation.
 * @param paths - The host's Node path implementation.
 * @returns File and directory checks that precede filesystem verification.
 */
export function mediaBatchPaths(paths: typeof posix): {
  absoluteLocalPath: (path: string) => string
  samePath: (first: string, second: string) => boolean
  inside: (root: string, path: string) => boolean
  assertDirectoryScope: (root: string, path: string) => void
} {
  const { relative, sep, isAbsolute, parse, resolve } = paths
  const windows = sep === '\\'

  function samePath(first: string, second: string): boolean {
    return relative(first, second) === ''
  }

  function inside(root: string, path: string): boolean {
    const child = relative(root, path)
    return child !== '' && child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child)
  }

  function absoluteLocalPath(path: string): string {
    if (!isAbsolute(path) || windows && !/^[A-Za-z]:[\\/]/u.test(path)) {
      throw new JubianError('INVALID_ARGUMENT', '批量下载需要本机绝对路径。')
    }
    const root = parse(path).root
    const parts = path.slice(root.length).split(/[\\/]/u)
    if (parts.some(part => !part || part === '.' || part === '..' || /[\u0000-\u001f:*?"<>|]|[ .]$/u.test(part))) {
      throw new JubianError('INVALID_ARGUMENT', '批量下载路径含有不明确的目录或文件名。')
    }
    if (windows && parts.some(part => /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part))) {
      throw new JubianError('INVALID_ARGUMENT', '批量下载不支持系统保留文件名。')
    }
    return resolve(path)
  }

  function assertDirectoryScope(root: string, path: string): void {
    if (!samePath(root, path) && !inside(root, path)) {
      throw new JubianError('INVALID_ARGUMENT', '批量下载目标不在已核项目目录内。')
    }
  }

  return { absoluteLocalPath, samePath, inside, assertDirectoryScope }
}
