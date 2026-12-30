/** Fold only verified, original official tool bodies. The receipt is historical and stays separate from legacy task facts. */
import { TOOL_BODY_META_KEY } from '@deepseek-ai/dsh-tools/pipeline'
import { expect, it } from 'vitest'
import { foldVideoSources, sourceStateSchema, type VideoSourceState } from '../src/sources.ts'
import { officialReceipt, officialRequest } from './fixtures/official.ts'
import { productionVideoEvents } from './fixtures/production.ts'

const receipt = officialReceipt(Buffer.from('projection fixture'))
const name = 'jubian_official'
const params = officialRequest.params
const callData = { name, callId: 'download', turn: 1, step: 2, arguments: JSON.stringify(officialRequest) }
const call = { seq: 1, type: 'tool/call', data: callData }
const message = { toolCallId: callData.callId, isError: false, content: [{ type: 'text', text: JSON.stringify(receipt) }] }
const meta = (value: unknown) => ({ [TOOL_BODY_META_KEY]: { officialVideo: value } })
const result = { seq: 2, type: 'tool/result', sourceEventSeqs: [1], data: { turn: 1, step: 2, message, meta: meta(receipt) } }
const nested = { name, arguments: officialRequest, rootCallId: 'root', parentCallId: 'parent', subCallId: 'program:ptc:1' }
const start = { seq: 1, type: 'tool/ptc-dispatch-start', data: nested }
const dispatch = { seq: 2, type: 'tool/ptc-dispatch', data: { ...nested, isError: false, content: [], meta: meta(receipt) } }
const bounds = { maxSources: 10, maxResultBytes: 1_024 }
const initial: VideoSourceState = { sources: [], calls: [], issues: [], complete: true }
type Event = Parameters<typeof foldVideoSources>[1]
const fold = (events: Event[], seed = initial) => events.reduce((state, event) => foldVideoSources(state, event, bounds), seed)

const exact = { ...params, episodeId: 131, subTaskId: 170, resultId: '9'.repeat(40) }
const exactReceipt = { ...receipt, episodeId: '131', subTaskId: '170', resultId: exact.resultId }

function recoveries(selection: unknown, report: unknown) {
  const args = { method: 'recover_video', params: selection }
  const metadata = meta(report)
  return [
    [{ ...call, data: { ...callData, arguments: JSON.stringify(args) } }, { ...result, data: { ...result.data, meta: metadata } }],
    [{ ...start, data: { ...nested, arguments: args } }, { ...dispatch, data: { ...dispatch.data, arguments: args, meta: metadata } }],
  ] as const
}

it.each([
  exact, { ...exact, subTaskId: '9'.repeat(40), resultId: Number.MAX_SAFE_INTEGER },
  { ...exact, episodeId: Number.MAX_SAFE_INTEGER, subTaskId: '170', resultId: '9007199254740993' },
])('keeps exact identifiers through native and nested recovery checkpoints for %j', (selection) => {
  const report = { ...receipt, episodeId: String(selection.episodeId),
    subTaskId: String(selection.subTaskId), resultId: String(selection.resultId) }
  for (const [pending, settled] of recoveries(selection, report)) {
    const checkpoint = sourceStateSchema.parse(JSON.parse(JSON.stringify(fold([pending]))))
    expect(checkpoint.officialCalls?.[0]?.params).toEqual(selection)
    const state = fold([settled], checkpoint)
    expect(state).toEqual(fold([pending, settled]))
    expect(state.sources).toMatchObject([{ key: '2:0', official: report, path: report.path, remoteUrl: null }])
    expect(sourceStateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(fold([settled], state)).toBe(state)
    expect(fold([pending, settled], { ...initial, inheritedEventCount: 2 }).sources).toEqual([])
    expect(fold([pending, settled, ...productionVideoEvents('old.mp4', 31, 131, 17, 3)]).productionBySource?.['2:0']).toBeUndefined()
  }
})

function rejectPair(selection: unknown, report: unknown) {
  for (const events of recoveries(selection, report)) expect(fold([...events]).sources).toEqual([])
}

it('rejects mixed generations, partial coordinates and mismatched exact IDs in both dispatch paths', () => {
  rejectPair(params, exactReceipt)
  rejectPair(exact, receipt)
  for (const key of ['episodeId', 'subTaskId', 'resultId'] as const) {
    const missing = { ...exact, [key]: undefined }
    const partial = { ...exactReceipt, [key]: undefined }
    rejectPair(missing, exactReceipt)
    rejectPair(exact, partial)
    rejectPair(missing, partial)
    rejectPair({ ...params, [key]: exact[key] }, { ...receipt, [key]: exactReceipt[key] })
  }
  for (const key of ['scriptId', 'storyboardId', 'taskId', 'episodeId', 'subTaskId', 'resultId'] as const) {
    rejectPair(exact, { ...exactReceipt, [key]: '42' })
    rejectPair({ ...exact, [key]: 42 }, exactReceipt)
    rejectPair({ ...exact, [key]: 42 }, { ...exactReceipt, [key]: 42 })
  }
  rejectPair({ ...exact, subtaskId: 170 }, exactReceipt)
  rejectPair(exact, { ...exactReceipt, subtaskId: '170' })
  rejectPair({ ...exact, episodeId: '131' }, exactReceipt)
  rejectPair({ ...exact, episodeId: Number.MAX_SAFE_INTEGER + 1 }, { ...exactReceipt, episodeId: '9007199254740992' })
})

it.each(['subTaskId', 'resultId'] as const)('compares %s losslessly and rejects malformed or unsafe identifiers', (key) => {
  for (const invalid of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, '0', '-1', '01', '1.0', '1e3', '+1', '1 ', '1'.repeat(41)]) {
    rejectPair({ ...exact, [key]: invalid }, { ...exactReceipt, [key]: String(invalid) })
  }
  rejectPair({ ...exact, [key]: '9007199254740992' }, { ...exactReceipt, [key]: '9007199254740993' })
  rejectPair({ ...exact, [key]: '9'.repeat(40) }, { ...exactReceipt, [key]: '9'.repeat(39) + '8' })
})

