/** Model picker grouping: managed models are listed by id once, on one route, with no route name. */
import { describe, expect, it } from 'vitest'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-remotes/client'
import { groupModelChoices } from '../src/client/model-picker-groups.ts'

const group = (id: string, name: string, models: readonly string[]): ModelProviderGroup =>
  ({ id, name, models: models.map(model => ({ id: model, name: model })) })

const catalog = [
  group('muse-cloud-volcengine-ark', 'Muse', ['deepseek-v4.1-flash-261017', 'glm-5.3-flash']),
  group('muse-cloud-deepseek-official', 'Muse', ['deepseek-v4.1-flash-261017', 'deepseek-v4-pro']),
  group('personal', 'Personal', ['local-model']),
]

const rows = (current?: { provider: string; model: string }) =>
  groupModelChoices(catalog, 'Account', 'Other models', current).flatMap(item => item.models)

describe('groupModelChoices', () => {
  it('lists a model id offered by two visible routes once', () => {
    const ids = rows().map(row => row.model.id)
    expect(ids.filter(id => id === 'deepseek-v4.1-flash-261017')).toHaveLength(1)
    expect(ids).toEqual(expect.arrayContaining(['glm-5.3-flash', 'deepseek-v4-pro', 'local-model']))
  })

  it('lists the shared id on the first route in catalog order', () => {
    expect(rows().find(row => row.model.id === 'deepseek-v4.1-flash-261017')?.provider.id)
      .toBe('muse-cloud-volcengine-ark')
  })

  it('keeps the shared id on the route the session runs on', () => {
    const current = { provider: 'muse-cloud-deepseek-official', model: 'deepseek-v4.1-flash-261017' }
    expect(rows(current).find(row => row.model.id === current.model)?.provider.id).toBe(current.provider)
    expect(rows(current).filter(row => row.model.id === current.model)).toHaveLength(1)
  })

  it('keeps an available model when the saved route disappears', () => {
    const current = { provider: 'muse-cloud-unavailable', model: 'deepseek-v4.1-flash-261017' }
    expect(rows(current).find(row => row.model.id === current.model)?.provider.id).toBe('muse-cloud-volcengine-ark')
  })

  it('groups unknown managed model makers under the supplied display label', () => {
    const catalog = [group('muse-cloud-provider', 'Vendor', ['general-model-v1'])]
    expect(groupModelChoices(catalog, 'Account', 'Other models')).toMatchObject([
      { id: 'maker/other', label: 'Other models', models: [{ model: { id: 'general-model-v1' } }] },
    ])
  })

  it('never labels a managed model with a route or supplier name', () => {
    const labels = groupModelChoices(catalog, 'Account', 'Other models').filter(item => item.id.startsWith('maker/'))
    for (const item of labels) {
      expect(item.label).not.toMatch(/muse-cloud|volcengine|ark|official/iu)
      for (const row of item.models) expect(row.provider.name).toBe(item.label)
    }
  })
})
