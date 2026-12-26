/** Muse command selection before a Host, login or input stream is opened. */
import { describe, expect, it } from 'vitest'
import { parseMuseArgs } from '../src/muse-arguments.ts'

const cwd = '/work/当前项目'
const model = 'studio/writer'
const sessionId = 'saved-session'
const parse = (...args: string[]) => parseMuseArgs(args, {}, cwd)

describe('Muse command dispatch', () => {
  it.each(['DSH_SESSION_ID', 'DSH_MUSE_TURN', 'DSH_MUSE_SOCKET', 'MUSE_CLI_TURN_ONLY'])(
    'leaves the turn-scoped console in charge whenever %s exists, including an empty value',
    (marker) => {
      for (const value of ['', '1']) {
        for (const args of [[], ['run', 'task'], ['-p', 'task', '--json'], ['resume', sessionId], ['help', 'queries']]) {
          expect(parseMuseArgs(args, { [marker]: value }, cwd)).toEqual({ kind: 'queries', args })
        }
      }
    },
  )

  it('forwards console commands and their login-file options in the original order', () => {
    for (const args of [
      ['rank', 'options', '--json'], ['数据榜'], ['script', '42'], ['tasks', '--mine'], ['usage', '--team'],
      ['--session', 'login.json', 'whoami'], ['--json', 'abilities'], ['do', 'example.read', 'q=value'],
      ['--version'], ['future-query', '--new-flag'],
    ]) {
      expect(parse(...args)).toEqual({ kind: 'queries', args })
    }
  })

  it('keeps targeted query help with the console and exposes its full catalog', () => {
    for (const args of [['rank', '--help'], ['help', '数据榜'], ['help', 'tasks', 'history'], ['--help', 'rank'], ['-h', 'usage']]) {
      expect(parse(...args)).toEqual({ kind: 'queries', args })
    }
    expect(parse('help', 'queries')).toEqual({ kind: 'queries', args: ['--help'] })
  })

  it('answers launcher and task help without interpreting the task', () => {
    for (const args of [['--help'], ['-h'], ['help', 'run'], ['run', '--help', 'task']]) {
      expect(parse(...args)).toEqual({ kind: 'help', json: false })
    }
    expect(parse('-p', 'task', '--help', '--json')).toEqual({ kind: 'help', json: true })
  })

  it('starts a terminal by default and resumes only the requested session', () => {
    expect(parse()).toEqual({ kind: 'interactive', cwd })
    expect(parse('--cwd=./two words', '--model', model)).toEqual({ kind: 'interactive', cwd: './two words', model })
    expect(parse('resume', sessionId, '--model=' + model)).toEqual({ kind: 'interactive', cwd, sessionId, model })
  })

  it('keeps diagnostics and offline replay separate from Agent work', () => {
    expect(parse('doctor', '--json')).toEqual({ kind: 'doctor', cwd, json: true })
    for (const kind of ['models', 'tools', 'skills', 'mcp']) {
      expect(parse(kind, 'list', '--cwd', '.', '--json')).toEqual({ kind, cwd: '.', json: true })
    }
    expect(parse('test', 'replay')).toEqual({ kind: 'replay', cwd, json: false })
  })
})

describe('Muse script input and output', () => {
  it('preserves task text, directory, model and exact session across print aliases', () => {
    const task = '   第一行\n第二行  '
    const expected = { kind: 'run', task, cwd: './项目 1', model, sessionId, json: true, jsonl: false }
    expect(parse('run', task, '--session', sessionId, '--model', model, '--cwd', './项目 1', '--json')).toEqual(expected)
    for (const alias of ['-p', '--print']) {
      expect(parse(alias, '--session-id=' + sessionId, task, '--model=' + model, '--cwd=./项目 1', '--output-format', 'json'))
        .toEqual(expected)
    }
  })

  it('reads stdin only for an omitted task or a lone dash', () => {
    const request = { kind: 'run', task: undefined, cwd, json: false, jsonl: true }
    expect(parse('run', '--jsonl')).toMatchObject(request)
    expect(parse('-p', '-', '--output-format=stream-json')).toMatchObject(request)
    expect(parse('run', '', '--output-format', 'text')).toMatchObject({ kind: 'run', task: '', json: false, jsonl: false })
  })

  it('treats text after the option terminator as literal input even on a usage error', () => {
    expect(parse('run', '--', '--json')).toMatchObject({ kind: 'run', task: '--json', json: false, jsonl: false })
    expect(parse('run', '--', 'extra', '--jsonl')).toMatchObject({ kind: 'invalid', json: false, jsonl: false })
  })

  it('retains the requested error format and keeps unknown values out of diagnostics', () => {
    for (const format of [['--json'], ['--output-format=json'], ['--output-format', 'json']]) {
      const result = parse('-p', '--private-argument', ...format)
      expect(result).toMatchObject({ kind: 'invalid', json: true, jsonl: false })
      expect(JSON.stringify(result)).not.toContain('private-argument')
    }
    for (const format of [['--jsonl'], ['--output-format=stream-json'], ['--output-format', 'stream-json']]) {
      expect(parse('run', ...format, '--model')).toMatchObject({ kind: 'invalid', json: false, jsonl: true })
    }
  })

  it('rejects conflicting choices, missing values and malformed selectors before execution', () => {
    for (const args of [
      ['--session', sessionId, '--session-id', sessionId], ['--model', model, '--model', model],
      ['--json', '--jsonl'], ['--json', '--output-format=json'], ['--output-format', 'yaml'],
      ['--cwd'], ['--cwd=  '], ['--model=bad\nmodel'], ['--session='], ['--session-id', 'bad\tvalue'],
    ]) {
      expect(parse('run', 'task', ...args), args.join(' ')).toMatchObject({ kind: 'invalid' })
    }
  })

  it('refuses incompatible options and extra operands on commands that do not take tasks', () => {
    for (const args of [
      ['resume'], ['resume', '  '], ['resume', 'x', 'y'], ['resume', sessionId, '--json'],
      ['--cwd', '.', 'task'], ['doctor', '--model', model], ['doctor', '--session', sessionId],
      ['tools', 'list', '--jsonl'], ['skills'], ['mcp', 'list', 'extra'], ['test', 'replay', '--cwd', '.'],
    ]) {
      expect(parse(...args), args.join(' ')).toMatchObject({ kind: 'invalid' })
    }
  })
})
