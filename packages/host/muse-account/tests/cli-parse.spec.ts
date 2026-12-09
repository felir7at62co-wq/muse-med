/** Global options and command arguments are parsed before any console request. */
import { expect, it, vi } from 'vitest'
import type { MuseCliCommand } from '../src/cli/commands.ts'
import { parseMuseCli } from '../src/cli/parse.ts'

vi.mock('../src/cli/commands.ts', async (original) => {
  const all = await original<typeof import('../src/cli/commands.ts')>()
  const raw: MuseCliCommand = {
    words: ['raw'], sidebar: '记录', summary: '按名称查询记录', examples: [],
    positional: { name: '名称', arg: 'name', required: true, help: '查询名称' }, flags: [],
    ability: () => 'records.lookup', table: { rows: () => [], columns: [], empty: () => '暂无记录' },
  }
  return { ...all, MUSE_CLI_COMMANDS: [...all.MUSE_CLI_COMMANDS, raw] }
})

const parse = (argv: readonly string[]) => parseMuseCli(argv, { today: '2026-12-08' })

it('consumes global flags in either position and reads both session path forms', () => {
  expect(parse(['--session', 'account.json', 'whoami', '--json'])).toEqual({
    globals: { session: 'account.json', json: true }, request: { kind: 'whoami' },
  })
  expect(parse(['--session=session.json', 'abilities'])).toEqual({
    globals: { session: 'session.json', json: false }, request: { kind: 'abilities' },
  })
})

it('reads switches with and without converters and preserves a raw positional argument', () => {
  expect(parse(['scripts', '--mine', '--free', '--q', '便利店']).request).toMatchObject({
    kind: 'read', ability: 'scripts.list', args: { mine: true, who: 'free', q: '便利店' },
  })
  expect(parse(['raw', '两家便利店']).request).toMatchObject({ kind: 'read', ability: 'records.lookup', args: { name: '两家便利店' } })
})

it.each([
  { argv: ['--session'], message: '--session 后面要跟登录文件的路径' },
  { argv: ['--session=', 'whoami'], message: '--session 后面要跟登录文件的路径' },
  { argv: ['abilities', 'x'], message: '不带参数' },
  { argv: ['do'], message: 'do 后面先写能力名' },
  { argv: ['do', 'invalid'], message: 'do 后面先写能力名' },
  { argv: ['do', 'records.list', 'page'], message: '参数写成 键=值' },
  { argv: ['do', 'records.list', 'page=1', 'page=2'], message: 'page 写了两次' },
  { argv: ['rank', '意外参数'], message: '不认「意外参数」' },
  { argv: ['raw', '甲', '乙'], message: '不认「乙」' },
  { argv: ['raw', '甲', '--unused'], message: '它不带参数' },
  { argv: ['scripts', '--mine=1'], message: '--mine 后面不跟值' },
  { argv: ['scripts', '--mine', '--mine'], message: '--mine 写了两次' },
  { argv: ['scripts', '--q'], message: '--q 后面要跟一个值' },
  { argv: ['scripts', '--q', '--mine'], message: '--q 后面要跟一个值' },
])('refuses $argv before sending a request', ({ argv, message }) => {
  expect(() => parse(argv)).toThrow(message)
})
