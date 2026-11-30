// Muse: transcription progress (feedback a36e28b1, 01d2b33d). `drama_progress` lists, for each drama folder under a
// directory, which episodes have their source video (in 原片/, or moved to TOS as `原片-已移到TOS.json` records), a raw
// speech result (transcript/raw/), a script (episodes/第N集.md), a Word file (final/第N集.docx) and a review note
// (qa/第N集-待核.md), and the backlog: episodes with a raw result and no script, per drama and for the whole team.
// It only lists folders, reads file sizes and reads the few bytes each judgement needs; it never writes, deletes or
// reaches TOS. A file that disappears between the listing and its read (another process moved it) is skipped and
// reported under `scan_changes`, apart from damaged files and read errors, so one moved file neither fails the scan
// nor reads as a damaged folder.
import * as nodeFs from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { episodeText } from './releases.js'
import { output } from './tools.js'

export const PROGRESS_TOOL = 'drama_progress'
/** The record the TOS move leaves in a drama folder for the source videos it moved. */
export const TOS_RECORD = '原片-已移到TOS.json'
// A folder holding any of these is a drama folder.
const DRAMA_MARKS = new Set(['原片', TOS_RECORD, 'episodes', 'transcript', 'final'])
// Drama folders are looked for this many levels below the directory (team folder → 转写生产 → drama).
const DISCOVER_DEPTH = 2
const DRAMAS_MAX = 200
const LIST_MAX = 100
const RESULT_MAX = 200_000
const READ_MAX = 4 * 1024 * 1024
const HONGGUO_ID = /(?<!\d)\d{19}(?!\d)/u
const SOURCE = /^(\d{1,4})\.(?:mp4|mov|m4v|mkv|webm|ts|flv)$/iu
const RAW = /^(\d{1,4})-v\d+\.json$/iu
const SCRIPT = /^第(\d{1,4})集\.md$/u
const WORD = /^第(\d{1,4})集\.docx$/u
const QA = /^第(\d{1,4})集-待核\.md$/u
// A scene heading such as `3-1 夜 内 客厅`, the same rule the transcription desk applies.
const SCENE = /^\s*#*\s*\d+\s*-\s*\d+\s+\S/u
const SCRIPT_CHARS_MIN = 30
const BEIJING_MS = 8 * 3600_000

/** The fixed counting rules, returned with every result so every reader counts the same way. */
export const BASIS = Object.freeze({
  source: '原片/NNNN.mp4 在本地算本地；不在本地但 原片-已移到TOS.json 记着这一集算「在 TOS」，不算缺；清单记着移之前就缺的算缺。',
  raw: 'transcript/raw/ 下有本集任意一版语音识别结果 NNNN-vK.json 能解析算有（srt、txt 不单独计）；所有版本都为空或解析不了算损坏。',
  script: 'episodes/第N集.md 不少于 30 字且有场次标题（如 3-1 夜 内 客厅）算有；文件在但不达标算损坏。和工作台 drama_status 同一判法。',
  word: 'final/第N集.docx 以 PK 开头算有；不是算损坏。',
  qa: 'qa/第N集-待核.md 在就算有。',
  total: '总集数取本地原片和 TOS 清单里最大的集号；都没有时取所有文件里最大的集号，并标 total_inferred。',
  backlog: '积压 = 有 raw、没有正文的集数；team.backlog 是所有列出的剧之和。',
  scan_changes: '列出目录之后、读取之前不见了的文件（被别的进程移走），跳过不计，不算缺也不算损坏。',
})

/**
 * Episodes a TOS move record says were moved, and the ones it says were missing before the move.
 * The record has `files[]`, each with `name` (`0001.mp4`, the episode number) and `key` (the TOS object key), and on
 * dramas whose videos were gone before the move, `missing_before_move.episodes` (episode numbers).
 * @param {unknown} record The parsed `原片-已移到TOS.json`.
 * @returns {{ moved: Set<number>, missing: Set<number>, workId?: string } | undefined} Episode numbers and the
 *   record's `work_id`, or undefined when the record has no `files` list.
 */
