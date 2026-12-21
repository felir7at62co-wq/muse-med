/** Stop the built Host while its real profile is still mounting. */
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { builtHost, prepareDesktopHome } from './harness.ts'

afterEach(() => { vi.unstubAllEnvs() })

it('acknowledges shutdown during profile loading without publishing ready or a fatal error', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-early-stop-'))
  try {
    const { project, paths } = await prepareDesktopHome(root)
    const runtime = join(root, 'runtime', 'primary-runtime')
    const python = join(runtime, 'dependencies', 'python')
    const windows = process.platform === 'win32'
    mkdirSync(join(python, windows ? 'Lib' : 'lib/python3.12', 'site-packages'), { recursive: true })
    mkdirSync(join(python, 'bin'), { recursive: true })
    writeFileSync(join(python, windows ? 'python.exe' : 'bin/python3'), '')
    writeFileSync(join(runtime, 'runtime.json'), JSON.stringify({
      desktopVersion: '1.0.1', platform: process.platform, arch: process.arch, python: '3.12.14', pythonPackages: {},
    }))
    const name = 'desktop-startup-barrier'
    const plugin = join(paths.profile, 'node_modules', name)
    mkdirSync(plugin, { recursive: true })
    writeFileSync(join(plugin, 'package.json'), JSON.stringify({
      name, version: '1.0.0', type: 'module', exports: './index.js', dsh: { bundle: { patch: './bundle.yml' } },
    }))
    writeFileSync(join(plugin, 'bundle.yml'), `- insert:\n    - id: ${name}\n      name: ${name}\n`)
    writeFileSync(join(plugin, 'index.js'), `
export async function apply() {
  await new Promise(resolve => {
    process.once('message', resolve)
    process.send({ type: 'mounting' })
  })
}
`)
    const file = join(paths.profile, 'package.json')
    const manifest = JSON.parse(readFileSync(file, 'utf8')) as {
      dependencies: Record<string, string>
      dsh: { profile: { bundles: string[] } }
    }
    manifest.dependencies[name] = `file:${plugin}`
    manifest.dsh.profile.bundles.push(name)
    writeFileSync(file, JSON.stringify(manifest))
    const child = fork(builtHost, [project, paths.profile, '--allow-linked-profile'], {
      cwd: paths.profile, execArgv: ['--expose-internals'], silent: true,
    })
    child.stdout?.resume()
    const events: string[] = []
    child.stderr?.resume()
    child.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object' || !('type' in message) || typeof message.type !== 'string') return
      if (['mounting', 'ready', 'fatal', 'shutdown-complete'].includes(message.type)) events.push(message.type)
      if (message.type === 'mounting' || message.type === 'ready') {
        child.send({ type: 'shutdown' })
        child.send({ type: 'shutdown' })
      }
    })
    const timer = setTimeout(() => child.kill(), 60_000)
    try {
      await once(child, 'close')
      expect({ events, code: child.exitCode }).toEqual({ events: ['mounting', 'shutdown-complete'], code: 0 })
    } finally {
      clearTimeout(timer)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
