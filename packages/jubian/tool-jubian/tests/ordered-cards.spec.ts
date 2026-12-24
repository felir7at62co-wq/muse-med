import { describe, expect, it } from 'vitest'
import { orderedCards } from '../src/ordered-cards.ts'

const first = Object.freeze({ id: 91, scriptId: 7, episodeId: 410, episodeCount: 11, storyboardName: 'EP11-P2', sortOrder: 0 })
const second = Object.freeze({ ...first, id: 24, storyboardName: 'EP11-P1', sortOrder: 1 })
const other = Object.freeze({ id: 52, scriptId: 7, episodeId: 411, episodeCount: 12, storyboardName: 'EP12-P2' })

describe('orderedCards', () => {
  it('orders the full episode by provider position, not P number, card ID or page order', () => {
    const third = { ...first, id: 55, storyboardName: '第11集分镜5', sortOrder: 2 }
    const rows = Object.freeze([third, other, second, first])
    expect(orderedCards(rows, 7, 11)).toEqual([91, 24, 55])
    expect(orderedCards(rows, 7, 12)).toBeUndefined()
    expect(rows.map(row => row.id)).toEqual([55, 52, 24, 91])
  })

  it('accepts one-based orders and decimal wire fields without assuming consecutive pack numbers', () => {
    const row = { id: '91', scriptId: '7', episodeId: '410', episodeCount: '11', storyboardName: 'EP11-P6', sortOrder: '1' }
    expect(orderedCards([{ ...second, sortOrder: '2' }, row], 7, 11)).toEqual([91, 24])
    expect(orderedCards([first], 7, 11)).toEqual([91])
    expect(orderedCards([row], 7, 11)).toEqual([91])
  })

  it('requires alternate fields to identify the same original card and position', () => {
    const row = { ...first, script_id: '7', storyboard_id: '91', storyboardId: 91, storyboard_name: 'EP11-P2', sort_order: '0' }
    expect(orderedCards([second, row], 7, 11)).toEqual([91, 24])
    for (const conflict of [
      { script_id: 8 }, { storyboard_id: 24 }, { storyboardId: 24 }, { storyboard_name: 'EP12-P2' }, { sort_order: 1 },
    ]) expect(orderedCards([second, { ...row, ...conflict }], 7, 11)).toBeUndefined()
  })

  it('keeps group names and numbered default cards separate from P labels', () => {
    expect(orderedCards([{ ...first, storyboardName: '分镜 02' }, { ...second, storyboardName: 'EP11-G2' }], 7, 11))
      .toEqual([91, 24])
  })

  it('requires a valid project and a nonempty target episode', () => {
    expect(orderedCards([], 7, 11)).toBeUndefined()
    expect(orderedCards([other], 7, 11)).toBeUndefined()
    for (const invalid of [0, -1, 1.5, NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(orderedCards([first], invalid, 11)).toBeUndefined()
      expect(orderedCards([first], 7, invalid)).toBeUndefined()
    }
  })

  it('checks the frozen provider episode independently of the pack name and other episodes', () => {
    expect(orderedCards([other, second, first], 7, 11, 410)).toEqual([91, 24])
    expect(orderedCards([other, second, first], 7, 11, 411)).toBeUndefined()
    expect(orderedCards([first], 7, 11, null)).toBeUndefined()
    expect(orderedCards([first, { ...other, episodeId: 410 }], 7, 11, 410)).toBeUndefined()
  })

  it.each([
    { id: 91 }, { id: '91' }, { id: 0 }, { id: true }, { scriptId: 8 }, { scriptId: undefined },
    { episodeId: undefined }, { episodeCount: null }, { episodeId: 411 }, { episodeCount: -1 },
    { episode_id: 88 }, { episode_count: 12 }, { storyboardName: 'EP12-P1' },
    { storyboardName: undefined }, { storyboardName: ' ' }, { storyboardName: 'EP11-P2-unknown' },
    { storyboardName: '分镜9007199254740992' },
  ])('rejects a conflicting or unidentifiable row rather than silently dropping it: %j', (patch) => {
    expect(orderedCards([first, { ...second, ...patch }], 7, 11)).toBeUndefined()
  })

  it('rejects a shared episode ID, foreign project or conflicting title even outside the target rows', () => {
    expect(orderedCards([{ ...other, episodeId: first.episodeId }, first], 7, 11)).toBeUndefined()
    expect(orderedCards([first, { ...other, scriptId: 8 }], 7, 11)).toBeUndefined()
    expect(orderedCards([first, { ...other, storyboardName: 'EP11-P3' }], 7, 11)).toBeUndefined()
  })

  it('isolates an unrelated title conflict only when both the native and named episode exclude the target', () => {
    const unrelated = { ...other, storyboardName: 'EP13-P2' }
    expect(orderedCards([unrelated, first, second], 7, 11)).toEqual([91, 24])
    expect(orderedCards([first, unrelated], 7, 12)).toBeUndefined()
    expect(orderedCards([first, unrelated], 7, 13)).toBeUndefined()
    expect(orderedCards([first, { ...unrelated, episodeId: first.episodeId }], 7, 11)).toBeUndefined()
  })

  it.each([undefined, null, '1.0', '0x1', '', false, -1, 0, 2, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    'rejects ties, gaps and invalid positions for the entire selection: %j', (sortOrder) => {
      expect(orderedCards([first, { ...second, sortOrder }], 7, 11)).toBeUndefined()
    })

  it('rejects a partial sequence starting above one', () => {
    expect(orderedCards([{ ...first, sortOrder: 2 }], 7, 11)).toBeUndefined()
  })

  it.each([
    ['EP11-P2', 'ep011_p02'], ['EP11-P2', 'EP11-P2R'], ['EP11-P2', 'EP11-P2-FIX'],
    ['EP11-P2-v2', 'EP11-r3-P2'], ['EP11-P2', '第11集第2镜'], ['EP11-G2', 'ep011_g02'],
    ['分镜 02', '分镜2'],
  ])('rejects two versions of one logical slot: %s and %s', (left, right) => {
    expect(orderedCards([{ ...first, storyboardName: left }, { ...second, storyboardName: right }], 7, 11)).toBeUndefined()
  })
})
