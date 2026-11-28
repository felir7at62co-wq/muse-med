// Muse: one file of a conversation's working folder, read for the Bot panel's file tab
// (endpoint `files-read`). The reply mirrors the `workspace-read` reply of DS Bot 0.4's
// workspace panel: `{ kind, name, path, size, … }`, where `kind` is `markdown`, `code` or
// `text` (with `text` and `truncated`), `image` (with `mime` and `base64`), `docx` (with
// `blocks` and `truncated`), `preview` (a document the panel leaves to DSH's full preview),
// `office-unavailable` (a Word file that could not be read here), `too-large` (with
// `maxBytes`), `binary`, or `moved` (the working folder is no longer the one the file was
// opened in, so nothing was read).
//
// Any part of the conversation reads its working folder (`rt.partFolder`), so a tab opened
// before the conversation moved on to a new part still reads. A read stays inside the working folder: the path is relative and names no hidden entry,
// its real path lies inside the folder's real path, and the file opened is the one that
// path still leads to afterwards, so a link swapped in meanwhile cannot lead outside.
// Word files are read by DS Bot's Office CLI (`office.js docx read`, the reader the Bots
// use) in a child process, from a private copy of the bytes read here.
import { spawn } from 'node:child_process'
import { constants, existsSync } from 'node:fs'
import { mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isSea } from 'node:sea'
import { within } from './folders.js'
import { cliPath } from './office-skills.js'

const MAX_TEXT_BYTES = 512 * 1024
const MAX_IMAGE_BYTES = 8 * 1024 * 1024
const MAX_DOCX_BYTES = 16 * 1024 * 1024
// What the members of a Word file may unpack to, as its ZIP directory declares them.
const MAX_DOCX_UNPACKED_BYTES = 64 * 1024 * 1024
const MAX_DOCX_OUTPUT_BYTES = 16 * 1024 * 1024
// The text a Word file's blocks carry back to the panel; the rest is left out.
const MAX_DOCX_TEXT = 1_000_000
const DOCX_TIMEOUT_MS = 20_000

const MARKDOWN = new Set(['.md', '.mdx', '.markdown'])
const CODE = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json', '.jsonl', '.yml', '.yaml', '.toml', '.xml', '.html', '.htm', '.css', '.scss', '.py', '.sh', '.bash', '.zsh', '.ps1', '.sql', '.go', '.rs', '.java', '.kt', '.swift', '.c', '.h', '.cpp', '.hpp', '.cs', '.rb', '.php', '.lua', '.ini', '.conf', '.csv', '.tsv', '.log', '.srt', '.vtt'])
const IMAGES = new Map([
  ['.png', 'image/png'], ['.jpg', 'image/jpeg'], ['.jpeg', 'image/jpeg'], ['.gif', 'image/gif'],
  ['.webp', 'image/webp'], ['.bmp', 'image/bmp'], ['.ico', 'image/x-icon'], ['.svg', 'image/svg+xml'],
])
// Documents DSH's own file preview renders and the panel does not.
const PREVIEW = new Set(['.pdf', '.doc', '.ppt', '.pptx', '.xls', '.xlsx', '.xlsm', '.mp4', '.m4v', '.webm', '.mov'])

const coded = (message, code) => Object.assign(new Error(message), { code })
const posix = path => path.split(sep).join('/')

// The file at `path` inside `root`, opened for reading, after the checks above.
async function openInside(root, path) {
  const target = resolve(root, path)
  const real = await realpath(target).catch(() => undefined)
  if (real === undefined) throw coded('That file is not there anymore', 'bot/not-found')
  if (real === root || !within(real, root)) throw coded('That file is outside the working folder', 'bot/invalid')
  const before = await stat(real)
  if (!before.isFile()) throw coded('That is not a file', 'bot/invalid')
  // O_NONBLOCK: a pipe swapped in after the check must not hold the open.
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  let handle
  try {
    handle = await open(real, flags)
  } catch (error) {
    if (error?.code === 'ENOENT') throw coded('That file is not there anymore', 'bot/not-found')
    if (error?.code === 'ELOOP') throw coded('That file changed while it was being opened', 'bot/invalid')
    if (error?.code === 'EACCES' || error?.code === 'EPERM') throw coded('That file cannot be opened', 'bot/refused')
    throw error
  }
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isFile()) throw coded('That is not a file', 'bot/invalid')
    const again = await realpath(target).catch(() => undefined)
    const now = again === undefined ? undefined : await stat(again, { bigint: true }).catch(() => undefined)
    if (now === undefined || !within(again, root) || now.dev !== info.dev || now.ino !== info.ino) {
      throw coded('That file changed while it was being opened', 'bot/invalid')
    }
    return { handle, size: Number(info.size), real }
  } catch (error) {
    await handle.close()
    throw error
  }
}

