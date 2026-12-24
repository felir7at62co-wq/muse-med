import { expect, it } from 'vitest'
import { validatedVideoMaterials, withSavedAudioMetadata } from '../src/native.ts'
import { buildSubjectSelection, verifySubjectSelection } from '../src/selection.ts'

const voice = { materialType: 'audio', materialKey: 'narrator', fileName: 'Narrator',
  materialUrl: 'https://jubian-aigc.tos-cn-beijing.volces.com/prod/narrator.wav', sortOrder: 1 }
const saved = { ...voice, audioDuration: 2, materialName: 'Narrator' }
const model = { platformId: 'JI_MENG', modelId: 'happywan', resolution: '480p', prompt: '@[Narrator](narrator)' }
const storyboard = { id: 27, scriptId: 17, storyboardMaterialList: [voice] }

it.each([{ ...model }, { ...model, materialList: null }])('preserves bindable audio without claiming absent model readback: %j', (config) => {
  const live = { ...storyboard, modelConfig: config }
  expect(withSavedAudioMetadata(config, [voice])).toEqual([voice])
  expect(validatedVideoMaterials(live, []).materials).toEqual([voice])
  const plan = buildSubjectSelection({ storyboard: live, selections: [], subjectRows: [], parentAssets: [] })
  expect(plan.payload).toMatchObject({ isGenerate: 0, storyboardMaterialList: [voice], modelConfig: { materialList: [voice] } })
  expect(verifySubjectSelection(plan.payload, plan.after).matches).toBe(true)
  expect(verifySubjectSelection(live, plan.after)).toMatchObject({ matches: false,
    source_matches: { storyboardMaterialList: true, 'modelConfig.materialList': false } })
})

it('uses saved audio metadata only for the same spoken reference', () => {
  const config = { ...model, materialList: JSON.stringify([saved]) }
  expect(withSavedAudioMetadata(config, [voice])).toEqual([saved])
  expect(validatedVideoMaterials({ ...storyboard, modelConfig: config }, []).materials).toEqual([saved])
  const conflicting = { ...voice, sortOrder: 2 }
  expect(() => withSavedAudioMetadata(config, [conflicting])).toThrow('AUDIO_REFERENCE_CONFLICT')
  expect(() => validatedVideoMaterials({ ...storyboard, storyboardMaterialList: [conflicting], modelConfig: config }, []))
    .toThrow('AUDIO_REFERENCE_CONFLICT')
})
