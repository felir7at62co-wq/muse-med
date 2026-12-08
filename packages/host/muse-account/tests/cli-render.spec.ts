/** Terminal rendering and machine-readable output for supported Muse CLI responses. */
import { expect, it } from 'vitest'
import { parseMuseCli } from '../src/cli/parse.ts'
import { abilitiesText, commandLine, failureJson, helpText, successJson, tableText, whoamiText, widthOf } from '../src/cli/render.ts'

function tableCommand(argv: readonly string[]) {
  const { request } = parseMuseCli(argv, { today: '2026-12-08' })
  if (request.kind !== 'read') throw new Error('Expected a table command')
  return request.line
}

it('keeps machine-readable results and omits optional fields when absent', () => {
  const reply = { do: 'scripts.read', at: 12, args: { id: 42 }, result: { amount: 10, nested: ['a\nb'] } }
  expect(successJson(reply)).toBe('{"ok":true,"do":"scripts.read","at":12,"args":{"id":42},"result":{"amount":10,"nested":["a\\nb"]}}\n')
  expect(JSON.parse(successJson({ ...reply, moneyUnit: 'fen', next: 'muse script 42 --from 2' })))
    .toMatchObject({ ok: true, moneyUnit: 'fen', next: 'muse script 42 --from 2' })
  expect(failureJson({ code: 'unreachable', guidance: '稍后再试', exit: 3 }))
    .toBe('{"ok":false,"code":"unreachable","guidance":"稍后再试"}\n')
  expect(JSON.parse(failureJson({ code: 'refused', reason: 'denied', guidance: '向管理员确认权限', exit: 1 })))
    .toMatchObject({ ok: false, code: 'refused', reason: 'denied' })
})

it('clips wide titles, aligns numbers and preserves line breaks in episode text', () => {
  const command = tableCommand(['script', '42'])
  const title = '海'.repeat(22)
  const text = tableText(command, {
    script: { id: 42, title: '海边\t邮局\u001b', episodes: 2, chars: 130 },
    episodes: { episodes: [
      { order: 1, title, han: 110, content: '第一行\r\n第二行\r第三行\u0000' },
      { order: 2, title: '', han: 20, content: '下一集' },
    ] },
  }, 'muse script 42 --from 2')
  expect(text).toContain('剧本 42 · 海边 邮局\n')
  expect(text).toContain(' 1  ' + '海'.repeat(19) + '…   110\n')
  expect(text).toMatch(/ 2 +20\n/u)
  expect(text).toContain('第一行\n第二行\n第三行\n')
  expect(text).not.toContain('\u0000')
  expect(text).toContain('下一页：muse script 42 --from 2')
  expect(widthOf('A한ぁ〇一𠀀')).toBe(11)
})

it('omits a wholly empty table column and prints applicable empty-state guidance', () => {
  const commands = tableCommand(['script', '42'])
  const text = tableText(commands, { episodes: { episodes: [{ order: 2, content: '正文' }] } })
  expect(text.split('\n')).toContain('集')
  expect(text).not.toContain('标题')
  expect(text).not.toContain('汉字')
  expect(tableText(commands, [])).toContain('这一段没有正文。')
  const exam = tableText(commands, { exam: { active: true } })
  expect(exam).toContain('这本在对照考试里，正文不给。')
  expect(exam).not.toContain('这一段没有正文。')
  expect(tableText({ ...commands, command: {
    ...commands.command, table: { columns: [], rows: () => [], empty: () => '无记录' },
  } }, null)).toBe('无记录\n')
})

it('shows available reads and unavailable changes for each account context', () => {
  const abilities = [
    { name: 'scripts.list', kind: 'read' as const, title: '剧本列表', summary: '查剧本', available: true },
    { name: 'scripts.release', kind: 'change' as const, title: '释放剧本', summary: '释放', available: false },
    { name: 'scripts.take', kind: 'change' as const, title: '领取剧本', summary: '领取', available: false, reason: '只限 管理员' },
  ]
  const account = { id: '1', name: '小林\t', role: 'member' as const }
  expect(abilitiesText({ abilities, me: account })).toContain('小林 （员工）')
  const outside = abilitiesText({ abilities })
  expect(outside).toContain('只能读选题和剧本库的只读数据')
  expect(outside).toMatch(/scripts\.list +读 +能 +剧本列表/u)
  expect(outside).toMatch(/scripts\.release +改 +不能 +释放剧本/u)
  expect(outside).toMatch(/scripts\.take +改 +只限 管理员 +领取剧本/u)
  expect(whoamiText(account, 'https://muse.example')).toContain('员工')
  expect(whoamiText({ ...account, role: 'reviewer' }, 'https://muse.example')).toContain('reviewer')
})

it('retains switches, replaces old cursors and quotes shell words that contain spaces', () => {
  const commands = tableCommand(['script', '42', '--from', '1', '--count', '10'])
  expect(commandLine(commands, { from: '11' })).toBe('muse script 42 --count 10 --from 11')
  const scripts = tableCommand(['scripts', '--mine', '--q', '海边 邮局'])
  expect(commandLine(scripts, { page: '2' })).toBe('muse scripts --mine --q "海边 邮局" --page 2')
  expect(commandLine(scripts, { q: '费用 $10 "甲"' })).toBe('muse scripts --mine --q "费用 \\$10 \\"甲\\""')
})

it('shows required and optional positionals, command switches and deferred date options', () => {
  expect(helpText(['script'])).toContain('muse script <编号>')
  expect(helpText(['usage'])).toContain('muse usage [人名]')
  expect(helpText(['scripts'])).toMatch(/--mine +/u)
  const rank = helpText(['rank'])
  expect(rank).toMatch(/--last <值> +.*（\*）/u)
  expect(rank).toMatch(/--from <值> +.*（\*）/u)
  expect(rank).toContain('（*）要等')
  expect(helpText(['unknown'])).toBe(helpText())
})
