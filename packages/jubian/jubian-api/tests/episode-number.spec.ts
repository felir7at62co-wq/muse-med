import { expect, it } from 'vitest'
import { episodeNumber } from '../src/episode-number.ts'

it('reads the same absolute episode numerals from manuscripts and production instructions', () => {
  for (const [word, value] of [['一千零一', 1001], ['一十二', 12], ['〇五', 5], ['两百', 200], ['24', 24]] as const) {
    expect(episodeNumber(word)).toBe(value)
  }
  for (const word of ['十百', '一千一百零', '0', '几', '9万']) expect(episodeNumber(word)).toBeUndefined()
})
