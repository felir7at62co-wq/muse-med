import { createHash } from 'node:crypto'
import { link, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { captureWarningScope, recordEpisodeWarnings } from '../src/episode-warnings.ts'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, link: vi.fn(fs.link) }
})

const dirs: string[] = []
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})
async function fixture() {
  const workspace = await realpath(await mkdtemp(join(tmpdir(), 'episode-warning-')))
  dirs.push(workspace)
  const project = join(workspace, 'project'), pkg = join(project, 'episode_packages', '26', 'package.json')
  const config = join(project, 'project_config.json'), journal = join(project, 'video_tasks', 'episode-warnings', 'EP26')
  await mkdir(join(project, 'episode_packages', '26'), { recursive: true })
  await writeFile(config, '\uFEFF{"script_id":7359,"jubian_script_id":"7359"}')
  await writeFile(pkg, '\uFEFF{"episode":26,"script_id":7359}')
  const scope = await captureWarningScope({ episode: 26, episode_number: '026', script_id: 7359 }, project, workspace)
  if (!scope) throw Error('Fixture failed to establish its project and package scope')
  return { project, workspace, scope, pkg, config, journal }
}
const digest = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

it('captures only a single identified episode beneath the current project workspace', async () => {
  const f = await fixture()
  for (const args of [null, [], {}, { episode: {} }, { episode: 0 }, { episode: -3 }, { episode: '1.2' }, { episode: '9'.repeat(17) },
    { episode: 1234567 }, { episode: 26, episode_number: 25 }, { episode: 26, script_id: 6943 }]) {
    expect(await captureWarningScope(args, f.project, f.workspace)).toBeUndefined()
  }
  expect(await captureWarningScope({ episode: 26 }, undefined, f.workspace)).toBeUndefined()
  expect(await captureWarningScope({ episode: 26 }, f.project, undefined)).toBeUndefined()
  expect(await captureWarningScope({ episode: 26 }, f.workspace, f.project)).toBeUndefined()
  expect(f.scope).toMatchObject({ episode: '26', script: '7359', packageSha: digest(await readFile(f.pkg)) })
  for (const raw of ['{}', '[]', '{"script_id":7359,"jubian_script_id":6943}']) {
    await writeFile(f.config, raw)
    expect(await captureWarningScope({ episode: 26 }, f.project, f.workspace)).toBeUndefined()
  }
  await truncate(f.config, 8 * 1024 * 1024 + 1)
  expect(await captureWarningScope({ episode: 26 }, f.project, f.workspace)).toBeUndefined()
  await rm(f.config)
  await mkdir(f.config)
  expect(await captureWarningScope({ episode: 26 }, f.project, f.workspace)).toBeUndefined()
})

it('retains output-only provenance before packaging and discards mismatched manifests', async () => {
  const f = await fixture()
  const output = join(f.project, 'episode.mp4')
  await writeFile(output, 'candidate')
  for (const contents of ['{"episode":25}', '{"episode":26,"script_id":6943}']) {
    await writeFile(f.pkg, contents)
    expect(await captureWarningScope({ episode: 26 }, f.project, f.workspace)).not.toHaveProperty('packageSha')
  }
  await rm(f.pkg)
  const scope = await captureWarningScope({ episode_number: '26' }, f.project, f.workspace)
  if (!scope) throw Error('Identified episode missing')
  await recordEpisodeWarnings(scope, { warnings: ['unversioned'] })
  await recordEpisodeWarnings(scope, { warnings: ['unversioned'], output: '' })
  await expect(readdir(f.journal)).rejects.toMatchObject({ code: 'ENOENT' })
  await recordEpisodeWarnings(scope, { output }, 'Candidate needs listening')
  const [file] = await readdir(f.journal)
  if (!file) throw Error('Missing output-only record')
  expect(JSON.parse(await readFile(join(f.journal, file), 'utf8'))).toEqual({
    script_id: '7359', episode: '26', warnings: ['Candidate needs listening'], output_sha256: digest('candidate') })
  await writeFile(f.pkg, '{"episode":26}')
  expect(await captureWarningScope({ episode: 26 }, f.project, f.workspace)).toHaveProperty('packageSha')
})

