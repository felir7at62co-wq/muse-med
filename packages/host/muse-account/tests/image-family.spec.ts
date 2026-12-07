/** Which model of the image family a call without a named model uses. */
import { expect, it } from 'vitest'
import type { MuseGenerationModelFamily } from '../src/generation-types.ts'
import { defaultImageModel, imageFamilyModels, inImageFamily } from '../src/image-family.ts'

it('counts a model in the family by its exact ID, or by the family followed by a hyphen', () => {
  expect(['gpt-image', 'gpt-image-2-high', 'gpt-image2', 'gemini-3.1-flash-image'].map(id => inImageFamily(id, 'gpt-image')))
    .toEqual([true, true, false, false])
})

it('takes the family in channel order, keeps a failing model, and passes over those that do not take the ratio or count', () => {
  const image: MuseGenerationModelFamily = {
    logical: { id: 'muse-image', chain: ['gemini-3.1-flash-image', 'gpt-image-2.5', 'retired', 'gpt-image-2.6', 'gpt-image-2-high'] },
    models: [{ id: 'gpt-image-2.6', ratios: ['1:1', '9:16'], counts: [1, 2, 3, 4] }, { id: 'gpt-image-2.5', status: 'failing', ratios: ['1:1'], counts: [1] },
      { id: 'gpt-image-2-high' }, { id: 'gemini-3.1-flash-image' }, { id: 'gpt-image-1', unavailable: { reason: '供应商停用' } }],
  }
  expect(imageFamilyModels(image, 'gpt-image').map(model => model.id)).toEqual(['gpt-image-2.5', 'gpt-image-2.6', 'gpt-image-2-high'])
  // A model that failed in its latest call stays the default: the failure is reported, not passed to the next model.
  expect(defaultImageModel(image, 'gpt-image', {})?.id).toBe('gpt-image-2.5')
  expect(defaultImageModel(image, 'gpt-image', { ratio: '1:1' })?.id).toBe('gpt-image-2.5')
  expect(defaultImageModel(image, 'gpt-image', { ratio: '9:16', count: 4 })?.id).toBe('gpt-image-2.6')
  // A ratio or count that 2.6 does not take falls to a model that lists no ratios or counts.
  expect(defaultImageModel(image, 'gpt-image', { ratio: '21:9' })?.id).toBe('gpt-image-2-high')
  expect(defaultImageModel(image, 'gpt-image', { count: 5 })?.id).toBe('gpt-image-2-high')
  // Without a channel order the listed order counts, and an exact model ID is a family of one.
  const { logical: _logical, ...listed } = image
  expect(imageFamilyModels(listed, 'gpt-image').map(model => model.id)).toEqual(['gpt-image-2.6', 'gpt-image-2.5', 'gpt-image-2-high'])
  expect(defaultImageModel(listed, 'gpt-image-2.6', { ratio: '21:9' })).toBeUndefined()
  expect(defaultImageModel(listed, 'gpt-image-2-high', { ratio: '21:9', count: 4 })?.id).toBe('gpt-image-2-high')
})
