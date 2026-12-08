/** Model picker grouping: managed models are listed by id once, on one route, with no route name. */
import { describe, expect, it } from 'vitest'
import type { ModelProviderGroup } from '@deepseek-ai/dsh-api-remotes/client'
import { groupModelChoices } from '../src/client/model-picker-groups.ts'

const group = (id: string, name: string, models: readonly string[]): ModelProviderGroup =>
  ({ id, name, models: models.map(model => ({ id: model, name: model })) })

const catalog = [
  group('muse-cloud-volcengine-ark', 'Muse', ['deepseek-v4.1-flash-261017', 'glm-5.3-flash']),
  group('muse-cloud-deepseek-official', 'Muse', ['deepseek-v4.1-flash-261017', 'deepseek-v4-pro']),
  group('deepseek-account', 'Hosted account', ['account-model']),
  group('muse-cloud-new', 'Muse', ['special-purpose']),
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
    const current = { provider: 'muse-cloud-volcengine-ark', model: 'deepseek-v4.1-flash-261017' }
    expect(rows(current).find(row => row.model.id === current.model)?.provider.id).toBe(current.provider)
    expect(rows(current).filter(row => row.model.id === current.model)).toHaveLength(1)
  })

  it('keeps a shared model on a later route when that route is selected', () => {
    const model = 'deepseek-v4.1-flash-261017'
    expect(rows({ provider: 'muse-cloud-deepseek-official', model }).filter(row => row.model.id === model).map(row => row.provider.id))
      .toEqual(['muse-cloud-deepseek-official'])
    expect(rows({ provider: 'retired-route', model }).filter(row => row.model.id === model).map(row => row.provider.id))
      .toEqual(['muse-cloud-volcengine-ark'])
  })

  it('never labels a managed model with a route or supplier name', () => {
    const choices = groupModelChoices(catalog, 'Account', 'Other models')
    expect(choices.find(item => item.id === 'deepseek-account')?.label).toBe('Account')
    expect(choices.find(item => item.id === 'maker/other')?.models.map(row => row.model.id)).toEqual(['special-purpose'])
    const labels = choices.filter(item => item.id.startsWith('maker/'))
    for (const item of labels) {
      expect(item.label).not.toMatch(/muse-cloud|volcengine|ark|official/iu)
      for (const row of item.models) expect(row.provider.name).toBe(item.label)
    }
  })
})
