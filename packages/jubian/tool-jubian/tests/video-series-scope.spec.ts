import fs from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { isManuscriptEpisodeHeading } from '@deepseek-ai/dsh-jubian-api'
import { assertSeriesEpisode, frozenSeriesBounds } from '../src/video-series-scope.ts'

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'muse-series-scope-')), project = join(root, 'project')
  onTestFinished(async () => { vi.restoreAllMocks(); await rm(root, { recursive: true, force: true }) })
  await mkdir(join(project, 'episodes'), { recursive: true })
  await mkdir(join(project, 'source'))
  const set = (value: unknown) => writeFile(join(project, 'episodes', 'manifest.json'), JSON.stringify(value))
  const text = (source: string) => writeFile(join(project,'source','source_script.txt'), source)
  const freeze = (message: string, last?: number) => frozenSeriesBounds(root, 'user', message, 1, project, last)
  return { root, project, set, text, freeze }
}

it('can inspect an unbound or already-bound whole-series scope without creating or changing the binding', async () => {
  const f = await fixture()
  const inspect = () => frozenSeriesBounds(f.root, 'user', 'whole', 1, f.project, undefined, false)
  await f.text('第1集\n对白')
  expect(inspect()).toEqual({ last: 1, assigned: null })
  expect(await readdir(f.root)).toEqual(['project'])
  f.freeze('whole')
  await f.text('第1集\n对白\n第2集\n对白')
  expect(inspect()).toEqual({ last: 1, assigned: null })
})

it('freezes known nonconsecutive assignments while dialogue changes, individual txt files move or inventory is edited', async () => {
  const f = await fixture()
  const manifest = { version: 1, expected_episode_count: 50, episodes: { '01': {}, '50': {} }, work_scope: { episode_ids: ['01','50'] } }
  await f.set(manifest)
  await f.text('分场格式未知')
  const before = f.freeze('whole')
  assertSeriesEpisode(before, 1)
  assertSeriesEpisode(before, 50)
  expect(() => { assertSeriesEpisode(before, 49) }).toThrow('分工')
  await writeFile(join(f.project, 'episodes', '50.txt'), '修订后的对白')
  await f.set({ ...manifest, expected_episode_count: 80, work_scope: { episode_ids: ['01','49','50','80'] } })
  expect(f.freeze('whole')).toEqual(before)
  assertSeriesEpisode(f.freeze('whole'), 50)
  expect(() => { assertSeriesEpisode(before, 51) }).toThrow('范围')
  expect(() => { assertSeriesEpisode(before, null) }).toThrow('范围')
  expect(() => { assertSeriesEpisode(before, 0) }).toThrow('范围')
  await f.set({ version:1, episodes:{ '05':{} }, work_scope:{ episode_ids:['05'] } })
  expect(f.freeze('limited')).toEqual({ last:5, assigned:[5] })
})

it('uses the narrower verified bound, preserves a known limit for imperfect sources, and refuses invalid explicit assignments', async () => {
  expect(isManuscriptEpisodeHeading('## 第三集')).toBe(true)
  const f = await fixture(), base = { version:1, expected_episode_count:5, episodes:{ '01':{} } }
  await f.set(base)
  await f.text('第1集\r\n对白\r第2集\n对白')
  expect(f.freeze('source')).toEqual({ last:2, assigned:null })
  await f.text('第1集\n剧情\n第3集\n剧情')
  expect(f.freeze('gap')?.last).toBe(5)
  expect(f.freeze('explicit', 3)?.last).toBe(3)
  await f.set({ version:1, episodes:{} })
  await f.text('章节标题未标注')
  expect(f.freeze('missing')).toBeUndefined()
  expect(() => { assertSeriesEpisode(undefined, 2) }).toThrow('原剧本')
  for (const invalid of [{ ...base, version:2 }, { ...base, episodes:{ '1':{} } },
    ...[['00'],['1'],['001'],['06'],['02','01'],['01','01']].map(ids => ({ ...base, work_scope:{ episode_ids:ids } }))]) {
    await f.set(invalid)
    expect(() => f.freeze('bad')).toThrow()
  }
})

it('keeps bounded reads and original snapshots intact when file access or exclusive creation races', async () => {
  const f = await fixture()
  await f.text('0'.repeat(8 * 1024 * 1024 + 1))
  expect(() => f.freeze('large')).toThrow('原剧本')
  expect(f.freeze('explicit', 2)?.last).toBe(2)
  await f.set({ version:1, expected_episode_count:5, episodes:{} })
  expect(f.freeze('known')?.last).toBe(5)
  await f.text('第1集\n正文')
  vi.spyOn(fs, 'readSync').mockReturnValueOnce(0)
  expect(() => f.freeze('short')).toThrow()
  vi.restoreAllMocks()
  await rm(join(f.project,'source'),{ recursive:true })
  await symlink(f.root,join(f.project,'source'),process.platform === 'win32' ? 'junction' : 'dir')
  await writeFile(join(f.root,'source_script.txt'),'第1集\n正文')
  await rm(join(f.project,'episodes','manifest.json'))
  expect(() => f.freeze('outside')).toThrow()
  const write = fs.writeFileSync
  const spy = vi.spyOn(fs,'writeFileSync').mockImplementationOnce((file,data,options) => {
    write(file,data,options)
    throw Object.assign(new Error('race'),{ code:'EEXIST' })
  })
  expect(f.freeze('race',2)?.last).toBe(2)
  spy.mockImplementationOnce(() => { throw Object.assign(new Error('disk'), { code:'EPERM' }) })
  expect(() => f.freeze('permission', 2)).toThrow('disk')
  spy.mockImplementationOnce(() => { throw 'io' })
  expect(() => f.freeze('non-error', 2)).toThrow()
  spy.mockImplementationOnce(() => { throw new Error('disk') })
  expect(() => f.freeze('io',2)).toThrow('disk')
  const dir=join(f.root,'video-series-scopes')
  for(const name of await readdir(dir)) await writeFile(join(dir,name),'{')
  expect(() => f.freeze('race',2)).toThrow('原剧本')
})
