import { copyFile, mkdir, mkdtemp, readdir, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { JubianClient, JubianLedger } from '@deepseek-ai/dsh-jubian'
import { expect, it, onTestFinished, vi } from 'vitest'
import { prepareVideoMethod } from '../src/native.ts'

const image = 'https://preview.invalid/door.png'
const model = { platformId: 'YU_DIAN', modelId: 'happywan', standardId: 11, genType: 3,
  modelGenerationTypeId: 7, videoStandardId: 91, ratio: '9:16', resolution: '480p', duration: 8, genNum: 1,
  materialList: [], backupModelList: [], prompt: '@[Door](door) opens.' }
const card = { id: 51, scriptId: 19, isGenerate: 0, storyboardName: 'EP01-P1', modelConfig: JSON.stringify(model),
  storyboardMaterialList: [{ assetId: 'asset-door', materialAssetId: 31, fileName: 'Door', materialKey: 'door',
    materialType: 'image', materialUrl: image, sortOrder: 1 }] }
const asset = { id: 31, scriptId: 19, assetUrl: image, name: 'Door' }

it.each(['project alias', 'linked tasks', 'changed project', 'changed tasks', 'replaced tasks',
  'linked preview', 'replaced preview'] as const)(
  'publishes only the original physical preview: %s', async (scenario) => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'native-preview-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const project = join(root, 'original')
    const selected = join(root, 'selected')
    const tasks = join(project, 'video_tasks')
    const other = join(root, 'other')
    const foreign = join(other, 'video_tasks')
    for (const directory of [project, other]) {
      await mkdir(directory)
      await writeFile(join(directory, 'project_config.json'), '{"jubian_script_id":19}')
    }
    await mkdir(foreign)
    await symlink(project, selected, 'junction')
    if (scenario === 'linked tasks') await symlink(foreign, tasks, 'junction')
    const ledger = new JubianLedger({ root: join(root, 'ledger') })
    const record = vi.fn()
    const methods: string[] = []
    let historyRead = false
    const client = new JubianClient({ baseUrl: 'https://preview.invalid', credential: async () => 'fixture', fetch: async (input, init) => {
      methods.push(init?.method ?? 'GET')
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname
      let data: unknown
      if (path === '/aigc/storyboard/51') data = card
      else if (path === '/aigc/asset/31') data = asset
      else if (path === '/aigc/material/list') data = { total: 1, rows: [{ ...asset, id: 7, assetId: asset.id,
        hsAssetId: 'asset-door', assetName: asset.name, hsAssetStatus: 'Active', isUsed: 1 }] }
      else if (path === '/model/charge/getSelectList') data = [{ id: 11, standardId: 11, modelId: model.modelId,
        platformId: model.platformId, genTypes: [{ id: 7, type: 3 }],
        videoStandards: [{ id: 91, modelId: model.modelId, ratio: model.ratio, resolution: model.resolution }] }]
      else if (path === '/aigc/storyboard/byStoryboard/51') {
        if (scenario === 'changed project') {
          await unlink(selected)
          await symlink(other, selected, 'junction')
        } else if (scenario === 'changed tasks' || scenario === 'replaced tasks') {
          await rename(tasks, join(project, 'previous'))
          if (scenario === 'changed tasks') await symlink(foreign, tasks, 'junction')
          else await mkdir(tasks)
        } else if (scenario === 'linked preview' || scenario === 'replaced preview') {
          const [name] = await readdir(tasks)
          if (!name) throw new Error('Missing frozen preview')
          const preview = join(tasks, name)
          const moved = join(project, name)
          await rename(preview, moved)
          if (scenario === 'linked preview') await symlink(moved, preview, 'file')
          else await copyFile(moved, preview)
        }
        historyRead = true
        data = { total: 0, rows: [] }
      } else throw new Error('Unexpected request: ' + path)
      return Response.json({ code: 200, data })
    } })
    const prepared = prepareVideoMethod(client, ledger, { project_dir: selected, storyboard_id: card.id },
      undefined, undefined, undefined, record)
    if (scenario === 'project alias') {
      const result = await prepared
      const preview = join(tasks, 'storyboard-51-' + String(result.idempotencyKey).slice(0, 12) + '.storyboard-native.prepared.json')
      expect(result).toMatchObject({ preview_path: preview,
        submission_ref: { preview_path: preview, idempotency_key: result.idempotencyKey } })
      expect(record).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        projectDir: project, previewPath: preview, key: result.idempotencyKey,
      }))
    } else {
      await expect(prepared).rejects.toMatchObject({ code: 'CONTRACT_CHANGED' })
      expect(record).not.toHaveBeenCalled()
    }
    expect(historyRead).toBe(scenario !== 'linked tasks')
    expect(await readdir(foreign)).toEqual([])
    expect(await ledger.records()).toEqual([])
    expect(new Set(methods)).toEqual(new Set(['GET']))
  },
)