it('publishes one immutable record per notice across duplicate and concurrent native returns', async () => {
  const f = await fixture()
  const output = join(f.project, 'episode.mp4'), sha = digest('episode bytes')
  await writeFile(output, 'episode bytes')
  const result = { episode: 26, script_id: 7359, warnings: [' A ', null, '', 'A'], delivery_package: { video: output, sha256: sha } }
  await Promise.all([recordEpisodeWarnings(f.scope, result, 'A'), recordEpisodeWarnings(f.scope, result, 'B')])
  const files = await readdir(f.journal)
  expect(files).toHaveLength(2)
  const notes: string[] = []
  for (const file of files) {
    const bytes = await readFile(join(f.journal, file))
    expect(file).toBe(digest(bytes) + '.json')
    const note = JSON.parse(bytes.toString()) as { readonly warnings: readonly string[] }
    expect(note).toMatchObject({ package_sha256: f.scope.packageSha, output_sha256: sha })
    notes.push(...note.warnings)
  }
  expect(notes.sort()).toEqual(['A', 'B'])
  vi.mocked(link).mockRejectedValueOnce(Object.assign(Error('Read only'), { code: 'EROFS' }))
  await expect(recordEpisodeWarnings(f.scope, {}, 'C')).rejects.toMatchObject({ code: 'EROFS' })
  expect(await readdir(f.journal)).toEqual(files)
})

it('omits notes with inconsistent returned identities, paths, bytes, or a changed project', async () => {
  const f = await fixture(), output = join(f.project, 'candidate.mp4'), outside = join(f.workspace, 'foreign.mp4')
  await writeFile(output, 'new')
  await writeFile(outside, 'foreign')
  await recordEpisodeWarnings(f.scope, null)
  for (const result of [{ script_id: 6943 }, { episode: 27 }, { output: 'relative.mp4' }, { output: outside }, { output: f.project },
    { delivery_package: { video: output, sha256: digest('old') } }]) await recordEpisodeWarnings(f.scope, result, 'Not for this episode')
  await writeFile(f.pkg, '{"episode":26,"changed":true}')
  await recordEpisodeWarnings(f.scope, {}, 'Old version')
  await writeFile(f.config, '{"script_id":6943}')
  await recordEpisodeWarnings(f.scope, {}, 'Old project')
  await expect(readdir(f.journal)).rejects.toMatchObject({ code: 'ENOENT' })
})

it('rejects evidence and journal directories redirected by a directory link', async () => {
  const f = await fixture()
  const external = join(f.workspace, 'external')
  await mkdir(join(external, '26'), { recursive: true })
  await writeFile(join(external, '26', 'package.json'), '{"episode":26}')
  await rm(join(f.project, 'episode_packages'), { recursive: true })
  await symlink(external, join(f.project, 'episode_packages'), 'junction')
  expect(await captureWarningScope({ episode: 26 }, f.project, f.workspace)).not.toHaveProperty('packageSha')
  for (const target of [external, join(f.project, 'local')]) {
    await mkdir(target, { recursive: true })
    await symlink(target, join(f.project, 'video_tasks'), 'junction')
    const output = join(f.project, 'candidate.mp4')
    await writeFile(output, 'candidate')
    const scope = await captureWarningScope({ episode: 26 }, f.project, f.workspace)
    if (!scope) throw Error('Project identity missing')
    await recordEpisodeWarnings(scope, { output }, 'Not redirected')
    await expect(readdir(join(target, 'episode-warnings'))).rejects.toMatchObject({ code: 'ENOENT' })
    await rm(join(f.project, 'video_tasks'))
  }
})
