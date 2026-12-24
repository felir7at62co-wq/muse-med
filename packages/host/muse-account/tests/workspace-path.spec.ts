/** Workspace containment uses native path components and leaves link resolution to the caller. */
import { mkdir, mkdtemp, realpath, rm, symlink, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { expect, it } from 'vitest'
import { within } from '../src/workspace-path.ts'

it('includes the root and dot-prefixed filenames while excluding parents and sibling directories', () => {
  const root = resolve('project')
  expect(within(root, root)).toBe(true)
  expect(within(root, join(root, '第1集', '..draft', '剧本.md'))).toBe(true)
  expect(within(root, join(root, '..draft'))).toBe(true)
  expect(within(root, dirname(root))).toBe(false)
  expect(within(root, join(root, '..', 'project-copy', '剧本.md'))).toBe(false)
})

it('uses native case, separator and drive rules', () => {
  const root = resolve('Project')
  expect(within(root, resolve('project', 'cover.png'))).toBe(process.platform === 'win32')
  expect(within(root, join(root, '..\\outside'))).toBe(process.platform !== 'win32')
  if (process.platform === 'win32') {
    expect(within('C:\\Project', 'c:\\Project\\cover.png')).toBe(true)
    expect(within('C:\\Project', 'D:\\Project\\cover.png')).toBe(false)
  }
})

it('distinguishes a link inside the workspace from its resolved target outside', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'muse-workspace-path-'))
  try {
    const base = await realpath(folder)
    const root = join(base, 'project'), target = join(base, 'other'), link = join(root, 'assets')
    await mkdir(root)
    await mkdir(target)
    await symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')
    try {
      expect(within(root, link)).toBe(true)
      expect(within(root, await realpath(link))).toBe(false)
    } finally {
      await unlink(link)
    }
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
})
