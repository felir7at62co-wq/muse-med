/**
 * Shared exit-status parse contract: the inverse of the `[exit code: N]` /
 * `[killed by signal: X]` markers `dsh-tool-bash` and `dsh-tool-pwsh` append.
 * Both tools' presenter suites round-trip their own renderers through this
 * parse; this spec pins the parse's own edges (marker-like output, body
 * slicing) once, at the seam that owns it.
 */

import { describe, expect, it } from 'vitest'
import { describeShellCall, parseExitStatus } from '../src/render.ts'

describe('parseExitStatus', () => {
  it('recovers a clean exit 0 with the body verbatim when no marker is present', () => {
    expect(parseExitStatus('hi\n\n')).toEqual({ body: 'hi\n\n', exitCode: 0 })
    expect(parseExitStatus('')).toEqual({ body: '', exitCode: 0 })
  })

  it('recovers a non-zero exit and strips only its marker from the body', () => {
    expect(parseExitStatus('oops\n[exit code: 3]')).toEqual({ body: 'oops', exitCode: 3 })
    // The marker needs the leading newline and the end of the string, so a
    // clean result whose output merely ENDS in marker-like text is not read
    // as a failure and the text stays in the body.
    expect(parseExitStatus('[exit code: 5]')).toEqual({ body: '[exit code: 5]', exitCode: 0 })
  })

  it('recovers a signal kill ahead of any non-zero exit marker', () => {
    expect(parseExitStatus('gone\n[killed by signal: SIGKILL]')).toEqual({ body: 'gone', signal: 'SIGKILL' })
    // A fake signal marker with no leading newline is output, not a kill.
    expect(parseExitStatus('[killed by signal: SIGKILL]')).toEqual({ body: '[killed by signal: SIGKILL]', exitCode: 0 })
  })

  it('keeps markers no pill shows (timeout) in the body', () => {
    expect(parseExitStatus('slow\n[timed out after 100ms]\n[exit code: 143]'))
      .toEqual({ body: 'slow\n[timed out after 100ms]', exitCode: 143 })
  })
})

describe('describeShellCall', () => {
  it('keeps the description the model gave, trimmed', () => {
    expect(describeShellCall({ command: 'ls', description: '  List files  ' })).toBe('List files')
  })

  it.each([undefined, '', '   '])('derives the description from the command when it is %j', (description) => {
    expect(describeShellCall({ command: 'git status', description })).toBe('git status')
    expect(describeShellCall({ command: 'git status' })).toBe('git status')
  })

  it('uses the first non-empty line of the command with its whitespace collapsed', () => {
    expect(describeShellCall({ command: '\n\n  cd   /tmp  &&\tls\n  rm -rf x' })).toBe('cd /tmp && ls')
    expect(describeShellCall({ command: 'echo a\r\necho b' })).toBe('echo a')
  })

  it('cuts a long first line at 60 characters with an ellipsis, without splitting a character', () => {
    const long = `echo ${'x'.repeat(100)}`
    const derived = describeShellCall({ command: long })
    expect(Array.from(derived)).toHaveLength(60)
    expect(derived.endsWith('…')).toBe(true)
    expect(derived.startsWith('echo xxx')).toBe(true)
    const emoji = describeShellCall({ command: `echo ${'😀'.repeat(80)}` })
    expect(Array.from(emoji)).toHaveLength(60)
    expect(emoji).not.toMatch(/[\uD800-\uDBFF]$/u)
    expect(describeShellCall({ command: 'x'.repeat(60) })).toBe('x'.repeat(60))
  })

  it('answers an empty string only for an empty command', () => {
    expect(describeShellCall({ command: '  \n ' })).toBe('')
  })
})