// Up to `limit` bytes from the start of an open file of `size` bytes, and whether more may
// follow them (the file was longer than `limit`, or grew since its size was read).
async function readStart(handle, limit, size) {
  const buffer = Buffer.alloc(Math.min(limit, size) + 1)
  let length = 0
  while (length < buffer.length) {
    const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length)
    if (bytesRead === 0) break
    length += bytesRead
  }
  return { bytes: buffer.subarray(0, Math.min(length, limit)), more: length === buffer.length }
}

// The total size the members of a ZIP declare in its central directory, read without
// unpacking any; undefined for what is not a ZIP the Office CLI reads (zip64 included).
export function declaredUnpackedSize(buffer) {
  for (let at = buffer.length - 22; at >= Math.max(0, buffer.length - 22 - 65_535); at -= 1) {
    if (buffer.readUInt32LE(at) !== 0x06054b50) continue
    const count = buffer.readUInt16LE(at + 10)
    let entry = buffer.readUInt32LE(at + 16)
    let total = 0
    for (let index = 0; index < count; index += 1) {
      if (entry + 46 > buffer.length || buffer.readUInt32LE(entry) !== 0x02014b50) return undefined
      const size = buffer.readUInt32LE(entry + 24)
      if (size === 0xffffffff) return undefined
      total += size
      entry += 46 + buffer.readUInt16LE(entry + 28) + buffer.readUInt16LE(entry + 30) + buffer.readUInt16LE(entry + 32)
    }
    return total
  }
  return undefined
}

// The Node that runs the Office CLI: the app's Office payload when it shipped, else this
// process's own executable (Electron runs it as Node with ELECTRON_RUN_AS_NODE); none in a
// single executable application, which cannot run another script.
function officeRunner(env = process.env) {
  const bundled = env.DS_BOT_OFFICE_NODE
  if (bundled !== undefined && existsSync(bundled)) return bundled
  return isSea() ? undefined : process.execPath
}