it('requires protected body metadata and unchanged nested arguments even when the display shows an exact receipt', () => {
  const [[pending, settled], [begin, end]] = recoveries(exact, exactReceipt)
  const content = [{ type: 'text', text: JSON.stringify(exactReceipt) }]
  for (const metadata of [{}, { officialVideo: exactReceipt }, meta(receipt), meta({ ...exactReceipt, resultId: '1' })]) {
    expect(fold([pending, { ...settled, data: { ...settled.data, message: { ...message, content }, meta: metadata } }]).sources).toEqual([])
    expect(fold([begin, { ...end, data: { ...end.data, content, meta: metadata } }]).sources).toEqual([])
  }
  for (const subTaskId of ['170', 171]) {
    const args = { ...officialRequest, params: { ...exact, subTaskId } }
    const changed = { ...end, data: { ...end.data, arguments: args, meta: meta({ ...exactReceipt, subTaskId: String(subTaskId) }) } }
    expect(fold([begin, changed, end]).sources).toEqual([])
  }
})

it('restores native and nested historical receipts across the request/result cut without replaying text or inherited calls', () => {
  for (const [pending, settled] of [[call, result], [start, dispatch]] as const) {
    const checkpoint = sourceStateSchema.parse(JSON.parse(JSON.stringify(fold([pending]))))
    const state = fold([settled], checkpoint)
    expect(state).toEqual(fold([pending, settled]))
    expect(state.officialCalls).toEqual([])
    expect(state.sources).toMatchObject([{ key: '2:0', origin: 'generated', remoteUrl: null, path: receipt.path, official: receipt }])
    expect(sourceStateSchema.parse(JSON.parse(JSON.stringify(state)))).toEqual(state)
    expect(fold([settled], state)).toBe(state)
    expect(fold([pending, settled], { ...initial, inheritedEventCount: 3 }).sources).toEqual([])
    expect(fold([settled]).sources).toEqual([])
    for (const patch of [{ path: '../out.mp4' }, { remoteUrl: 'https://example.invalid' }, { production: { scriptId: 10 } }]) {
      expect(sourceStateSchema.safeParse({ ...state, sources: [{ ...state.sources[0], ...patch }] }).success).toBe(false)
    }
  }
})

it('ignores ordinary reads, failed calls, substituted arguments, other channels, duplicate and unrelated settlements', () => {
  for (const args of ['{', ' '.repeat(1025), { method: 'query_task', params }, { ...officialRequest, params: { ...params, source: 'legacy' } },
    { ...officialRequest, params: { ...params, taskId: undefined } }, { ...officialRequest, params: { ...params, taskId: '17' } },
    { ...officialRequest, params: { ...params, taskId: Number.MAX_SAFE_INTEGER + 1 } }, { ...officialRequest, params: { ...params, url: 'other' } }]) {
    expect(fold([{ ...call, data: { ...callData, arguments: args } }, result]).sources).toEqual([])
  }
  for (const data of [{ ...callData, name: 'jubian_video' }, { ...callData, callId: '' }]) {
    expect(fold([{ ...call, data }, result]).sources).toEqual([])
  }
  for (const patch of [{ message: { ...message, isError: true } }, { step: 3 }, { turn: 2 }, { message: { ...message, toolCallId: 'other' } },
    { error: {} }, { meta: {} }, { meta: { officialVideo: receipt } }]) {
    expect(fold([call, { ...result, data: { ...result.data, ...patch } }]).sources).toEqual([])
  }
  for (const sourceEventSeqs of [[], [0], [0, 1]]) {
    expect(fold([call, { ...result, sourceEventSeqs }, result]).sources).toEqual([])
  }
  for (const patch of [{ name: 'other' }, { isError: true }, { parentCallId: 'other' }, { rootCallId: 'other' },
    { arguments: { ...officialRequest, params: { ...params, taskId: 99 } } }]) {
    expect(fold([start, { ...dispatch, data: { ...dispatch.data, ...patch } }, dispatch]).sources).toEqual([])
  }
  expect(fold([call, dispatch, start, result]).sources).toHaveLength(1)
})

