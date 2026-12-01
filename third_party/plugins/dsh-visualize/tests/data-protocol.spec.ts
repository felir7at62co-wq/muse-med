import { describe, expect, it } from 'vitest'
import { cardDataFrom, DATA_MESSAGE_TYPE, dataKey, dataParamsFrom, dataReadingFrom, grantedParams, readDataMessage, REFUSED_TEXT } from '../src/data-protocol.ts'
import { visualizeMetaFrom } from '../src/fragment.ts'

describe('data parameters', () => {
  it('takes scalars by lowercase name and drops blanks', () => {
    expect(dataParamsFrom(undefined)).toEqual({})
    expect(dataParamsFrom({ q: '盛夏', episode: 3, all: true, status: '', project: null })).toEqual({ q: '盛夏', episode: 3, all: true })
  })

  it('refuses anything else', () => {
    for (const value of ['x', [], { Q: 1 }, { __proto__x: 1 }, { q: {} }, { q: [1] }, { q: NaN }, { q: 'x'.repeat(201) },
      Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`p${index}`, 1]))]) {
      expect(dataParamsFrom(value)).toBeUndefined()
    }
    expect(dataParamsFrom(JSON.parse('{"__proto__": 1}'))).toBeUndefined()
  })

  it('keys a request whatever order its parameters came in', () => {
    expect(dataKey('a', { x: 1, y: 2 })).toBe(dataKey('a', { y: 2, x: 1 }))
    expect(dataKey('a', { x: 1 })).not.toBe(dataKey('a', { x: '1' }))
    expect(dataKey('a', {})).not.toBe(dataKey('b', {}))
  })
})

describe('what a card may read', () => {
  const uses = [{ source: 'library', params: {} }, { source: 'shots', params: { project: 'p1' } }]

  it('grants a declared source, with the parameters a request adds', () => {
    expect(grantedParams(uses, 'library', {})).toEqual({})
    expect(grantedParams(uses, 'library', { q: 'x' })).toEqual({ q: 'x' })
    expect(grantedParams(uses, 'shots', { episode: 2 })).toEqual({ project: 'p1', episode: 2 })
    expect(grantedParams(uses, 'shots', { project: 'p1' })).toEqual({ project: 'p1' })
  })

  it('refuses an undeclared source and a changed parameter', () => {
    expect(grantedParams(uses, 'spending', {})).toBeUndefined()
    expect(grantedParams(uses, 'shots', { project: 'p2' })).toBeUndefined()
    expect(grantedParams([], 'library', {})).toBeUndefined()
    expect(grantedParams([{ source: 'a', params: { constructor: 'x' } }], 'a', {})).toEqual({ constructor: 'x' })
  })
})

describe('frame messages', () => {
  const open = { type: DATA_MESSAGE_TYPE, token: 't', op: 'open', id: 1, source: 'library', params: { q: 'x' } }

  it('reads an open and a close', () => {
    expect(readDataMessage(open, 't')).toEqual({ op: 'open', id: 1, source: 'library', params: { q: 'x' } })
    expect(readDataMessage({ ...open, op: 'close' }, 't')).toEqual({ op: 'close', id: 1 })
  })

  it('refuses other types, tokens, numbers, names and parameters', () => {
    for (const change of [{ type: 'x' }, { token: 'u' }, { id: 1.5 }, { id: '1' }, { op: 'write' }, { source: 'Library' }, { source: 7 }, { params: 'x' }]) {
      expect(readDataMessage({ ...open, ...change }, 't')).toBeUndefined()
    }
    expect(readDataMessage(null, 't')).toBeUndefined()
    expect(readDataMessage('open', 't')).toBeUndefined()
  })
})

describe('persisted readings', () => {
  const entry = { source: 'library', label: '剧本库', params: { q: 'x' }, reading: { at: 5, data: { total: 3 } } }

  it('keeps well-formed entries and drops the rest one by one', () => {
    const failed = { ...entry, source: 'spending', reading: { at: 6, failure: '没有登录' } }
    expect(cardDataFrom([entry, null, { ...entry, source: '' }, { ...entry, label: 1 }, { ...entry, params: 'x' }, { ...entry, reading: {} }, failed])).toEqual([entry, failed])
    expect(cardDataFrom('x')).toEqual([])
    expect(dataReadingFrom({ at: 1, failure: 'anything', refused: true })).toEqual({ at: 1, failure: REFUSED_TEXT, refused: true })
    expect(dataReadingFrom({ at: 1, data: { n: 1 }, refused: true })).toEqual({ at: 1, failure: REFUSED_TEXT, refused: true })
    expect(dataReadingFrom({ at: 1, failure: 'x', refused: 'yes' })).toEqual({ at: 1, failure: 'x' })
    expect(dataReadingFrom({ at: 1, data: [] })).toBeUndefined()
    expect(dataReadingFrom({ at: 1, data: null })).toBeUndefined()
    expect(dataReadingFrom(7)).toBeUndefined()
  })

  it('reach the card through its meta', () => {
    const meta = { kind: 'visualize', fragment: '<p>x</p>', title: 'T', mode: 'inline', path: 'p', style: 'whale' }
    expect(visualizeMetaFrom({ ...meta, data: [entry] })?.data).toEqual([entry])
    expect(visualizeMetaFrom(meta)).not.toHaveProperty('data')
    expect(visualizeMetaFrom({ ...meta, data: [{}] })).not.toHaveProperty('data')
  })
})
