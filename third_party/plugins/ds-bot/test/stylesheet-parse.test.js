// Owner 12-01: Settings' sub-tabs (Bot / 群聊 / 定时任务 and the rest) drew as plain grey buttons. Two lines of a
// comment had lost their /* */ in the 0.4.2 style merge; its apostrophe opened a string that ran to the end of the
// line, so a parenthesis stayed open and the browser dropped every rule after it until the bracket closed, .bt-anchor
// among them. Every stylesheet the client ships is read the way a CSS tokenizer reads it: each string closes on its
// own line, and every bracket closes in order.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const CLIENT = join(dirname(dirname(fileURLToPath(import.meta.url))), 'src', 'client')

// The CSS template constants of one source file, with each `${…}` replaced by a neutral token.
function stylesheetsOf(source) {
  const sheets = []
  for (const match of source.matchAll(/const (\w*CSS\w*) = `/g)) {
    let at = match.index + match[0].length
    let text = ''
    while (at < source.length && source[at] !== '`') {
      if (source[at] === '\\') { text += source.slice(at, at + 2); at += 2; continue }
      if (source[at] === '$' && source[at + 1] === '{') {
        let depth = 1
        at += 2
        while (at < source.length && depth > 0) {
          if (source[at] === '{') depth += 1
          else if (source[at] === '}') depth -= 1
          at += 1
        }
        text += 'x'
        continue
      }
      text += source[at]
      at += 1
    }
    sheets.push({ name: match[1], text })
  }
  return sheets
}

// The first place a CSS tokenizer would not read cleanly, or undefined.
export function cssProblem(css) {
  const pairs = { ')': '(', ']': '[', '}': '{' }
  const stack = []
  let line = 1
  for (let at = 0; at < css.length; at += 1) {
    const ch = css[at]
    if (ch === '\n') { line += 1; continue }
    if (ch === '/' && css[at + 1] === '*') {
      const end = css.indexOf('*/', at + 2)
      if (end === -1) return `line ${line}: a comment is never closed`
      line += css.slice(at, end).split('\n').length - 1
      at = end + 1
      continue
    }
    if (ch === '\\') { at += 1; continue }
    if (ch === '"' || ch === "'") {
      let end = at + 1
      while (end < css.length && css[end] !== ch && css[end] !== '\n') end += css[end] === '\\' ? 2 : 1
      if (css[end] !== ch) return `line ${line}: a string opened here runs to the end of the line: ${JSON.stringify(css.slice(Math.max(0, at - 40), at + 40))}`
      at = end
      continue
    }
    if (ch === '(' || ch === '[' || ch === '{') stack.push({ ch, line })
    else if (ch in pairs) {
      const open = stack.pop()
      if (open?.ch !== pairs[ch]) return `line ${line}: '${ch}' closes ${open ? `'${open.ch}' from line ${open.line}` : 'nothing'}`
    }
  }
  return stack.length === 0 ? undefined : `'${stack.at(-1).ch}' from line ${stack.at(-1).line} is never closed`
}

test('every stylesheet of the client reads cleanly: strings close on their line and brackets close in order', () => {
  let checked = 0
  for (const file of readdirSync(CLIENT).filter(name => name.endsWith('.js'))) {
    for (const { name, text } of stylesheetsOf(readFileSync(join(CLIENT, file), 'utf8'))) {
      checked += 1
      assert.equal(cssProblem(text), undefined, `${file} ${name}`)
    }
  }
  assert.ok(checked > 10, `found ${checked} stylesheets`)
})

// The 0.4.2 merge kept Muse's older list of installed sheets, so the Appearance, Providers, Shortcuts and Agent preset
// styles were bundled but never put on the page.
test('every stylesheet a client module exports is installed by another module', () => {
  const files = readdirSync(CLIENT).filter(name => name.endsWith('.js'))
  const sources = new Map(files.map(file => [file, readFileSync(join(CLIENT, file), 'utf8')]))
  const unused = []
  for (const [file, source] of sources) {
    for (const [, name] of source.matchAll(/export const (\w*_CSS) = `/g)) {
      const used = [...sources].some(([other, text]) => other !== file && new RegExp(`\\b${name}\\b`).test(text))
      if (!used) unused.push(`${file} ${name}`)
    }
  }
  assert.deepEqual(unused, [])
})

test('the check catches comment text left outside its comment', () => {
  assert.equal(cssProblem('.a{color:red}\n.b{color:blue}'), undefined)
  assert.match(cssProblem(".a{color:red}\n   its top row (either the drawer's own row) is\n.b{color:blue}"), /runs to the end of the line/)
  assert.match(cssProblem('.a{transform:rotate(1deg}'), /closes '\('/)
  assert.match(cssProblem('/* open'), /never closed/)
})
