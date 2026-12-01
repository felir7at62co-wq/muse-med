/** Team frame records: the header's source and duration, row times in the forms teams write, and whole-video coverage. */
import { expect, it } from 'vitest'
import { parseTeamFrameRecord, teamRecordCoverage, teamRecordEpisode } from '../src/team-frame-records.ts'

const bounds = { maxGapSeconds: 5, tailSeconds: 5 }

it('reads the episode from either record file name', () => {
  expect(teamRecordEpisode('第12集-逐帧记录.md')).toBe(12)
  expect(teamRecordEpisode('0012-逐帧记录.md')).toBe(12)
  expect(teamRecordEpisode('第12集-逐帧记录-旧45帧留档.md')).toBeUndefined()
  expect(teamRecordEpisode('第12集.md')).toBeUndefined()
})

it('reads source, duration and row times from the header and table forms teams write', () => {
  const record = parseTeamFrameRecord([
    '# 第1集 逐帧记录', '',
    '- 来源：原片/0001.mp4，时长 12.4 秒，HEVC', '',
    '| 时间码 | frame 文件 | 画面内容 |', '|---|---|---|',
    '| 00:00 | frames/0001/t000.jpg | 路口 |',
    '| 00:01.43 | frames/0001/t001_43.jpg | 车窗 |',
    '| 5.5s | cuts/c5.5.jpg | 推门 |',
    '| ≈8.0–≈9.5 | cuts/c8.jpg | 对视 |',
    '| 11.9 | cuts/c11.9.jpg | 片尾 |',
    '| 片尾黑场 | — | 无 |',
  ].join('\n'))
  expect(record).toEqual({ source: '0001.mp4', duration: 12.4, times: [0, 1.43, 5.5, 8, 9.5, 11.9], rows: 6 })
  expect(teamRecordCoverage(record, bounds)).toEqual({ complete: true })
  expect(parseTeamFrameRecord('# 第1集 逐帧记录（原片/0001.mp4，时长 79.633 秒，1080×1920）\n').duration).toBe(79.633)
  expect(parseTeamFrameRecord('原片：`原片/0001.mp4`（480×854，81.2s）\n').duration).toBe(81.2)
  expect(parseTeamFrameRecord('原片：`原片/0001.mp4`｜帧率：30fps｜时长：148.445 秒\n')).toMatchObject({ source: '0001.mp4', duration: 148.445 })
})

it('names the first stretch without frames, a missing duration and a record without times', () => {
  const header = '- 来源：原片/0001.mp4，时长 60 秒\n\n| 时间 | 画面 |\n|---|---|\n'
  const rows = (times: string[]) => times.map(time => `| ${time} | 画面 |`).join('\n')
  expect(teamRecordCoverage(parseTeamFrameRecord(header + rows(['00:08', '00:10'])), bounds))
    .toEqual({ complete: false, reason: '团队逐帧记录开头 8 秒没有帧' })
  expect(teamRecordCoverage(parseTeamFrameRecord(header + rows(['0:00', '0:04', '0:20', '0:58'])), bounds))
    .toEqual({ complete: false, reason: '团队逐帧记录 4–20 秒之间没有帧' })
  expect(teamRecordCoverage(parseTeamFrameRecord(header + rows(['0:00', '0:04', '0:08'])), bounds))
    .toEqual({ complete: false, reason: '团队逐帧记录最后一帧在 8 秒，片长 60 秒' })
  expect(teamRecordCoverage(parseTeamFrameRecord('| 时间 | 画面 |\n|---|---|\n| 00:00 | 画面 |'), bounds))
    .toEqual({ complete: false, reason: '团队逐帧记录没写原片时长' })
  expect(teamRecordCoverage(parseTeamFrameRecord(header + rows(['开场', '结尾'])), bounds))
    .toEqual({ complete: false, reason: '团队逐帧记录里读不到时间码' })
})

it('uses the labeled timestamp column instead of the frame ordinal', () => {
  const record = parseTeamFrameRecord([
    '- 来源：剧 001.mp4，时长 9 秒', '| 序号 | 时间码 | 画面 |', '|---|---|---|',
    '| 1 | 00:00 | 开场 |', '| 2 | 00:04 | 车窗 |', '| 3 | 00:08 | 片尾 |',
  ].join('\n'))
  expect(record).toMatchObject({ source: '剧 001.mp4', times: [0, 4, 8] })
  expect(teamRecordCoverage(record, bounds)).toEqual({ complete: true })
})

it('rejects frame timestamps later than the stated end of the video', () => {
  const record = parseTeamFrameRecord([
    '- 来源：原片/0001.mp4，时长 5 秒', '| 时间 | 画面 |', '|---|---|',
    '| 00:00 | 开场 |', '| 00:04 | 车窗 |', '| 00:08 | 片尾 |',
  ].join('\n'))
  expect(teamRecordCoverage(record, bounds)).toMatchObject({ complete: false })
})
