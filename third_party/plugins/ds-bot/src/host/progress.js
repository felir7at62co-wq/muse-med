// Muse: transcription progress (feedback a36e28b1, 01d2b33d, ab93c288). `drama_progress` lists, for each drama folder
// under a directory, which episodes have their source video (in 原片/, or moved to TOS as `原片-已移到TOS.json`
// records), a raw speech result (transcript/raw/), a script (episodes/第N集.md), a Word file (final/第N集.docx) and a
// review note (qa/第N集-待核.md), and the backlog: episodes with a raw result and no script, per drama and for the whole
// team. Each step also recognises the other names teams give these files (第N集 or 000N, per-episode subfolders, merged
// files such as 第1-5集.docx, download folders); an episode found only under such a name is `named_differently`, not
// missing, and every drama row and episode row says which name it matched.
// It only lists folders, reads file sizes and reads the few bytes each judgement needs; it never writes, deletes or
// reaches TOS. A file that disappears between the listing and its read (another process moved it) is skipped and
// reported under `scan_changes`, apart from damaged files and read errors, so one moved file neither fails the scan
// nor reads as a damaged folder.
import * as nodeFs from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { episodeText } from './releases.js'
import { output } from './tools.js'

export const PROGRESS_TOOL = 'drama_progress'
/** The record the TOS move leaves in a drama folder for the source videos it moved. */
export const TOS_RECORD = '原片-已移到TOS.json'
// A folder holding any of these is a drama folder.
const DRAMA_MARKS = new Set(['原片', '源片', TOS_RECORD, 'episodes', 'transcript', 'final'])
// Drama folders are looked for this many levels below the directory (team folder → 转写生产 → drama).
const DISCOVER_DEPTH = 2
const DRAMAS_MAX = 200
const LIST_MAX = 100
const RESULT_MAX = 200_000
const READ_MAX = 4 * 1024 * 1024
const HONGGUO_ID = /(?<!\d)\d{19}(?!\d)/u
const SOURCE = /^(\d{1,4})\.(?:mp4|mov|m4v|mkv|webm|ts|flv)$/iu
const VIDEO = /\.(?:mp4|mov|m4v|mkv|webm|ts|flv)$/iu
// A merged file covers at most this many episodes; a wider range is not read as episode numbers.
const RANGE_MAX = 500
// Download folders (源片/, 补片/, download-cache/, hongguo-*/ in the drama folder or in 原片/) are searched this many
// levels down for videos named by episode.
const DOWNLOAD_FOLDERS = new Set(['源片', '补片', 'download-cache'])
const DOWNLOAD_DEPTH = 3
const UNRECOGNIZED_MAX = 5
// A scene heading such as `3-1 夜 内 客厅`, the same rule the transcription desk applies.
const SCENE = /^\s*#*\s*\d+\s*-\s*\d+\s+\S/u
const SCRIPT_CHARS_MIN = 30
const BEIJING_MS = 8 * 3600_000

