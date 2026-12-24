/** Independent coverage of the supported console actions, archived surfaces and separate tools. */
import { expect, it } from 'vitest'
import { isNativeConsoleAbility, requiresNativeConfirmation } from '../src/native-console-policy.ts'

const reads = [
  'data.boards', 'data.douyin', 'data.reserve', 'scripts.list', 'scripts.read', 'tasks.candidates',
  'computers.list', 'connectors.calls', 'connectors.states', 'data.adx', 'data.adx.themes', 'data.adx.works',
  'data.shortdramas', 'feedback.get', 'feedback.list', 'generations.list', 'knowledge.links', 'knowledge.list',
  'knowledge.read', 'people.list', 'quota.view', 'records.list', 'records.save', 'scripts.categories.plan',
  'scripts.count', 'server.status', 'services.status', 'usage.overview', 'usage.person',
]
const confirm = [
  'data.collect', 'data.settings', 'data.topic', 'scripts.categories.apply',
  'data.reserve.remove', 'scripts.assign', 'scripts.finalize', 'scripts.release', 'scripts.save',
  'scripts.shelve', 'scripts.unfinal', 'feedback.archive',
]
const direct = ['data.reserve.add', 'scripts.lineage', 'scripts.claim']
const changes = [...confirm, ...direct, 'feedback.handle']
const archived = [
  'knowledge.suggest', 'knowledge.edit', 'knowledge.publish',
  'assets.characters', 'assets.library.add', 'assets.library.edit', 'assets.library.import.apply',
  'assets.library.import.plan', 'assets.library.list', 'assets.library.read', 'assets.library.remove',
  'assets.library.restore', 'assets.library.undo', 'assets.list', 'assets.project',
  'projects.add', 'projects.detail', 'projects.edit', 'projects.list', 'projects.log', 'projects.undo',
  'scripts.task', 'tasks.again', 'tasks.candidates.build', 'tasks.candidates.start', 'tasks.create',
  'tasks.delete', 'tasks.edit', 'tasks.history', 'tasks.list', 'tasks.restore', 'tasks.tags', 'tasks.tags.drop', 'tasks.undo',
]
const separate = ['feedback.download', 'feedback.status', 'feedback.submit', 'scripts.hand_in']

it('covers 83 distinct console actions with no overlap', () => {
  expect([reads.length, changes.length, archived.length, separate.length]).toEqual([29, 16, 34, 4])
  expect(new Set([...reads, ...changes, ...archived, ...separate]).size).toBe(83)
})

it('does not treat an unknown operation as a change', () => {
  expect(isNativeConsoleAbility('scripts.lineage', 'future')).toBe(false)
})

it.each(reads)('admits %s only as a read', (name) => {
  expect(isNativeConsoleAbility(name, 'read')).toBe(true)
  expect(isNativeConsoleAbility(name, 'change')).toBe(false)
})

it.each(changes)('admits %s only as a change', (name) => {
  expect(isNativeConsoleAbility(name, 'change')).toBe(true)
  expect(isNativeConsoleAbility(name, 'read')).toBe(false)
})

it.each([...archived, ...separate, '', 'toString', '__proto__', 'scripts.read ', 'Scripts.save', 'data.future'])(
  'does not delegate %s to either native console tool', (name) => {
    expect(isNativeConsoleAbility(name, 'read')).toBe(false)
    expect(isNativeConsoleAbility(name, 'change')).toBe(false)
  },
)

it.each(confirm)('always confirms %s even when the arguments ask to skip the prompt', (name) => {
  expect(requiresNativeConfirmation(name, { archive: false, confirm: 'none' })).toBe(true)
})

it.each(direct)('does not impose an additional client prompt on %s', (name) => {
  expect(requiresNativeConfirmation(name, {})).toBe(false)
})

it('distinguishes internal feedback status changes from replies and archival', () => {
  expect(requiresNativeConfirmation('feedback.handle', { status: 'reviewing' })).toBe(false)
  expect(requiresNativeConfirmation('feedback.handle', { status: 'reviewing', reply: '', archive: false })).toBe(false)
  expect(requiresNativeConfirmation('feedback.handle', { reply: 'Thanks' })).toBe(true)
  expect(requiresNativeConfirmation('feedback.handle', { status: 'resolved', reply: ' ' })).toBe(true)
  expect(requiresNativeConfirmation('feedback.handle', { status: 'closed', archive: true })).toBe(true)
})
