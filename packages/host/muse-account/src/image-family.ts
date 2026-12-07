/** The image model family a call without a named model draws its model from, and which of its models that call uses. */
import type { MuseGenerationModel, MuseGenerationModelFamily } from './generation-types.ts'

/**
 * Whether a model belongs to an image model family: its ID is the family, or the family followed by `-` and more.
 * @param id - A model ID.
 * @param family - A model family such as `gpt-image`.
 * @returns True for `gpt-image-2.6-sunburst` in `gpt-image`; false for `gpt-image2` or `gemini-3.1-flash-image`.
 */
export function inImageFamily(id: string, family: string): boolean {
  return id === family || id.startsWith(`${family}-`)
}

/**
 * The family's models that are available now, in the gateway's image channel order, or in the listed order when the gateway
 * gives no channel order.
 * @param image - The gateway's image models.
 * @param family - The model family.
 * @returns The models in that order.
 */
export function imageFamilyModels(image: MuseGenerationModelFamily, family: string): MuseGenerationModel[] {
  const order = image.logical?.chain ?? image.models.map(model => model.id)
  return order.flatMap(id => image.models.filter(model => model.id === id))
    .filter(model => inImageFamily(model.id, family) && model.unavailable === undefined)
}

/**
 * The model an image item without a named model uses: the first of {@link imageFamilyModels} that takes the item's ratio and
 * count, whether or not its latest call failed, so a failure is reported instead of passing to the next model. The item's
 * quote, the money card and its submission all name this model.
 * @param image - The gateway's image models.
 * @param family - The model family.
 * @param item - The item's ratio and count; a missing count is one image.
 * @returns The model, or undefined when no model of the family can take the item now.
 */
export function defaultImageModel(image: MuseGenerationModelFamily, family: string,
  item: { readonly ratio?: string | undefined; readonly count?: number | undefined }): MuseGenerationModel | undefined {
  return imageFamilyModels(image, family).find(model => (item.ratio === undefined || model.ratios?.includes(item.ratio) !== false)
    && model.counts?.includes(item.count ?? 1) !== false)
}