export function tosEpisodes(record) {
  if (record === null || typeof record !== 'object' || !Array.isArray(record.files)) return undefined
  const moved = new Set(), missing = new Set()
  for (const file of record.files) {
    const name = typeof file?.name === 'string' ? file.name : typeof file?.key === 'string' ? basename(file.key) : ''
    const match = SOURCE.exec(name)
    if (match !== null) moved.add(Number(match[1]))
  }
  const before = record.missing_before_move?.episodes
  for (const number of Array.isArray(before) ? before : []) {
    if (Number.isInteger(number) && number > 0) missing.add(number)
  }
  for (const number of missing) moved.delete(number)
  return { moved, missing, ...(typeof record.work_id === 'string' ? { workId: record.work_id } : {}) }
}

/**
 * The time a scan was taken, in Beijing time.
 * @param {number} ms Epoch milliseconds.
 * @returns {string} Such as `2026-11-30T10:00:00+08:00`.
 */
export function beijingTime(ms) {
  return new Date(ms + BEIJING_MS).toISOString().replace(/\.\d{3}Z$/u, '+08:00')
}

/**
 * Scan drama folders. Never throws for a file or folder: each failure is put on the scan's lists.
 * @param {string} root Absolute directory: a team folder, a folder of dramas, or one drama folder.
 * @param {{ drama?: string, episodes?: boolean, now: number, fs?: Pick<typeof nodeFs, 'readdir' | 'stat' | 'readFile' | 'open'> }} options
 *   Name filter, per-episode rows, sample time, and the filesystem reads (node:fs/promises by default).
 * @returns {Promise<object>} The result `drama_progress` returns.
 */