it.each([
  { channel: 'jubian' }, { method: 'query_task' }, { taskId: '18' }, { taskId: '017' }, { taskId: 17 }, { taskId: 'unknown' },
  { storyboardId: '52' }, { scriptId: '11' }, { scriptId: '9007199254740992' }, { settlement: 'paid' }, { audio: 'unknown' },
  { path: '../' + receipt.path }, { path: '/' + receipt.path }, { path: receipt.path + '?s=private' }, { path: 'jubian-official/video-other.mp4' },
  { media_type: 'audio/mp4' }, { bytes: 0 }, { sha256: 'a'.repeat(64) }, { reused: 'no' }, { playback: 'unverified' },
  { fileVerification: 'unverified' }, { url: 'https://example.invalid/private' },
])('refuses unverified official body fields %j', (patch) => {
  expect(fold([call, { ...result, data: { ...result.data, meta: meta({ ...receipt, ...patch }) } }]).sources).toEqual([])
})

it('does not import legacy episode associations, rewritten display bindings or a mismatched protected binding', () => {
  const recovered = fold([call, result, ...productionVideoEvents('old.mp4', 31, 131, 17, 3)])
  expect(recovered.productionBySource?.['2:0']).toBeUndefined()
  expect(recovered.productionBySource?.['8:0']).toMatchObject({ scriptId: 10, episodeNumber: 31, taskId: 17 })
  const binding = { key: '2:0', sourceVersion: 'version', production: { scriptId: 10, storyboardId: 51, taskId: 17, episodeNumber: 5 } }
  const bind = { seq: 9, type: 'tool/call', data: { name: 'muse_video', callId: 'binding', arguments: { method: 'bind' } } }
  const settle = (protectedBinding: unknown) => fold([bind, { seq: 10, type: 'tool/result', data: {
    message: { toolCallId: 'binding', isError: false, content: [{ type: 'text', text: JSON.stringify({ binding }) }] },
    meta: { museVideoBinding: binding, [TOOL_BODY_META_KEY]: { museVideoBinding: protectedBinding } },
  } }], recovered).bindings?.['2:0']
  expect(settle(null)).toBeUndefined()
  expect(settle({ ...binding, production: { ...binding.production, taskId: 99 } })).toBeUndefined()
  expect(settle({ ...binding, production: { ...binding.production, subtaskId: 170 } })).toBeUndefined()
  expect(settle(binding)?.production).toEqual(binding.production)
})

it('retains only explicit production evidence consistent with the verified child and episode', () => {
  const production = { scriptId: 10, storyboardId: 51, taskId: 17, episodeId: 131, subtaskId: 170 }
  const bind = { seq: 3, type: 'tool/call', data: { name: 'muse_video', callId: 'binding', arguments: { method: 'bind' } } }
  const settle = (patch: object, subTaskId: string | number = 170) => {
    const [events] = recoveries({ ...exact, subTaskId }, { ...exactReceipt, subTaskId: String(subTaskId) })
    const binding = { key: '2:0', sourceVersion: 'version', production: { ...production, ...patch } }
    return fold([...events, bind, { seq: 4, type: 'tool/result', data: {
      message: { toolCallId: 'binding', isError: false, content: [] },
      meta: { [TOOL_BODY_META_KEY]: { museVideoBinding: binding } },
    } }]).bindings?.['2:0']?.production
  }
  expect(settle({}, '170')).toEqual(production)
  for (const patch of [{ episodeId: 132 }, { subtaskId: 171 }, { subtaskId: '170' }, { subTaskId: 170 }, { resultId: '42' }]) {
    expect(settle(patch)).toBeUndefined()
  }
  expect(settle({ subtaskId: Number.MAX_SAFE_INTEGER + 1 }, '9007199254740992')).toBeUndefined()
  expect(settle({ subtaskId: undefined }, '9'.repeat(40))).toEqual({ ...production, subtaskId: undefined })
})

it('bounds unfinished recoveries and retains only local evidence when the provider reused verified bytes', () => {
  const limit = { ...bounds, maxSources: 1 }
  const pending = fold([call])
  const limited = foldVideoSources(foldVideoSources(pending, start, limit), start, limit)
  expect(limited).toMatchObject({ complete: false, issues: ['unsettled official video call limit reached'] })
  expect(limited.officialCalls).toEqual(pending.officialCalls)
  const other = { ...receipt, audio: 'decoded', reused: true }
  expect(fold([{ ...result, data: { ...result.data, meta: meta(other) } }], pending).sources[0]?.official).toEqual(other)
  expect(foldVideoSources(pending, result, { ...bounds, maxResultBytes: 1 }).sources).toEqual([])
})