/** The fixed counting rules, returned with every result so every reader counts the same way. */
export const BASIS = Object.freeze({
  names: '每样先认标准名，再认其他叫法：第N集 或 000N、按集分的子文件夹（第N集/ 或 000N/）、合并文件（第1-5集、全82集、全1-150集，可带剧名前缀）。只靠其他叫法认到的集记在 named_differently，不算缺；patterns 写每种叫法认到几集，逐集明细写这一集认到的叫法。_旧版、history、archive 这类旧稿文件夹不看。',
  source: '标准：原片/NNNN.mp4。也认：原片/第N集.mp4、原片/<集>/ 里的视频、剧目录下的视频、源片/ 补片/ download-cache/ 和 hongguo-*/（剧目录下或 原片/ 下）下载文件夹里按集号命名的视频（往下三层）。都不在本地但 原片-已移到TOS.json 记着这一集算「在 TOS」，不算缺；清单记着移之前就缺的算缺。',
  raw: '标准：transcript/raw/NNNN-vK.json。也认：没有版本号的 NNNN.json、带英文标记的 NNNN-clean-vK.json、剧目录下 raw/ 文件夹、按集分的子文件夹；名字带 ocr 的是字幕识别，不算。任意一版能解析算有（srt、txt 不单独计）；所有版本都为空或解析不了算损坏。',
  script: '标准：episodes/第N集.md。也认 episodes/ 里的其他叫法和剧目录下的 第N集.md。不少于 30 字且有场次标题（如 3-1 夜 内 客厅）算有；文件在但不达标算损坏。和工作台 drama_status 同一判法。',
  word: '标准：final/第N集.docx。也认 final/ 里的其他叫法（含合并文件，可带 -全剧、-v2、-r2、-20261128 这类后缀）和剧目录下的 第N集.docx。以 PK 开头算有；不是算损坏。',
  qa: '标准：qa/第N集-待核.md。也认 qa/ 里的其他叫法和剧目录下的 第N集-待核.md；在就算有。',
  missing: '缺 = 标准名和其他叫法都没找到这一集。',
  unrecognized: '标准文件夹里属于这一样、但名字里认不出集号的文件，列前 5 个，不算进任何一集；有它说明还有一种叫法没收进来。',
  total: '总集数取本地原片（所有叫法）和 TOS 清单里最大的集号；都没有时取所有文件里最大的集号，并标 total_inferred。',
  locations: '不给 directory 时，除了团队文件夹，还看 DS Bot 自己的工作区和每个 Bot、每个群自己的工作文件夹（other_locations），那里的剧也列出；给了 directory 时，只把别处和这些剧同名或同剧号的文件夹一起列出。每部剧的 folder 是它的完整路径，location 是它所在的工作区。',
  same_drama: '剧名（去掉剧号和【】注）相同或红果剧号相同的几个文件夹算同一部剧，列在 same_drama，copies 写每个文件夹各有几集；team.dramas 按剧算，team.folders 是文件夹数。',
  duplicates: '同一集有不止一个原片视频（同一个文件夹里的 原片/ 源片/ 下载文件夹，或同一部剧的几个文件夹之间）就是重复的原片：每集留下计数用的那一个（团队文件夹的优先），其余的列集号、个数和大小。source.duplicates 只看本文件夹，same_drama 的 duplicate_originals 看这部剧的所有文件夹，team.duplicate_originals 是合计。',
  backlog: '积压 = 有 raw、没有正文的集数；同一部剧的几个文件夹合起来算，一个文件夹有 raw、另一个有正文的集不算积压。team.backlog 是所有列出的剧之和。',
  scan_changes: '列出目录之后、读取之前不见了的文件（被别的进程移走），跳过不计，不算缺也不算损坏。',
})

// How each step is named. `standard` is the standard name without its extension; `tail` is what may follow the
// episode in a name; `keep` says whether a file of the right extension belongs to the step at all.
const STEPS = {
  source: { folders: ['原片'], downloads: true, root: true, ext: VIDEO, tail: '', standard: '原片/NNNN', keep: () => true },
  raw: { folders: ['transcript/raw', 'raw'], root: false, ext: /\.json$/iu, tail: '(?:-[a-z]+)?(?:-v\\d+)?', standard: 'transcript/raw/NNNN-vK', keep: name => !/ocr/iu.test(name) },
  script: { folders: ['episodes'], root: true, ext: /\.md$/iu, tail: '', standard: 'episodes/第N集', keep: () => true },
  word: { folders: ['final'], root: true, ext: /\.docx$/iu, tail: '(?:-全剧)?(?:-[vr]\\d+)?(?:-\\d{8})?', standard: 'final/第N集', keep: () => true },
  qa: { folders: ['qa'], root: true, ext: /\.md$/iu, tail: '-待核', standard: 'qa/第N集-待核', keep: name => name.includes('待核') },
}

// Episode forms in a name stem, the merged ones first. A title prefix (`剧名-`) is allowed before 第…集 and 全…集
// forms only, so a folder such as `_旧版-3` is never read as episode 3.
const TITLE = '(?:(?<title>.+?)[-_—·\\s])?'
const FORMS = [
  { form: lead => `${lead}N-M集`, body: '(?<lead>第|全剧|全)0*(?<from>\\d{1,4})\\s*[-–—~至到]\\s*第?0*(?<to>\\d{1,4})集?' },
  { form: () => '全N集', body: '全0*(?<to>\\d{1,4})集' },
  { form: () => '第N集', body: '第0*(?<from>\\d{1,4})集' },
]

/**
 * The episodes a file or folder name stands for.
 * @param {string} stem The name without its extension.
 * @param {string} [tail] A regular expression source for what may follow the episode, such as `-待核`.
 * @returns {{ from: number, to: number, form: string } | undefined} The first and last episode, and the form the name
 *   matched (`第N集`, `NNNN`, `第N-M集`, `全N集`, `全N-M集`, with `剧名-` before a titled name and the tail after, digits
 *   written as K); undefined when the name holds no episode number.
 */
