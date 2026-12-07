/** The macOS media test environment exports a complete media runtime or nothing. */
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = resolve(import.meta.dirname, '../mac-media-test-env.sh')
const names = ['FFMPEG_PATH', 'DSH_FFMPEG_PATH', 'FFPROBE_PATH', 'DSH_FFPROBE_PATH', 'DSH_FONTS_DIR'] as const
const exported: ReadonlySet<string> = new Set(names)
const shells = ['bash', 'zsh']
const shellPath = '/usr/bin:/bin'
const roots: string[] = []

afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

/** A fake runtime/media directory whose ffmpeg lists the given filters. */
function runtime(filters: readonly string[], fonts = ['NotoSansCJKsc-Regular.otf', 'ZhuqueFangsong-Regular.ttf']): string {
  const root = mkdtempSync(join(tmpdir(), 'mac-media-test-env-'))
  roots.push(root)
  const media = join(root, 'runtime', 'media')
  mkdirSync(join(media, 'ffmpeg', 'bin'), { recursive: true })
  mkdirSync(join(media, 'fonts'))
  const listing = filters.map(filter => ` T.. ${filter}             V->V       test filter`).join('\n')
  writeFileSync(join(media, 'ffmpeg', 'bin', 'ffmpeg'), `#!/bin/sh\ncat <<'EOF'\nFilters:\n${listing}\nEOF\n`)
  writeFileSync(join(media, 'ffmpeg', 'bin', 'ffprobe'), '#!/bin/sh\nexit 0\n')
  for (const name of ['ffmpeg', 'ffprobe']) chmodSync(join(media, 'ffmpeg', 'bin', name), 0o755)
  for (const font of fonts) writeFileSync(join(media, 'fonts', font), '')
  return media
}

/** Sources the script in `shell` and reports its status, its stderr and the five variables afterwards. */
function source(shell: string, media: string) {
  const inherited = Object.entries(process.env).filter(([name]) => !exported.has(name))
  const env = { ...Object.fromEntries(inherited), MUSE_MEDIA_RUNTIME: media, PATH: shellPath }
  const report = names.map(name => `printf '%s=%s\\n' ${name} "\${${name}-unset}"`).join('; ')
  const result = spawnSync(shell, ['-c', `. "$1"; echo "status=$?"; ${report}; echo "PATH=$PATH"`, 'test-shell', script], { env, encoding: 'utf8' })
  const pairs = result.stdout.split('\n').filter(line => line.includes('=')).map((line): [string, string | undefined] => {
    const [name = '', value] = line.split(/=(.*)/su, 2)
    return [name, value]
  })
  const values: Record<string, string | undefined> = Object.fromEntries(pairs)
  return { status: values.status, stderr: result.stderr, values }
}

describe.each(shells)('sourced from %s', (shell) => {
  const available = spawnSync(shell, ['-c', 'true'], { env: { ...process.env, PATH: shellPath } }).status === 0
  const shellTest = it.skipIf(!available)

  shellTest('exports the runtime binaries and fonts and leaves PATH unchanged', () => {
    const media = runtime(['ass', 'subtitles'])
    const { status, values } = source(shell, media)
    expect(status).toBe('0')
    expect(values).toMatchObject({
      FFMPEG_PATH: `${media}/ffmpeg/bin/ffmpeg`, DSH_FFMPEG_PATH: `${media}/ffmpeg/bin/ffmpeg`,
      FFPROBE_PATH: `${media}/ffmpeg/bin/ffprobe`, DSH_FFPROBE_PATH: `${media}/ffmpeg/bin/ffprobe`,
      DSH_FONTS_DIR: `${media}/fonts`, PATH: shellPath,
    })
  })

  shellTest.each([
    ['a missing runtime directory', () => join(runtime(['ass', 'subtitles']), 'absent'), 'no media runtime'],
    ['an ffmpeg without libass', () => runtime(['scale']), 'has no ass filter'],
    ['a missing bundled font', () => runtime(['ass', 'subtitles'], ['NotoSansCJKsc-Regular.otf']), 'ZhuqueFangsong-Regular.ttf is missing'],
  ])('exports nothing for %s', (_, make, message) => {
    const { status, stderr, values } = source(shell, make())
    expect(status).toBe('1')
    expect(stderr).toContain(message)
    for (const name of names) expect(values[name]).toBe('unset')
  })

  shellTest('refuses to run instead of being sourced', () => {
    const result = spawnSync(shell, [script], { env: { ...process.env, MUSE_MEDIA_RUNTIME: runtime(['ass', 'subtitles']), PATH: shellPath }, encoding: 'utf8' })
    expect(result.status).toBe(2)
    expect(result.stderr).toContain('source this file')
  })
})
