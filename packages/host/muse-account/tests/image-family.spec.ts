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

it('reads a model\'s specs for the ratio at the resolution, with 1:1 and 1K for an omitted one', () => {
  const spec = (ratio: string, resolution: string, status = 'available') => ({ ratio, resolution, status })
  const image: MuseGenerationModelFamily = { models: [
    { id: 'gpt-image-2.6', ratios: ['1:1', '16:9'], resolutions: ['1K', '2K'], counts: [1, 2],
      specs: [spec('1:1', '1K'), spec('16:9', '2K'), spec('9:16', '4K', 'unavailable')] },
    { id: 'gpt-image-2-high', ratios: ['1:1', '9:16'], resolutions: ['1K'] },
  ] }
  expect(defaultImageModel(image, 'gpt-image', { ratio: '16:9', resolution: '2K' })?.id).toBe('gpt-image-2.6')
  // 16:9 is listed at 2K only, so 16:9 at the gateway's default 1K is not taken; 9:16 at 4K is listed but cannot be made now.
  expect(defaultImageModel(image, 'gpt-image', { ratio: '16:9' })).toBeUndefined()
  expect(defaultImageModel(image, 'gpt-image', { ratio: '9:16', resolution: '4K' })).toBeUndefined()
  expect(defaultImageModel(image, 'gpt-image', { resolution: '1K' })?.id).toBe('gpt-image-2.6')
  // Without specs a model is read from its ratios and resolutions.
  expect(defaultImageModel(image, 'gpt-image', { ratio: '9:16' })?.id).toBe('gpt-image-2-high')
  expect(defaultImageModel(image, 'gpt-image', { ratio: '9:16', resolution: '2K' })).toBeUndefined()
})
