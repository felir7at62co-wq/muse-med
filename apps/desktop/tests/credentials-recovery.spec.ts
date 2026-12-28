import { mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { inspectDesktopCredentialsRecovery } from '../src/credentials-recovery.ts'

const broken = Buffer.from('version: 1\nrefs:\n  TEST: "fictitious" dangling\n')

function startupMessage(path: string, position = 'line 3, column 22'): string {
  return 'dsh: startup failed: 1 required plugin did not activate\n\nFailed plugins (1):\n  credentials\n'
    + `    Error: credentials-local: invalid document at ${path}: UNEXPECTED_TOKEN at ${position}`
}

async function fixture() {
  const scratch = await mkdtemp(join(tmpdir(), 'muse-credentials-recovery-'))
  onTestFinished(async () => { await rm(scratch, { recursive: true, force: true }) })
  const home = await realpath(scratch)
  const path = join(home, '.credentials.yaml')
  await writeFile(path, broken, { mode: 0o600 })
  return { home, path }
}

it('preserves the exact malformed document on explicit recovery and retains existing backups', async () => {
  const { home, path } = await fixture()
  const sessions = join(home, 'test-session.jsonl')
  await writeFile(sessions, 'existing session data')
  const first = await inspectDesktopCredentialsRecovery(home, startupMessage(path))
  expect(first?.position).toEqual({ line: 3, column: 22 })
  expect(await readFile(path)).toEqual(broken)
  const firstBackup = await first!.backUp()
  expect(dirname(dirname(firstBackup))).toBe(home)
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readFile(firstBackup)).toEqual(broken)

  await writeFile(path, broken, { mode: 0o600 })
  const second = await inspectDesktopCredentialsRecovery(home, startupMessage(path))
  const secondBackup = await second!.backUp()
  expect(secondBackup).not.toBe(firstBackup)
  expect(await readFile(firstBackup)).toEqual(broken)
  expect(await readFile(secondBackup)).toEqual(broken)
  expect(await readFile(sessions, 'utf8')).toBe('existing session data')
})

it('only offers recovery for the malformed revision named by the startup failure', async () => {
  const { home, path } = await fixture()
  await expect(inspectDesktopCredentialsRecovery(home, 'unrelated renderer crash')).resolves.toBeUndefined()
  await expect(inspectDesktopCredentialsRecovery(home, startupMessage(join(home, 'other.yaml')))).resolves.toBeUndefined()
  await expect(inspectDesktopCredentialsRecovery(home, startupMessage(path, 'line 9, column 9'))).resolves.toBeUndefined()
  const recovery = await inspectDesktopCredentialsRecovery(home, startupMessage(path))
  const fixed = 'version: 1\nrefs:\n  TEST: replacement\n'
  await writeFile(path, fixed, { mode: 0o600 })
  await expect(inspectDesktopCredentialsRecovery(home, startupMessage(path))).resolves.toBeUndefined()
  await expect(recovery!.backUp()).rejects.toThrow('changed after Muse checked it')
  expect(await readFile(path, 'utf8')).toBe(fixed)
  expect((await readdir(home)).sort()).toEqual(['.credentials.yaml'])
})
