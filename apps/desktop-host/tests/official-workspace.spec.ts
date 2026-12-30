/** Desktop grants official downloads only the current, writable Session's local directory. */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import SandboxPolicy, { setSandboxMode } from '@deepseek-ai/dsh-sandbox-policy'
import Sessions, { type Session } from '@deepseek-ai/dsh-session'
import Projections from '@deepseek-ai/dsh-session-projection'
import { expect, it, onTestFinished, vi } from 'vitest'
import { registerOfficialWorkspace } from '../src/official-workspace.ts'

async function fixture() {
  const temporary = await mkdtemp(join(tmpdir(), 'muse-official-workspace-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { await rm(temporary, { recursive: true, force: true }) }
  })
  const root = await realpath(temporary)
  const project = join(root, 'Project A')
  await mkdir(project)
  await ctx.plugin(Sessions)
  await ctx.plugin(Projections)
  const filesystem = await ctx.plugin(LocalFileSystem, { cwd: root })
  await ctx.plugin(SandboxPolicy, { mode: 'workspace-write', workspaceRoot: root })
  const owner = await ctx.plugin(registerOfficialWorkspace)
  const session = ctx.sessions.create(undefined, { meta: { cwd: project } })
  const grant = (current: Session = session) => ctx.jubianOfficialWorkspace(current, new AbortController().signal)
  return { ctx, root, project, owner, session, grant, filesystem }
}

it('grants only the Session directory and follows changes to the Session permission', async () => {
  const { ctx, project, session, grant, owner } = await fixture()
  expect(await grant()).toBe(project)
  setSandboxMode(session, 'read-only')
  expect(await grant()).toBeUndefined()
  setSandboxMode(session, 'danger-full-access')
  expect(await grant()).toBe(project)
  await owner.dispose()
  expect(ctx.get('jubianOfficialWorkspace')).toBeUndefined()
})

it('does not substitute the Host fallback for a Session without a working directory', async () => {
  const { ctx, root, grant } = await fixture()
  const session = ctx.sessions.create()
  expect(ctx.sandboxPolicy.resolve({ session }).workspaceRoot).toBe(root)
  expect(await grant(session)).toBeUndefined()
})

it('requires a live Session and rejects its old instance when an id is reused', async () => {
  const { ctx, project, grant } = await fixture()
  const options = { meta: { cwd: project } }
  const session = ctx.sessions.prepare(undefined, options)
  expect(await grant(session)).toBeUndefined()
  const leave = ctx.effect(() => ctx.sessions.enter(session))
  ctx.sessions.announce(session)
  expect(await grant(session)).toBe(project)
  await leave()
  expect(await grant(session)).toBeUndefined()
  const replacement = ctx.sessions.create(session.id, options)
  expect(await grant(session)).toBeUndefined()
  expect(await grant(replacement)).toBe(project)
})

it('declines absent directories, regular files and linked workspaces', async () => {
  const { ctx, root, project, grant } = await fixture()
  const path = join(root, 'entry')
  const session = ctx.sessions.create(undefined, { meta: { cwd: path } })
  expect(await grant(session)).toBeUndefined()
  await writeFile(path, 'not a directory')
  expect(await grant(session)).toBeUndefined()
  const link = join(root, 'linked')
  await symlink(project, link, process.platform === 'win32' ? 'junction' : 'dir')
  expect(await grant(ctx.sessions.create(undefined, { meta: { cwd: link } }))).toBeUndefined()
})

it('requires a direct Host mapping for the directory', async () => {
  const { ctx, root, project, grant } = await fixture()
  using mapping = vi.spyOn(ctx.fs, 'processPathFromHostPath')
  mapping.mockReturnValueOnce(undefined).mockReturnValueOnce(root)
  expect(await grant()).toBeUndefined()
  expect(await grant()).toBeUndefined()
  expect(await grant()).toBe(project)
})

it('honors a permission change while the filesystem checks the directory', async () => {
  const { ctx, session, grant } = await fixture()
  const stat = ctx.fs.stat.bind(ctx.fs)
  using observed = vi.spyOn(ctx.fs, 'stat')
  observed.mockImplementationOnce(async (...args) => {
    const info = await stat(...args)
    setSandboxMode(session, 'read-only')
    return info
  })
  expect(await grant()).toBeUndefined()
  expect(observed).toHaveBeenCalledOnce()
})

it('does not carry a directory check across a filesystem replacement', async () => {
  const { ctx, root, project, filesystem, grant } = await fixture()
  const stat = ctx.fs.stat.bind(ctx.fs)
  using observed = vi.spyOn(ctx.fs, 'stat')
  observed.mockImplementationOnce(async (...args) => {
    const info = await stat(...args)
    await filesystem.dispose()
    await ctx.plugin(LocalFileSystem, { cwd: root })
    return info
  })
  expect(await grant()).toBeUndefined()
  expect(observed).toHaveBeenCalledOnce()
  expect(await grant()).toBe(project)
})
