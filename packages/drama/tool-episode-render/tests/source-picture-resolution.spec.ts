/** Quality reminders compare actual input pixels and keep missing evidence explicit. */
import { expect, it } from 'vitest'
import { summarizeSourcePictureResolution } from '../src/source-picture-resolution.ts'

it('uses the short edge regardless of orientation and reports incomplete evidence by shot', () => {
  expect(summarizeSourcePictureResolution([{ shot: 1, width: 1918, height: 1080 }], 1080).ok).toBe(true)
  const report = summarizeSourcePictureResolution([
    { shot: 1 }, { shot: 2, width: 1080 }, { shot: 3, width: 1080.1, height: 1918 },
    { shot: 4, width: 1080, height: Infinity }, { shot: 5, width: 0, height: 854 },
    { shot: 6, width: 480, height: 0 }, { shot: 7, width: 480, height: 854 },
  ], 1080)
  expect(report.ok).toBe(false)
  expect(report.detail).toContain('480×854（低于目标）')
  expect(report.detail.match(/尺寸未核实/gu)).toHaveLength(6)
  const missing = summarizeSourcePictureResolution([], 1080)
  expect(missing.ok).toBe(false)
  expect(missing.detail).toContain('未取得已绑定的入剪素材')
})
