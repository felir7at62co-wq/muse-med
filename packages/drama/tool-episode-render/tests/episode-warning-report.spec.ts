import { mkdir, symlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { currentEpisodeWarnings } from '../src/stage-candidate-review.ts'
import { cleanup, tempProject, writePlaceholder } from './harness.ts'

it('reads only current, local project and output reminders with valid text', async () => {
  const project = await tempProject()
  onTestFinished(() => cleanup(project))
  const file = join(project, 'video_tasks', 'episode-warnings', 'EP04.json')
  const config = join(project, 'project_config.json')
  const read = () => currentEpisodeWarnings(project, '04', 'current-output')
  const note = { episode: '04', script_id: '73', warnings: [' 本集需复核 ', '', null], output_sha256: 'current-output' }
  await writePlaceholder(file, JSON.stringify(note))
  expect(await currentEpisodeWarnings(project, '../04')).toEqual([])
  for (const owner of [null, ['73'], { script_id: [] }, { script_id: 'invalid' }, { script_id: 73, jubian_script_id: 9 }]) {
    await writeFile(config, JSON.stringify(owner))
    expect(await read()).toEqual([])
  }
  await writeFile(config, '{"script_id":73}')
  expect(await read()).toEqual(['本集需复核'])
  expect(await currentEpisodeWarnings(project, '04', 'other-output')).toEqual([])
  for (const value of ['{bad json', 'null', JSON.stringify({ ...note, episode: 5 }), JSON.stringify({ ...note, warnings: 'invalid' }),
    JSON.stringify({ ...note, script_id: 8 }), ' '.repeat(1024 * 1024 + 1)]) {
    await writeFile(file, value)
    expect(await read()).toEqual([])
  }
})

it('excludes untrusted receipt files and receipts reached by a directory link outside the project', async () => {
  const project = await tempProject(), other = await tempProject()
  onTestFinished(async () => { await cleanup(project); await cleanup(other) })
  await writePlaceholder(join(project, 'project_config.json'), '{"script_id":73}')
  const outside = join(other, 'episode-warnings', 'EP04.json')
  await writePlaceholder(outside, '{"script_id":73,"episode":4,"warnings":["wrong owner"]}')
  await symlink(other, join(project, 'video_tasks'), 'junction')
  expect(await currentEpisodeWarnings(project, '04')).toEqual([])
  const realProject = await tempProject()
  onTestFinished(() => cleanup(realProject))
  await writePlaceholder(join(realProject, 'project_config.json'), '{"script_id":73}')
  const receipt = join(realProject, 'video_tasks', 'episode-warnings', 'EP04', 'a'.repeat(64) + '.json')
  await writePlaceholder(receipt, '{"script_id":73,"episode":4,"warnings":["hash mismatch"]}')
  await mkdir(join(dirname(receipt), 'b'.repeat(64) + '.json'))
  expect(await currentEpisodeWarnings(realProject, '04')).toEqual([])
})
