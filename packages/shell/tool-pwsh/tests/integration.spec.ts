/**
 * Integration tests: the REAL `@deepseek-ai/dsh-pwsh-local` executor plus the
 * `pwsh` tool, exercised through `executeToolFixture()` with a real PowerShell
 * process. These verify the world — actual commands run, stdout/stderr come
 * back, exit codes render, timeouts abort, background jobs settle through the
 * generic job runtime, and per-session cwd resolution works. The suite
 * self-skips when no usable `pwsh` resolves (a CI accommodation for hosts without
 * PowerShell); the fake-executor suite (tools.spec.ts) carries the coverage
 * gate.
 */
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'

import * as NativeToolExecutor from '@deepseek-ai/dsh-tool-executor-native'
import { provideWorkingDirectoryFixture } from '@deepseek-ai/dsh-agent-loop-testkit'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime, { TOOL_ABORTED } from '@deepseek-ai/dsh-tools'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { PwshLocalExecutor, resolvePwshPath } from '@deepseek-ai/dsh-pwsh-local'
import * as ToolPwsh from '@deepseek-ai/dsh-tool-pwsh'
import * as BashEnvPlugin from '@deepseek-ai/dsh-shell-env'

const testToolSignal = new AbortController().signal

// The probe follows the executor's own resolution (Program Files installs on
// Windows are found even when bare `pwsh` is not on PATH).
const hasPwsh = spawnSync(resolvePwshPath(), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$true'], { encoding: 'utf8' }).status === 0

/** Normalize PowerShell's platform line endings (CRLF on Windows, LF elsewhere). */
const lf = (text: string): string => text.replace(/\r\n/g, '\n')

let dir: string
let ctx: Context

let callCounter = 0
function call(name: string, args: unknown, agentObj?: object, signal?: AbortSignal) {
  return executeToolFixture(ctx, {
    signal: signal ?? testToolSignal,
    callId: ToolCallId(`it-${++callCounter}`),
    name,
    arguments: args,
    ...agentObj ? { agent: agentObj as never } : {},
  })
}

function text(result: { content: { type: string; text?: string }[] }): string {
  return result.content.filter(b => b.type === 'text').map(b => b.text).join('')
}

describe.skipIf(!hasPwsh)('pwsh tool over the real pwsh executor', () => {
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'dsh-tool-pwsh-'))
    await writeFile(join(dir, 'greeting.txt'), 'hello pwsh\n')

    ctx = new Context()

    provideWorkingDirectoryFixture(ctx)
    await ctx.plugin(SystemPrompt)
    await ctx.plugin(ToolRuntime)
    await ctx.plugin(NativeToolExecutor)
    await ctx.plugin(LocalJobRegistry)
    await ctx.plugin(ToolJobs)
    await ctx.plugin(LocalSubprocessRuntime)
    await ctx.plugin(BashEnvPlugin)
    await ctx.plugin(PwshLocalExecutor, { timeoutMs: 20_000, graceMs: 200 })
    // This suite pins the executor's own deadline behaviour; the job-backed
    // foreground path is pinned by background.spec.
    await ctx.plugin(ToolPwsh, { promoteOnTimeout: false })
  })

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  const agent = () => ({ session: { header: { id: 'session-int', cwd: dir } } })

  it.skipIf(process.platform !== 'win32')('protects an existing draft without restricting ordinary full-access work', async () => {
    const workspace = join(dir, 'workspace')
    const library = join(dir, "JianyingPro Drafts [director's cut]")
    const episode = join(library, 'EP01')
    const original = join(episode, 'draft_content.json')
    const sibling = join(dir, 'JianyingPro Drafts 2')
    await Promise.all([mkdir(workspace), mkdir(episode, { recursive: true }), mkdir(sibling)])
    await writeFile(original, 'manually edited timeline')
    await symlink(library, join(workspace, 'linked-library'), 'junction')
    await ctx.plugin(SessionProjectionRegistry)
    await ctx.plugin(SandboxPolicyService, { mode: 'danger-full-access' })
    ctx.sandboxPolicy.registerProtectedWriteRoot(library)
    expect(ctx.sandboxPolicy.resolve().mode).toBe('danger-full-access')
    const run = (command: string) => call('pwsh', { command, description: 'test draft preservation', workdir: workspace })
    const quotedLibrary = "'" + library.replaceAll("'", "''") + "'"
    for (const command of [
      '$p=Join-Path ' + quotedLibrary + " 'EP01'; Remove-Item -LiteralPath $p -Recurse -Force",
      'Get-Item -LiteralPath ' + quotedLibrary + ' | ri -Recurse -Force',
      "foreach ($n in @('EP01')) { $p=Join-Path '.\\linked-library' $n; if(Test-Path $p) { Remove-Item $p -Recurse -Force } }",
      'Remove-Item -Path .\\linked-library\\EP* -Recurse -Force',
      'Remove-Item -LiteralPath .. -Recurse -Force',
    ]) {
      const result = await run(command)
      expect(text(result)).toContain('Muse stopped Remove-Item')
      expect(await readFile(original, 'utf8')).toBe('manually edited timeline')
    }
    // The apparently similar sibling is outside both the workspace and the draft library.
    const allowed = await run([
      "$sibling=Join-Path (Get-Item .).Parent.FullName 'JianyingPro Drafts 2'",
      "$file=Join-Path $sibling 'temporary.txt'",
      "'ordinary write' | Set-Content -LiteralPath $file -ErrorAction Stop",
      'Get-Content -LiteralPath $file -ErrorAction Stop',
      'Remove-Item -LiteralPath $file -Force -ErrorAction Stop',
      'Get-Content -LiteralPath (Join-Path ' + quotedLibrary + " 'EP01\\draft_content.json')",
    ].join('\n'))
    expect(lf(text(allowed))).toBe('ordinary write\nmanually edited timeline\n')
    expect(await readdir(sibling)).toEqual([])
    expect(await readFile(original, 'utf8')).toBe('manually edited timeline')
  }, 60_000)

  it.skipIf(process.platform !== 'win32')('stops the two observed production copies only for the designated shell caller', async () => {
    const formal = join(dir, '视频', '交付视频'), working = join(dir, 'exports')
    const old = join(formal, '10.mp4'), owner = agent(), manual = agent()
    await Promise.all([mkdir(formal, { recursive: true }), mkdir(working)])
    await writeFile(old, 'existing episode')
    await writeFile(join(working, '10.mp4'), 'unreviewed candidate')
    await symlink(formal, join(dir, 'linked-delivery'), 'junction')
    const selected = owner as unknown
    ctx.on('pwsh/copy-protection-roots', async ({ agent }) => agent === selected ? [formal] : undefined)
    const run = (command: string, subject = owner) => call('pwsh', { command, description: 'copy delivery fixture' }, subject)
    for (const command of [
      "$src='exports\\10.mp4'; Copy-Item $src '视频\\交付视频\\10.mp4' -Force",
      "$src='exports\\10.mp4'; $dst=Join-Path (Get-Location).Path '视频\\交付视频\\10.mp4'; Copy-Item -LiteralPath $src -Destination $dst -Force",
      "cpi 'exports\\10.mp4' '.\\linked-delivery\\new.mp4' -Force",
    ]) {
      const result = await run(command)
      expect(text(result)).toContain('Muse stopped Copy-Item')
      expect(await readFile(old, 'utf8')).toBe('existing episode')
      expect(await readdir(formal)).toEqual(['10.mp4'])
    }
    const recursive = await run("Copy-Item 'exports' '待复核' -Recurse -Force -ErrorAction Stop")
    expect(recursive.value).toMatchObject({ kind: 'foreground', exitCode: 0 })
    expect(await readFile(join(dir, '待复核', '10.mp4'), 'utf8')).toBe('unreviewed candidate')
    const dryRun = await run("Copy-Item 'exports\\10.mp4' '视频\\交付视频\\dry.mp4' -WhatIf")
    expect(text(dryRun)).not.toContain('Muse stopped Copy-Item')
    expect(await readdir(formal)).toEqual(['10.mp4'])
    const direct = await run("Copy-Item 'exports\\10.mp4' '视频\\交付视频\\manual.mp4' -ErrorAction Stop", manual)
    expect(direct.value).toMatchObject({ kind: 'foreground', exitCode: 0 })
    expect(await readFile(join(formal, 'manual.mp4'), 'utf8')).toBe('unreviewed candidate')
  }, 60_000)

  it('runs a command and returns stdout with no marker on a clean exit', async () => {
    const result = await call('pwsh', { command: 'Write-Output hi', description: 'say hi' }, agent())
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected pwsh success')
    expect(result.value).toMatchObject({ kind: 'foreground', exitCode: 0 })
    expect(lf(text(result))).toBe('hi\n')
  })

  it('returns stderr in a marked section and a nonzero exit as a marker, not an error', async () => {
    const result = await call('pwsh', {
      command: '[Console]::Error.WriteLine("boom"); exit 3',
      description: 'fail loudly',
    }, agent())
    expect(result.isError).toBe(false)
    expect(lf(text(result))).toBe('[stderr]\nboom\n[exit code: 3]')
  })

  it('resolves relative paths in the session workspace', async () => {
    const result = await call('pwsh', {
      command: 'Get-Content greeting.txt',
      description: 'read greeting',
    }, agent())
    expect(result.isError).toBe(false)
    expect(lf(text(result))).toBe('hello pwsh\n')
  })

  it('a per-call timeout kills the run and reports the timed-out marker, not an error', async () => {
    const result = await call('pwsh', {
      command: 'Start-Sleep -Seconds 60',
      description: 'sleep forever',
      timeoutMs: 100,
    }, agent())
    expect(result.isError).toBe(false)
    if (result.isError) throw new Error('expected a timed-out foreground result')
    expect(result.value).toMatchObject({ kind: 'foreground', timedOut: true, aborted: false })
    // Windows reports the forced termination as exit 1 without a signal;
    // POSIX reports SIGTERM — the timeout marker is the stable fact.
    expect(lf(text(result))).toContain('[timed out after 100ms]')
  })

  it('an upstream cancellation aborts the run', async () => {
    const controller = new AbortController()
    const pending = call('pwsh', {
      command: 'Start-Sleep -Seconds 60',
      description: 'sleep forever',
    }, agent(), controller.signal)
    setTimeout(() => { controller.abort() }, 50)
    const result = await pending
    expect(result.isError).toBe(true)
    expect(result.error).toMatchObject({ info: { name: 'AbortError', code: TOOL_ABORTED } })
  })

  it('a background run settles through the REAL job_output tool', async () => {
    const started = await call('pwsh', {
      command: 'Start-Sleep -Milliseconds 300; Write-Output bg-done',
      description: 'background greeting',
      run_in_background: true,
    })
    expect(started.isError).toBe(false)
    if (started.isError) throw new Error('expected background pwsh success')
    expect(started.value).toMatchObject({ kind: 'background' })
    const jobId = (started.value as { jobId: string }).jobId

    // The output delta and the terminal status can land in separate reads
    // (Windows flushes the child pipe at exit), so collect incrementally —
    // the same two-step shape as the bash background suite.
    const deadline = Date.now() + 10_000
    let output = ''
    while (Date.now() < deadline) {
      const read = await call('job_output', { job_id: jobId })
      output += text(read)
      if (output.includes('bg-done') && output.includes('[status: completed, exit code: 0]')) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    expect(output).toContain('bg-done')
    expect(output).toContain('[status: completed, exit code: 0]')
  })
})