// The child gets no environment of the host's but what Node needs to start.
const childEnv = () => ({
  ELECTRON_RUN_AS_NODE: '1',
  ...(process.platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
})

// The paragraphs and tables of a Word file, as `office.js docx read` gives them, or
// undefined when the CLI cannot run here, fails, runs too long or answers too much. Its
// output goes to a file: a pipe could lose the end of a long answer when the CLI exits.
export async function readDocxBlocks(bytes, { runner = officeRunner(), cli = cliPath(), timeoutMs = DOCX_TIMEOUT_MS } = {}) {
  if (runner === undefined) return undefined
  const dir = await mkdtemp(join(tmpdir(), 'ds-bot-docx-'))
  try {
    const input = join(dir, 'file.docx')
    const output = join(dir, 'read.json')
    await writeFile(input, bytes, { mode: 0o600 })
    const out = await open(output, 'w', 0o600)
    let code
    try {
      code = await new Promise((done, failed) => {
        const child = spawn(runner, [cli, 'docx', 'read', input, '--json'], {
          stdio: ['ignore', out.fd, 'ignore'], env: childEnv(), windowsHide: true, timeout: timeoutMs, killSignal: 'SIGKILL',
        })
        child.once('error', failed)
        child.once('close', done)
      })
    } catch {
      // The runner could not start (gone, or not executable): the panel offers the full preview.
      return undefined
    } finally {
      await out.close()
    }
    if (code !== 0 || (await stat(output)).size > MAX_DOCX_OUTPUT_BYTES) return undefined
    let answer
    try {
      answer = JSON.parse(await readFile(output, 'utf8'))
    } catch {
      // A cut or malformed answer reads as a failed run.
      return undefined
    }
    return answer?.ok === true && Array.isArray(answer.data?.blocks) ? answer.data.blocks : undefined
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// The blocks the panel draws: paragraphs with their style, tables as rows of cells, within
// MAX_DOCX_TEXT characters in all; a block past the budget is cut where it runs out.
export function panelBlocks(blocks) {
  const out = []
  let left = MAX_DOCX_TEXT
  let truncated = false
  // The part of `value` the budget still takes, never half of a surrogate pair.
  const take = (value) => {
    const text = String(value ?? '')
    if (text.length <= left) {
      left -= text.length
      return text
    }
    truncated = true
    const cut = text.slice(0, Math.max(left, 0))
    left = 0
    return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
  }
  for (const block of blocks) {
    if (left <= 0) return { blocks: out, truncated: true }
    if (block?.type === 'paragraph') {
      out.push({ type: 'paragraph', text: take(block.text), ...(typeof block.style === 'string' ? { style: block.style } : {}) })
    } else if (block?.type === 'table' && Array.isArray(block.rows)) {
      const rows = block.rows.map(row => (Array.isArray(row) ? row : []).map(cell => ({
        text: take(cell?.text),
        ...(Number.isInteger(cell?.gridSpan) && cell.gridSpan > 1 ? { span: cell.gridSpan } : {}),
        ...(cell?.vMerge === 'continue' ? { merged: true } : {}),
      })))
      out.push({ type: 'table', rows })
    }
  }
  return { blocks: out, truncated }
}

/**
 * Reads one file of a Bot conversation's working folder for the panel.
 * @param {object} rt the DS Bot runtime
 * @param {string} sessionId any part of a Bot or group conversation
 * @param {unknown} path the file's path inside the working folder, `/`-separated
 * @param {unknown} expectedRoot the folder's real path when the file was opened (`files-list`'s
 *   `root`); a different folder answers `moved` without reading
 * @returns {Promise<object>} the reply described at the top of this module
 */
export async function readWorkFile(rt, sessionId, path, expectedRoot) {
  const wanted = typeof path === 'string' ? path : ''
  const parts = wanted.split(/[\\/]/)
  if (wanted === '' || wanted.includes('\0') || isAbsolute(wanted) || /^[A-Za-z]:/.test(wanted) || parts.some(part => part.startsWith('.'))) {
    throw coded('That file is outside the working folder', 'bot/invalid')
  }
  const root = await rt.partFolder(sessionId)
  if (typeof expectedRoot === 'string' && expectedRoot !== root) return { kind: 'moved', name: basename(wanted), path: parts.join('/') }
  const { handle, size, real } = await openInside(root, wanted)
  try {
    // Folders that hold DSH's data stay closed even where a working folder contains them.
    if (await rt.inData(real)) throw coded('That file is outside the working folder', 'bot/invalid')
    const name = basename(wanted)
    const ext = extname(name).toLowerCase()
    const head = { name, path: posix(relative(root, resolve(root, wanted))), size }
    if (ext === '.docx') {
      if (size > MAX_DOCX_BYTES) return { kind: 'too-large', ...head, maxBytes: MAX_DOCX_BYTES }
      const { bytes } = await readStart(handle, MAX_DOCX_BYTES, size)
      const unpacked = declaredUnpackedSize(bytes)
      if (unpacked === undefined) return { kind: 'office-unavailable', ...head }
      if (unpacked > MAX_DOCX_UNPACKED_BYTES) return { kind: 'too-large', ...head, maxBytes: MAX_DOCX_BYTES }
      const read = await readDocxBlocks(bytes)
      return read === undefined ? { kind: 'office-unavailable', ...head } : { kind: 'docx', ...head, ...panelBlocks(read) }
    }
    if (IMAGES.has(ext)) {
      if (size > MAX_IMAGE_BYTES) return { kind: 'too-large', ...head, maxBytes: MAX_IMAGE_BYTES }
      const { bytes, more } = await readStart(handle, MAX_IMAGE_BYTES, size)
      if (more) return { kind: 'too-large', ...head, maxBytes: MAX_IMAGE_BYTES }
      return { kind: 'image', ...head, mime: IMAGES.get(ext), base64: bytes.toString('base64') }
    }
    if (PREVIEW.has(ext)) return { kind: 'preview', ...head }
    const { bytes, more } = await readStart(handle, MAX_TEXT_BYTES, size)
    if (bytes.includes(0)) return { kind: 'binary', ...head }
    // A cut inside a character leaves a replacement mark at the end; it goes.
    let text = bytes.toString('utf8').replace(/^\uFEFF/, '')
    if (more) text = text.replace(/\uFFFD$/, '')
    return { kind: MARKDOWN.has(ext) ? 'markdown' : CODE.has(ext) ? 'code' : 'text', ...head, text, truncated: more }
  } finally {
    await handle.close()
  }
}