export function episodeName(stem, tail = '') {
  const read = (match, form, from, to) => {
    if (from < 1 || to < from || to - from >= RANGE_MAX) return undefined
    return { from, to, form: `${match.groups.title === undefined ? '' : '剧名-'}${form}${match.groups.tail.replace(/\d{8}/gu, 'YYYYMMDD').replace(/\d+/gu, 'K')}` }
  }
  for (const { form, body } of FORMS) {
    const match = new RegExp(`^${TITLE}${body}(?<tail>${tail})$`, 'u').exec(stem)
    if (match === null) continue
    const to = Number(match.groups.to ?? match.groups.from)
    return read(match, form(match.groups.lead), match.groups.from === undefined ? 1 : Number(match.groups.from), to)
  }
  const bare = new RegExp(`^0*(?<from>\\d{1,4})(?<tail>${tail})$`, 'u').exec(stem)
  return bare === null ? undefined : read(bare, 'NNNN', Number(bare.groups.from), Number(bare.groups.from))
}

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

function progressReads(root, fs) {
  const scan = { changes: [], unreadable: [], damaged: [] }
  // Paths under `root` are shown relative to it; paths in other workspaces in full.
  const shown = path => {
    const rel = relative(root, path)
    return rel === '' ? '.' : rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ? path : rel
  }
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
  return { attempt, list, shown, scan, fs }
}

async function discover(dir, entries, list, found, { depth = 0, includeRaw = false } = {}) {
  if (entries.some(entry => DRAMA_MARKS.has(entry.name) || (includeRaw && entry.name === 'raw'))) {
    found.push({ dir, entries })
    return
  }
  if (depth >= DISCOVER_DEPTH) return
  for (const entry of entries.filter(item => item.isDirectory() && !item.name.startsWith('.')).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const path = join(dir, entry.name)
    const children = await list(path)
    if (children !== undefined) await discover(path, children, list, found, { depth: depth + 1, includeRaw })
  }
}

function workspaceLocations(root, others) {
  const within = (inner, outer) => inner === outer || inner.startsWith(`${outer}${sep}`)
  return [...new Set(others.filter(path => typeof path === 'string' && isAbsolute(path)).map(path => resolve(path)))]
    .filter(path => !within(path, resolve(root)))
}

/**
 * Scan drama folders. Never throws for a file or folder: each failure is put on the scan's lists.
 * @param {string} root Absolute directory: a team folder, a folder of dramas, or one drama folder.
 * @param {{ drama?: string, episodes?: boolean, others?: string[], allOthers?: boolean, now: number, fs?: Pick<typeof nodeFs, 'readdir' | 'stat' | 'readFile' | 'open'> }} options
 *   Name filter, per-episode rows, other workspaces where copies of the same dramas may sit (absolute; one inside `root`
 *   is skipped), whether every drama there is listed (otherwise only other copies of the dramas under
 *   `root`), sample time, and the filesystem reads (node:fs/promises by default).
 * @returns {Promise<object>} The result `drama_progress` returns.
 */
export async function scanProgress(root, { drama, episodes = false, others = [], allOthers = false, now, fs = nodeFs }) {
  const reads = progressReads(root, fs)
  const { list, scan } = reads
  const named = items => (drama === undefined || !drama.trim() ? items : items.filter(item => basename(item.dir).includes(drama.trim())))

  const top = await list(root)
  if (top === undefined) return { state: 'refused', reason: `读不了目录 ${root}：${scan.unreadable[0]?.code ?? '已不存在'}。` }
  const here = []
  await discover(root, top, list, here)
  const wanted = named(here).map(item => ({ ...item, location: root }))
  // Other workspaces: a workspace that does not exist is skipped without a report, one inside `root` is already
  // covered, and a drama folder already found is not listed twice.
  const locations = workspaceLocations(root, others)
  const elsewhere = []
  for (const location of locations) {
    const entries = await fs.readdir(location, { withFileTypes: true }).catch(() => undefined)
    if (entries === undefined) continue
    const found = []
    await discover(location, entries, list, found)
    for (const item of named(found)) if (![...wanted, ...elsewhere].some(other => other.dir === item.dir)) elsewhere.push({ ...item, location })
  }

  // Without allOthers, a drama elsewhere is scanned only when its folder name matches a drama under `root`.
  const nameKeys = new Set(wanted.flatMap(item => dramaKeys(basename(item.dir))))
  const scanned = []
  for (const { dir, entries, location } of wanted.slice(0, DRAMAS_MAX)) {
    scanned.push(await scanDrama(dir, entries, { ...reads, episodes, location }))
  }
  let notListed = Math.max(0, wanted.length - DRAMAS_MAX)
  for (const { dir, entries, location } of elsewhere) {
    if (!allOthers && !dramaKeys(basename(dir)).some(key => nameKeys.has(key))) continue
    if (scanned.length >= DRAMAS_MAX) {
      notListed += 1
      continue
    }
    scanned.push(await scanDrama(dir, entries, { ...reads, episodes, location }))
  }

  const groups = sameDrama(scanned)
  const backlog = groups.reduce((sum, group) => sum + group.backlog.length, 0)
  const dupBytes = groups.reduce((sum, group) => sum + group.duplicates.bytes, 0)
  const dupFiles = groups.reduce((sum, group) => sum + group.duplicates.files, 0)
  const result = {
    state: 'done',
    sampled_at: beijingTime(now),
    directory: root,
    ...(locations.length === 0 ? {} : { other_locations: locations }),
    basis: BASIS,
    team: {
      dramas: groups.length,
      ...(scanned.length === groups.length ? {} : { folders: scanned.length }),
      backlog,
      ...(dupFiles === 0 ? {} : { duplicate_originals: { files: dupFiles, bytes: dupBytes, size: sizeText(dupBytes) } }),
    },
    dramas: scanned.map(item => item.row),
    ...(groups.some(group => group.items.length > 1) ? { same_drama: groups.filter(group => group.items.length > 1).map(sameDramaRow) } : {}),
    ...(notListed > 0 ? { dramas_not_listed: notListed } : {}),
    ...capped('scan_changes', scan.changes),
    ...capped('damaged', scan.damaged),
    ...capped('unreadable', scan.unreadable),
  }
  return fit(result)
}

