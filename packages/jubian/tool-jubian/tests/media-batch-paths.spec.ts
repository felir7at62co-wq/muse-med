import { posix, win32 } from 'node:path'
import { expect, it } from 'vitest'
import { mediaBatchPaths } from '../src/media-batch-paths.ts'

const windows = mediaBatchPaths(win32)
const unix = mediaBatchPaths(posix)

it.each(['relative.mp4', 'C:relative.mp4', '/rooted.mp4', '\\clip.mp4', '\\\\server\\share\\video.mp4',
  '\\\\?\\C:\\film\\video.mp4', '//server/share/video.mp4'])('refuses a Windows path without an absolute local drive: %s', (path) => {
  expect(() => windows.absoluteLocalPath(path)).toThrow('本机绝对路径')
})

it.each(['NUL', 'aux.txt', 'Con.mp4', 'prn', 'com1.mov', 'LPT9.backup.mp4'])(
  'reserves the Windows component %s only on Windows', (name) => {
    expect(() => windows.absoluteLocalPath('D:/film/' + name + '/clip.mp4')).toThrow('系统保留文件名')
    const path = '/film/' + name + '/clip.mp4'
    expect(unix.absoluteLocalPath(path)).toBe(path)
  })

it.each(['../clip.mp4', './clip.mp4', 'take//clip.mp4', 'take /clip.mp4', 'clip.mp4.', 'clip.mp4:stream'])(
  'refuses ambiguous components on both platforms: %s', (suffix) => {
    expect(() => windows.absoluteLocalPath('D:/film/' + suffix)).toThrow('不明确')
    expect(() => unix.absoluteLocalPath('/film/' + suffix)).toThrow('不明确')
  })

it('uses Windows drive and case rules for output and repeated directory checks', () => {
  const root = 'D:\\Film'
  expect(windows.absoluteLocalPath('D:/Film/COM10/clip.mp4')).toBe('D:\\Film\\COM10\\clip.mp4')
  expect(windows.samePath(root, 'd:/film')).toBe(true)
  expect(windows.inside(root, root)).toBe(false)
  expect(windows.inside(root, 'd:/film/take/clip.mp4')).toBe(true)
  expect(() => { windows.assertDirectoryScope(root, root) }).not.toThrow()
  expect(() => { windows.assertDirectoryScope(root, 'd:/film/take') }).not.toThrow()
  for (const path of ['D:/', 'D:/films', 'D:/film/../other', 'E:/film/take']) {
    expect(() => { windows.assertDirectoryScope(root, path) }).toThrow('不在已核项目目录内')
  }
})

it('preserves POSIX case and distinguishes an output file from its own root', () => {
  expect(() => unix.absoluteLocalPath('film/clip.mp4')).toThrow('本机绝对路径')
  expect(unix.samePath('/film', '/Film')).toBe(false)
  expect(unix.inside('/film', '/film')).toBe(false)
  expect(unix.inside('/film', '/film/..take/clip.mp4')).toBe(true)
  expect(() => { unix.assertDirectoryScope('/film', '/film') }).not.toThrow()
  expect(() => { unix.assertDirectoryScope('/film', '/film/take') }).not.toThrow()
  for (const path of ['/', '/Film/take', '/films', '/film/../other']) {
    expect(() => { unix.assertDirectoryScope('/film', path) }).toThrow('不在已核项目目录内')
  }
})