export async function scanProgress(root, { drama, episodes = false, now, fs = nodeFs }) {
  const scan = { changes: [], unreadable: [], damaged: [] }
  const shown = path => relative(root, path) || '.'
  // Run one filesystem read; a vanished entry goes on scan_changes, any other failure on unreadable.
  const attempt = async (path, read) => {
    try {
      return await read()
    } catch (error) {
      if (error?.code === 'ENOENT') scan.changes.push(shown(path))
      else scan.unreadable.push({ path: shown(path), code: error?.code ?? 'error', message: String(error?.message ?? error) })
      return undefined
    }
  }
  const list = path => attempt(path, () => fs.readdir(path, { withFileTypes: true }))
  const isDrama = entries => entries.some(entry => DRAMA_MARKS.has(entry.name))

  const top = await list(root)
  if (top === undefined) return { state: 'refused', reason: `读不了目录 ${root}：${scan.unreadable[0]?.code ?? '已不存在'}。` }
  const found = []
  const discover = async (dir, entries, depth) => {
    if (isDrama(entries)) {
      found.push({ dir, entries })
      return
    }
    if (depth >= DISCOVER_DEPTH) return
    for (const entry of entries.filter(item => item.isDirectory() && !item.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const path = join(dir, entry.name)
      const children = await list(path)
      if (children !== undefined) await discover(path, children, depth + 1)
    }
  }
  await discover(root, top, 0)
  const wanted = drama === undefined || !drama.trim() ? found : found.filter(item => basename(item.dir).includes(drama.trim()))

  const dramas = []
  for (const { dir, entries } of wanted.slice(0, DRAMAS_MAX)) dramas.push(await scanDrama(dir, entries, { attempt, list, shown, scan, episodes, fs }))
  const result = {
    state: 'done',
    sampled_at: beijingTime(now),
    directory: root,
    basis: BASIS,
    team: { dramas: dramas.length, backlog: dramas.reduce((sum, item) => sum + item.backlog, 0) },
    dramas,
    ...(wanted.length > DRAMAS_MAX ? { dramas_not_listed: wanted.length - DRAMAS_MAX } : {}),
    ...capped('scan_changes', scan.changes),
    ...capped('damaged', scan.damaged),
    ...capped('unreadable', scan.unreadable),
  }
  return fit(result)
}

const capped = (name, items) => (items.length === 0 ? {} : { [name]: items.slice(0, LIST_MAX), ...(items.length > LIST_MAX ? { [`${name}_not_listed`]: items.length - LIST_MAX } : {}) })

// Keep the result within RESULT_MAX characters: drop per-episode rows first, then dramas from the end.
function fit(result) {
  if (JSON.stringify(result).length <= RESULT_MAX) return result
  const lean = { ...result, dramas: result.dramas.map(({ episodes: _rows, ...rest }) => rest) }
  if (result.dramas.some(item => item.episodes !== undefined)) lean.note = '结果太长，逐集明细已省略；用 drama 参数只看一部剧可以拿到逐集明细。'
  while (lean.dramas.length > 1 && JSON.stringify(lean).length > RESULT_MAX) {
    lean.dramas = lean.dramas.slice(0, -1)
    lean.dramas_not_listed = (lean.dramas_not_listed ?? 0) + 1
  }
  return lean
}

async function scanDrama(dir, entries, { attempt, list, shown, scan, episodes, fs }) {
  const has = name => entries.some(entry => entry.name === name)
  const damaged = (path, reason) => scan.damaged.push({ path: shown(path), reason })
  // Numbered files of one subfolder; a subfolder the drama does not have is empty, not an error.
  const numbered = async (sub, pattern) => {
    const [first, second] = sub.split('/')
    if (!has(first)) return []
    if (second !== undefined) {
      const parent = await list(join(dir, first))
      if (!parent?.some(entry => entry.name === second)) return []
    }
    const path = join(dir, sub)
    const items = await list(path)
    if (items === undefined) return []
    return items.filter(item => item.isFile()).map(item => ({ match: pattern.exec(item.name), path: join(path, item.name) }))
      .filter(item => item.match !== null).map(item => ({ number: Number(item.match[1]), path: item.path }))
  }

  const local = new Set()
  for (const file of await numbered('原片', SOURCE)) {
    const info = await attempt(file.path, () => fs.stat(file.path))
    if (info === undefined) continue
    if (info.size > 0) local.add(file.number)
    else damaged(file.path, '原片文件是空的')
  }
  let tos = { moved: new Set(), missing: new Set() }
  if (has(TOS_RECORD)) {
    const path = join(dir, TOS_RECORD)
    const text = await attempt(path, () => readCapped(fs, path))
    if (text !== undefined) {
      let record
      try {
        record = JSON.parse(text)
      } catch (error) {
        // A record that does not parse is reported as damaged; its episodes then count as missing.
        damaged(path, `TOS 清单解析不了：${error?.message ?? error}`)
      }
      if (record !== undefined) {
        const read = tosEpisodes(record)
        if (read === undefined) damaged(path, 'TOS 清单里没有 files 列表')
        else tos = read
      }
    }
  }

  const raw = new Set()
  const rawFiles = await numbered('transcript/raw', RAW)
  for (const number of new Set(rawFiles.map(file => file.number))) {
    let fine = false
    const broken = []
    for (const file of rawFiles.filter(item => item.number === number)) {
      const info = await attempt(file.path, () => fs.stat(file.path))
      if (info === undefined) continue
      if (info.size === 0) { broken.push([file.path, '语音识别结果是空的']); continue }
      if (info.size > READ_MAX) { fine = true; continue }
      const text = await attempt(file.path, () => fs.readFile(file.path, 'utf8'))
      if (text === undefined) continue
      try {
        JSON.parse(text)
      } catch (error) {
        // An unparsable JSON result is damaged; another version of the same episode may still be fine.
        broken.push([file.path, `语音识别结果 json 解析不了：${error?.message ?? error}`])
        continue
      }
      fine = true
    }
    if (fine) raw.add(number)
    else for (const [path, reason] of broken) damaged(path, reason)
  }

  const script = new Set()
  for (const file of await numbered('episodes', SCRIPT)) {
    const info = await attempt(file.path, () => fs.stat(file.path))
    if (info === undefined) continue
    // A script larger than READ_MAX is not read and counts as written.
    if (info.size > READ_MAX) { script.add(file.number); continue }
    const text = await attempt(file.path, () => fs.readFile(file.path, 'utf8'))
    if (text === undefined) continue
    if (text.trim().length < SCRIPT_CHARS_MIN) damaged(file.path, `正文不到 ${SCRIPT_CHARS_MIN} 字`)
    else if (!text.split('\n').some(line => SCENE.test(line))) damaged(file.path, '正文里没有场次标题')
    else script.add(file.number)
  }

  const word = new Set()
  for (const file of await numbered('final', WORD)) {
    const head = await attempt(file.path, () => readHead(fs, file.path))
    if (head === undefined) continue
    if (head === 'PK') word.add(file.number)
    else damaged(file.path, 'Word 文件不是 docx（不以 PK 开头）')
  }

  const qa = new Set()
  for (const file of await numbered('qa', QA)) {
    if (await attempt(file.path, () => fs.stat(file.path)) !== undefined) qa.add(file.number)
  }

  const sourceTop = Math.max(0, ...local, ...tos.moved, ...tos.missing)
  const anyTop = Math.max(0, sourceTop, ...raw, ...script, ...word, ...qa)
  const total = sourceTop > 0 ? sourceTop : anyTop
  const all = Array.from({ length: total }, (_, index) => index + 1)
  const inTos = all.filter(n => !local.has(n) && tos.moved.has(n))
  const absent = set => all.filter(n => !set.has(n))
  const sourceMissing = all.filter(n => !local.has(n) && !tos.moved.has(n))
  const backlog = all.filter(n => raw.has(n) && !script.has(n))
  const counts = (set, missing = absent(set)) => ({ count: set.size, ...(missing.length === 0 ? {} : { missing: episodeText(missing) }) })
  const id = HONGGUO_ID.exec(basename(dir))?.[0] ?? tos.workId
  return {
    drama: basename(dir),
    path: shown(dir),
    ...(id === undefined ? {} : { hongguo_id: id }),
    episodes_total: total,
    ...(sourceTop === 0 && total > 0 ? { total_inferred: true } : {}),
    source: { local: local.size, in_tos: inTos.length, ...(sourceMissing.length === 0 ? {} : { missing: episodeText(sourceMissing) }) },
    raw: counts(raw),
    script: counts(script),
    word: counts(word),
    qa: counts(qa),
    backlog: backlog.length,
    ...(backlog.length === 0 ? {} : { backlog_episodes: episodeText(backlog) }),
    ...(episodes ? { episodes: all.map(n => ({ n, source: local.has(n) ? 'local' : tos.moved.has(n) ? 'tos' : 'missing', raw: raw.has(n), script: script.has(n), word: word.has(n), qa: qa.has(n) })) } : {}),
  }
}

async function readCapped(fs, path) {
  const info = await fs.stat(path)
  if (info.size > READ_MAX) throw Object.assign(new Error(`larger than ${READ_MAX} bytes`), { code: 'EFBIG' })
  return await fs.readFile(path, 'utf8')
}

async function readHead(fs, path) {
  const handle = await fs.open(path, 'r')
  try {
    const buffer = Buffer.alloc(2)
    const { bytesRead } = await handle.read(buffer, 0, 2, 0)
    return buffer.subarray(0, bytesRead).toString('latin1')
  } finally {
    await handle.close()
  }
}

/**
 * Offer `drama_progress` to every Bot.
 * @param {object} rt The DS Bot runtime.
 * @returns {void}
 */
export function install(rt) {
  const now = () => rt.progressNow?.() ?? Date.now()
  rt.teamTools.push(defineTool({
    name: PROGRESS_TOOL,
    description: 'Read-only progress of transcription dramas: for each drama folder under a directory (the team folder by default, or one drama folder), how many episodes have the source video (local in 原片/, or moved to TOS, which is not missing), a raw speech result (transcript/raw/), a script (episodes/第N集.md), a Word file (final/第N集.docx) and a review note (qa/第N集-待核.md), which episode numbers are missing, and the backlog (episodes with a raw result and no script) per drama and for the whole team. The result carries the sample time and the fixed counting rules. Files moved away during the scan are listed under scan_changes, apart from damaged files and read errors. Changes nothing.',
    parameters: {
      directory: { type: 'string', description: 'The team folder, a folder of dramas, or one drama folder; relative paths start at the working folder. Omitted, the team folder' },
      drama: { type: 'string', description: 'Only drama folders whose name contains this text, such as a title or a Hongguo id' },
      episodes: { type: 'boolean', description: 'true: add one row per episode to each drama' },
    },
    output,
    async execute(args, exec) {
      const cwd = exec.agent?.session?.header?.cwd
      const given = typeof args.directory === 'string' && args.directory.trim() ? args.directory.trim() : undefined
      if (given !== undefined && !isAbsolute(given) && cwd === undefined) {
        return JSON.stringify({ state: 'refused', reason: '这个对话没有工作文件夹，directory 要写完整路径。' })
      }
      const root = given === undefined ? rt.teamFolder?.() : isAbsolute(given) ? given : resolve(cwd, given)
      if (typeof root !== 'string') return JSON.stringify({ state: 'refused', reason: '没有团队文件夹，请用 directory 给出要看的目录。' })
      return JSON.stringify(await scanProgress(root, { drama: args.drama, episodes: args.episodes === true, now: now() }))
    },
  }))
}
