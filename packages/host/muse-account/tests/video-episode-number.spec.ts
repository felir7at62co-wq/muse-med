/** Episode labels read as the episode number the gateway records. */
import { expect, it } from 'vitest'
import { episodeNumber } from '../src/video-batch.ts'

it('reads Arabic and Chinese episode numbers from 1 to 10000 and nothing else', () => {
  const read = (label: string) => episodeNumber(label).episode
  expect(['12', '第12集', '第012集', ' 第 3 集 ', '第十二集', '十', '二十', '两百', '一百零三', '一千零二十', '第九千九百九十九集', '一万', '万', '第10000集'].map(read))
    .toEqual([12, 12, 12, 3, 12, 10, 20, 200, 103, 1020, 9999, 10_000, 10_000, 10_000])
  for (const label of ['0', '第0集', '10001', '番外', '第一二集', '十百', '零', '第零十集', '第集', '', 'EP12', '一万零一']) expect(read(label)).toBeUndefined()
})