const sizeText = bytes => (bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${Math.round(bytes / 1024 ** 2)} MB` : `${Math.ceil(bytes / 1024)} KB`)

// Folders holding the same drama: the same title (the folder name without its Hongguo id) or the same Hongguo id.
// Each group's backlog counts an episode once, when some copy has its raw result and no copy has its script; its
// duplicate originals are every video of an episode beyond the one the first copy counts (the team folder's first).
function sameDrama(items) {
  const groups = []
  for (const item of items) {
    const matching = groups.filter(group => group.items.some(other => other.keys.some(key => item.keys.includes(key))))
    const merged = { items: [...matching.flatMap(group => group.items), item] }
    for (const group of matching) groups.splice(groups.indexOf(group), 1)
    groups.push(merged)
  }
  groups.sort((a, b) => items.indexOf(a.items[0]) - items.indexOf(b.items[0]))
  for (const group of groups) {
    group.items.sort((a, b) => items.indexOf(a) - items.indexOf(b))
    const numbers = new Set(group.items.flatMap(item => [...item.raw]))
    group.backlog = [...numbers].filter(n => !group.items.some(item => item.script.has(n)))
    const kept = new Map()
    for (const item of group.items) for (const [n, path] of item.kept) if (!kept.has(n)) kept.set(n, path)
    const extra = []
    for (const item of group.items) for (const [n, files] of item.videos) for (const file of files) if (kept.get(n) !== file.path) extra.push({ n, ...file })
    group.duplicates = { episodes: extra.map(file => file.n), files: extra.length, bytes: extra.reduce((sum, file) => sum + file.size, 0), paths: extra.map(file => file.path) }
  }
  return groups
}

function sameDramaRow(group) {
  const [first] = group.items
  const { duplicates } = group
  return {
    drama: first.title,
    ...(first.row.hongguo_id === undefined ? {} : { hongguo_id: first.row.hongguo_id }),
    copies: group.items.map(({ row }) => ({ folder: row.folder, episodes_total: row.episodes_total, source_local: row.source.local, raw: row.raw.count, script: row.script.count, word: row.word.count })),
    backlog: group.backlog.length,
    ...(duplicates.files === 0 ? {} : { duplicate_originals: { episodes: episodeText(duplicates.episodes), files: duplicates.files, bytes: duplicates.bytes, size: sizeText(duplicates.bytes) } }),
  }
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

// The keys that make two drama folders the same drama: the title (the folder name without a trailing Hongguo id or a
// 【…】 note) and the Hongguo id in the name.
const titleOf = name => name.replace(/[-_\s]*\d{19}$/u, '').replace(/【[^】]*】/gu, '').trim() || name
const dramaKeys = (name, id = HONGGUO_ID.exec(name)?.[0]) => [`title:${titleOf(name)}`, ...(id === undefined ? [] : [`id:${id}`])]

/**
 * Count raw results and pending transcriptions without scripts across the submitted drama folder and its copies. When a folder without
 * a Hongguo id matches copies with distinct ids by title, count only that folder.
 * @param {string} root Absolute path to the submitted drama folder.
 * @param {number[]} numbers Episodes in the requested submission.
 * @param {Array<string | undefined>} others Other candidate workspaces.
 * @param {{fs?: typeof nodeFs, pending?: (folder: string) => Promise<number[]>, reservations?: {folder: string, episodes: number[]}[]}} [options]
 *   Filesystem reads, saved pending receipts and starts still submitting.
 * @returns {Promise<{before: number, after: number} | undefined>} Counts before and after submission, or undefined when
 *   the submitted folder or a matched copy could not be read in full.
 */
export async function scanTranscriptionBacklog(root, numbers, others, { fs = nodeFs, pending, reservations = [] } = {}) {
  const reads = progressReads(root, fs)
  const { list, scan } = reads
  const entries = await list(root)
  if (entries === undefined) return undefined

  const name = basename(root)
  const id = HONGGUO_ID.exec(name)?.[0]
  const title = titleOf(name)
  const matches = path => {
    const candidate = basename(path)
    const candidateId = HONGGUO_ID.exec(candidate)?.[0]
    return id !== undefined && candidateId !== undefined ? id === candidateId : title === titleOf(candidate)
  }
  const copies = new Map()
  const discovery = progressReads(root, fs)
  const listOther = path => (matches(path) ? discovery.list(path) : fs.readdir(path, { withFileTypes: true }).catch(() => undefined))
  for (const location of workspaceLocations(root, others)) {
    const entries = await fs.readdir(location, { withFileTypes: true }).catch(() => undefined)
    if (entries === undefined) continue
    const found = []
    await discover(location, entries, listOther, found, { includeRaw: true })
    for (const { dir, entries } of found) if (dir !== root && matches(dir)) copies.set(dir, entries)
  }

  const copyIds = new Set([...copies.keys()].map(dir => HONGGUO_ID.exec(basename(dir))?.[0]).filter(id => id !== undefined))
  const ambiguous = id === undefined && copyIds.size > 1
  if (!ambiguous && (discovery.scan.changes.length !== 0 || discovery.scan.unreadable.length !== 0)) return undefined
  const folders = [[root, entries], ...(ambiguous ? [] : copies)]
  const raw = new Set(), script = new Set()
  for (const [dir, entries] of folders) {
    // The runner publishes the raw result before it removes staged audio.
    for (const n of await pending?.(dir) ?? []) raw.add(n)
    const steps = await scanDrama(dir, entries, { ...reads, transcriptionOnly: true })
    for (const n of steps.raw.found.keys()) raw.add(n)
    for (const n of steps.script.found.keys()) script.add(n)
  }
  if (scan.changes.length !== 0 || scan.unreadable.length !== 0) return undefined
  for (const { folder, episodes } of reservations) {
    if (folder === root || (!ambiguous && matches(folder))) for (const number of episodes) raw.add(number)
  }
  const before = [...raw].filter(number => !script.has(number))
  const after = new Set([...before, ...numbers.filter(number => !script.has(number))])
  return { before: before.length, after: after.size }
}

/**
 * Read released dramas for the release list's production count: each drama's folders named by its grants and its copies in
 * other workspaces (the same Hongguo id, or the same title when either name has no id), each folder read as
 * `drama_progress` reads it. The workspaces are listed once for all the dramas.
 * @param {string[][]} dramas Per drama, the absolute folders its grants name.
 * @param {Array<string | undefined>} others Other candidate workspaces.
 * @param {{fs?: typeof nodeFs}} [options] Filesystem reads.
 * @returns {Promise<Array<{total: number, scripts: Set<number>, backlog: number[]} | undefined>>} Per drama, in order: the
 *   highest episode over its folders (`drama_progress`'s total), the episodes with a script in any folder and the episodes
 *   with a raw result and no script in any folder; undefined when a named folder or a matched copy could not be read in full.
 */
export async function scanReleasedDramas(dramas, others, { fs = nodeFs } = {}) {
  const lenient = path => fs.readdir(path, { withFileTypes: true }).catch(() => undefined)
  // Every drama folder in the workspaces, and every folder there that could not be listed.
  const copies = [], failed = []
  const listing = async path => {
    const entries = await lenient(path)
    if (entries === undefined) failed.push(path)
    return entries
  }
  for (const location of new Set(others.filter(path => typeof path === 'string' && isAbsolute(path)).map(path => resolve(path)))) {
    const entries = await lenient(location)
    if (entries !== undefined) await discover(location, entries, listing, copies)
  }
  const results = []
  for (const folders of dramas) {
    const ids = new Set(folders.map(folder => HONGGUO_ID.exec(basename(folder))?.[0]).filter(id => id !== undefined))
    const titles = new Set(folders.map(folder => titleOf(basename(folder))))
    const matches = path => {
      const name = basename(path), id = HONGGUO_ID.exec(name)?.[0]
      return id !== undefined && ids.size > 0 ? ids.has(id) : titles.has(titleOf(name))
    }
    const reads = progressReads(folders[0], fs)
    const found = new Map()
    for (const folder of folders) {
      const entries = await reads.list(folder)
      if (entries !== undefined) found.set(folder, entries)
    }
    for (const { dir, entries } of copies) if (!found.has(dir) && matches(dir)) found.set(dir, entries)
    if (found.size < folders.length || failed.some(matches)) {
      results.push(undefined)
      continue
    }
    let total = 0
    const raw = new Set(), scripts = new Set()
    for (const [dir, entries] of found) {
      const drama = await scanDrama(dir, entries, { ...reads, episodes: false, location: folders[0] })
      total = Math.max(total, drama.row.episodes_total)
      for (const n of drama.raw) raw.add(n)
      for (const n of drama.script) scripts.add(n)
    }
    results.push(reads.scan.unreadable.length !== 0 ? undefined : { total, scripts, backlog: [...raw].filter(n => !scripts.has(n)).sort((a, b) => a - b) })
  }
  return results
}

async function scanDrama(dir, entries, { attempt, list, shown, scan, episodes, fs, location, transcriptionOnly = false }) {
  const damaged = (path, reason) => scan.damaged.push({ path: shown(path), reason })
  // Listings of the drama's subfolders by relative path; a subfolder the drama does not have is undefined, not an error.
  const listings = new Map([['', entries]])
  const sub = async rel => {
    if (!listings.has(rel)) {
      const cut = rel.lastIndexOf('/')
      const parent = await sub(cut < 0 ? '' : rel.slice(0, cut))
      const name = rel.slice(cut + 1)
      listings.set(rel, parent?.some(entry => entry.name === name && !entry.isFile()) ? await list(join(dir, rel)) : undefined)
    }
    return listings.get(rel)
  }

  // Every file that may hold a step of an episode, by episode, and the step's files whose names hold no episode.
  const gather = async rules => {
    const byEpisode = new Map()
    const unrecognized = []
    const add = (from, to, candidate) => {
      for (let n = from; n <= to; n += 1) byEpisode.set(n, [...(byEpisode.get(n) ?? []), candidate])
    }
    const belongs = name => rules.ext.test(name) && rules.keep(name)
    const consider = (name, where, path, report) => {
      if (!belongs(name)) return
      const ext = extname(name)
      const read = episodeName(name.slice(0, -ext.length), rules.tail)
      if (read === undefined) {
        if (report) unrecognized.push(shown(path))
        return
      }
      add(read.from, read.to, { label: `${where}${read.form}${ext.toLowerCase()}`, standard: `${where}${read.form}` === rules.standard, path })
    }
    for (const folder of rules.folders) {
      for (const item of await sub(folder) ?? []) {
        if (item.isFile()) consider(item.name, `${folder}/`, join(dir, folder, item.name), true)
        else if (item.isDirectory()) {
          // A per-episode subfolder (第N集/ or 000N/): every file of the step inside belongs to that episode. Other
          // subfolders (_旧版, history, archive) hold earlier versions and are not read.
          const read = episodeName(item.name)
          if (read === undefined || read.from !== read.to) continue
          for (const file of await sub(`${folder}/${item.name}`) ?? []) {
            if (!file.isFile() || !belongs(file.name)) continue
            add(read.from, read.from, { label: `${folder}/${read.form}/*${extname(file.name).toLowerCase()}`, standard: false, path: join(dir, folder, item.name, file.name) })
          }
        }
      }
    }
    if (rules.root) for (const item of entries) if (item.isFile()) consider(item.name, '', join(dir, item.name), false)
    if (rules.downloads) {
      // Download folders keep the downloader's own layout, such as hongguo-<id>/<剧名>-<work_id>/0001.mp4.
      const walk = async (rel, label, depth) => {
        for (const item of await sub(rel) ?? []) {
          const path = join(dir, rel, item.name)
          if (item.isFile() && belongs(item.name)) {
            const ext = extname(item.name)
            const read = episodeName(item.name.slice(0, -ext.length))
            if (read !== undefined && read.from === read.to) add(read.from, read.to, { label: `${label}${read.form}${ext.toLowerCase()}`, standard: false, path })
          } else if (item.isDirectory() && !item.name.startsWith('.') && depth < DOWNLOAD_DEPTH) await walk(`${rel}/${item.name}`, `${label}*/`, depth + 1)
        }
      }
      for (const item of entries) {
        if (!item.isDirectory()) continue
        if (DOWNLOAD_FOLDERS.has(item.name)) await walk(item.name, `${item.name}/`, 1)
        else if (item.name.startsWith('hongguo-')) await walk(item.name, 'hongguo-*/', 1)
      }
      for (const item of await sub('原片') ?? []) {
        if (item.isDirectory() && item.name.startsWith('hongguo-')) await walk(`原片/${item.name}`, '原片/hongguo-*/', 2)
      }
    }
    return { byEpisode, unrecognized }
  }

  // Judge one step: an episode has it when any of its files passes `check` (true), standard names first; a failing
  // file (`check` gives the reason) is reported as damaged only when no file of that episode passes. `check` gives
  // undefined for a file that vanished or could not be read, which `attempt` has already listed.
  const judge = async (rules, check) => {
    const { byEpisode, unrecognized } = await gather(rules)
    const verdicts = new Map()
    const verdict = path => {
      if (!verdicts.has(path)) verdicts.set(path, check(path))
      return verdicts.get(path)
    }
    const found = new Map()
    const reported = new Set()
    for (const [n, candidates] of [...byEpisode].sort(([a], [b]) => a - b)) {
      const broken = []
      for (const candidate of candidates.sort((a, b) => Number(b.standard) - Number(a.standard))) {
        const result = await verdict(candidate.path)
        if (result === true) {
          found.set(n, candidate)
          break
        }
        if (typeof result === 'string') broken.push([candidate.path, result])
      }
      if (found.has(n)) continue
      for (const [path, reason] of broken) {
        if (reported.has(path)) continue
        reported.add(path)
        damaged(path, reason)
      }
    }
    return { found, unrecognized, byEpisode }
  }

  // One stat per file, so a file judged and then measured is read, and reported when it fails, once.
  const stats = new Map()
  const stat = path => {
    if (!stats.has(path)) stats.set(path, attempt(path, () => fs.stat(path)))
    return stats.get(path)
  }
  const transcriptSteps = async () => {
    const raw = await judge(STEPS.raw, async path => {
      const info = await stat(path)
      if (info === undefined) return undefined
      if (info.size === 0) return '语音识别结果是空的'
      if (info.size > READ_MAX) return true
      const text = await attempt(path, () => fs.readFile(path, 'utf8'))
      if (text === undefined) return undefined
      try {
        JSON.parse(text)
      } catch (error) {
        // An unparsable JSON result is damaged; another version of the same episode may still be fine.
        return `语音识别结果 json 解析不了：${error?.message ?? error}`
      }
      return true
    })

    const script = await judge(STEPS.script, async path => {
      const info = await stat(path)
      if (info === undefined) return undefined
      // A script larger than READ_MAX is not read and counts as written.
      if (info.size > READ_MAX) return true
      const text = await attempt(path, () => fs.readFile(path, 'utf8'))
      if (text === undefined) return undefined
      if (text.trim().length < SCRIPT_CHARS_MIN) return `正文不到 ${SCRIPT_CHARS_MIN} 字`
      return text.split('\n').some(line => SCENE.test(line)) ? true : '正文里没有场次标题'
    })
    return { raw, script }
  }
  if (transcriptionOnly) return await transcriptSteps()

  const local = await judge(STEPS.source, async path => {
    const info = await stat(path)
    return info === undefined ? undefined : info.size > 0 ? true : '原片文件是空的'
  })
  let tos = { moved: new Set(), missing: new Set() }
  if (entries.some(entry => entry.name === TOS_RECORD)) {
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

  const { raw, script } = await transcriptSteps()
  const word = await judge(STEPS.word, async path => {
    const head = await attempt(path, () => readHead(fs, path))
    return head === undefined ? undefined : head === 'PK' ? true : 'Word 文件不是 docx（不以 PK 开头）'
  })

  const qa = await judge(STEPS.qa, async path => ((await stat(path)) === undefined ? undefined : true))

  const numbers = step => [...step.found.keys()]
  // Every source video by episode, with its size, and the one counted; the others are duplicate copies.
  const videos = new Map()
  for (const [n, candidates] of local.byEpisode) {
    for (const { path } of candidates) {
      const info = await stat(path)
      if (info !== undefined && info.size > 0 && !videos.get(n)?.some(file => file.path === path)) videos.set(n, [...(videos.get(n) ?? []), { path, size: info.size }])
    }
  }
  const kept = new Map([...local.found].map(([n, found]) => [n, found.path]))
  const extra = [...videos].flatMap(([n, files]) => files.filter(file => file.path !== kept.get(n)).map(file => ({ n, ...file })))
  const extraBytes = extra.reduce((sum, file) => sum + file.size, 0)
  const sourceTop = Math.max(0, ...numbers(local), ...tos.moved, ...tos.missing)
  const anyTop = Math.max(0, sourceTop, ...numbers(raw), ...numbers(script), ...numbers(word), ...numbers(qa))
  const total = sourceTop > 0 ? sourceTop : anyTop
  const all = Array.from({ length: total }, (_, index) => index + 1)
  const inTos = all.filter(n => !local.found.has(n) && tos.moved.has(n))
  const sourceMissing = all.filter(n => !local.found.has(n) && !tos.moved.has(n))
  const backlog = all.filter(n => raw.found.has(n) && !script.found.has(n))
  // Names, counts per name (the standard name first), episodes found only under another name, and unread names.
  const naming = step => {
    const patterns = {}
    const sorted = [...step.found.values()].sort((a, b) => Number(b.standard) - Number(a.standard))
    for (const { label } of sorted) patterns[label] = (patterns[label] ?? 0) + 1
    const named = [...step.found].filter(([, found]) => !found.standard).map(([n]) => n)
    return {
      ...(named.length === 0 ? {} : { named_differently: episodeText(named) }),
      ...(step.found.size === 0 ? {} : { patterns }),
      ...(step.unrecognized.length === 0 ? {} : { unrecognized: { count: step.unrecognized.length, names: step.unrecognized.slice(0, UNRECOGNIZED_MAX) } }),
    }
  }
  const counts = step => {
    const missing = all.filter(n => !step.found.has(n))
    return { count: step.found.size, ...(missing.length === 0 ? {} : { missing: episodeText(missing) }), ...naming(step) }
  }
  const label = (step, n) => step.found.get(n)?.label ?? false
  const id = HONGGUO_ID.exec(basename(dir))?.[0] ?? tos.workId
  const row = {
    drama: basename(dir),
    path: shown(dir),
    folder: dir,
    location,
    ...(id === undefined ? {} : { hongguo_id: id }),
    episodes_total: total,
    ...(sourceTop === 0 && total > 0 ? { total_inferred: true } : {}),
    source: {
      local: local.found.size,
      in_tos: inTos.length,
      ...(sourceMissing.length === 0 ? {} : { missing: episodeText(sourceMissing) }),
      ...naming(local),
      ...(extra.length === 0 ? {} : { duplicates: { episodes: episodeText(extra.map(file => file.n)), files: extra.length, bytes: extraBytes, size: sizeText(extraBytes) } }),
    },
    raw: counts(raw),
    script: counts(script),
    word: counts(word),
    qa: counts(qa),
    backlog: backlog.length,
    ...(backlog.length === 0 ? {} : { backlog_episodes: episodeText(backlog) }),
    ...(episodes
      ? { episodes: all.map(n => ({ n, source: label(local, n) || (tos.moved.has(n) ? 'tos' : 'missing'), raw: label(raw, n), script: label(script, n), word: label(word, n), qa: label(qa, n) })) }
      : {}),
  }
  return { row, title: titleOf(basename(dir)), keys: dramaKeys(basename(dir), id), raw: new Set(raw.found.keys()), script: new Set(script.found.keys()), kept, videos }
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
 * Where copies of a drama may sit besides a scanned directory: the team folder, DS Bot's own default workspace, and
 * every Bot's, group's and group member's own working folder. Entries may be undefined or missing on disk; `scanProgress`
 * skips those.
 * @param {object} rt The DS Bot runtime.
 * @returns {Array<string | undefined>} The candidate folders.
 */
export function otherWorkspaces(rt) {
  return [rt.teamFolder?.(), rt.defaultTeamFolder?.(), ...Object.values(rt.state?.bots ?? {}).map(bot => bot.workDir),
    ...Object.values(rt.state?.rooms ?? {}).flatMap(room => [room.workDir, ...Object.values(room.memberDirs ?? {})])]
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
    description: 'Read-only progress of transcription dramas: for each drama folder under a directory (the team folder by default, or one drama folder), how many episodes have the source video (local in 原片/, or moved to TOS, which is not missing), a raw speech result (transcript/raw/), a script (episodes/第N集.md), a Word file (final/第N集.docx) and a review note (qa/第N集-待核.md), which episode numbers are missing, and the backlog (episodes with a raw result and no script) per drama and for the whole team. Other file names count too (第N集 or 000N, per-episode subfolders, merged files such as 第1-5集.docx or 全82集.docx, download folders): episodes found only under another name are listed as named_differently, apart from missing, each step gives the names it matched (patterns), and per-episode rows give the matched name. The result carries the sample time and the fixed counting rules. Files moved away during the scan are listed under scan_changes, apart from damaged files and read errors. Without a directory it also reads the own workspace of DS Bot and the own folder of each Bot and group, so a drama copied into a second workspace is listed there too; every drama row carries its full folder path, folders holding the same drama are grouped under same_drama with the counts of each copy, and duplicate source videos (the same episode in more than one place) are flagged with their size. Changes nothing.',
    parameters: {
      directory: { type: 'string', description: 'The team folder, a folder of dramas, or one drama folder; relative paths start at the working folder; other copies of its dramas in other workspaces are listed too. Omitted, the team folder plus every drama in the other workspaces' },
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
      const others = otherWorkspaces(rt)
      return JSON.stringify(await scanProgress(root, { drama: args.drama, episodes: args.episodes === true, others, allOthers: given === undefined, now: now() }))
    },
  }))
}
