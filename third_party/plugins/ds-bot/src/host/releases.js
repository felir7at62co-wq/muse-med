// Muse: transcription releases. A release says who let which episodes of which drama be transcribed (paid speech
// recognition through `audio_transcribe start`), or a drama be put on the shelf (the transcription desk's
// `drama_publish`). Each grant, revocation and unreleased attempt is one line appended to `transcribe-releases.jsonl`
// under the team's data; the Host stamps who and when, the model writes neither. Before a Bot's call runs, the record
// is checked: with the mode `enforce` a call without a release is refused, with `warn` it goes ahead and the attempt is
// recorded, and with `off` (the default) nothing is checked. The Host config `transcribeRelease` sets the starting mode;
// with it `off` the `transcribe_release` tool is not offered at all. The person typing in Muse may always release; so may the
// Bots on the owner's list, which starts as the Main Bots and the Bots that signed the team's own release slips.
//
// A release names a drama by its folder, and the folder is read as the drama it holds (`dramaOf`): the 19-digit Hongguo
// series id in its name when there is one, and its title. A grant covers every folder of the same drama, so a team that
// works one drama in `转写生产/剧名-编号` and in another Bot's `workspace/剧名` needs one release, not one per folder.
// Under `warn` the submitting Bot is told, in its tool result, which episodes went ahead without a release.
//
// Where the record lives is a store with two operations, `list()` (every row, in the order appended) and
// `append(row)` (keeps one row and answers the row as kept, which may carry the store's own `id` and `at`). The Host
// config `transcribeReleaseStore` chooses it: `file` (the default) keeps the rows in the file above; `service` uses the
// store the Host provides as `museReleaseStore`, such as one kept by the console where a Bot's shell cannot reach it.
// With `service` and no such store, every release call fails with that reason instead of writing somewhere else; when
// that store cannot be reached, the call is refused with the reason too, and nothing is kept here to send later. The
// first use of the provided store moves the rows of the local file into it once, ids unchanged.
//
// `list` without a drama heads its summary with the production count (owner 12-05): the dramas in production, those with
// a grant in force of which at least one released episode has no script yet (`drama_progress`'s rule), released but not
// started included and folders that cannot be read counted and named; their summed backlog; and the per-team limit
// `production_cap`, which only the person typing in Muse sets. The limit is shown and never refuses anything.
import { randomUUID } from 'node:crypto'
import { appendFile, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { ownerInMuse, whoAsked } from './company.js'
import { otherWorkspaces, scanReleasedDramas, scanTranscriptionBacklog } from './progress.js'
import { output } from './tools.js'

export const RELEASE_TOOL = 'transcribe_release'
export const RELEASE_MODES = Object.freeze(['off', 'warn', 'enforce'])
export const RELEASE_STORES = Object.freeze(['file', 'service'])
const RECORD_FILE = 'transcribe-releases.jsonl'
// The team's own slips: `放行条-….md`, `放行表-….md`. Signers are named after 签发 or 照发.
const SLIP = /^放行.*\.md$/u
const SIGNER = /(?:签发|照发)\s*[：:]\s*\**\s*([^\s（(｜|*，,。、；;]+)/gu
const SLIP_DEPTH = 2
const SLIP_BYTES_MAX = 512 * 1024
// A summary lists at most this many dramas, newest activity first; a detail answer pages each of its lists by this size.
const SUMMARY_MAX = 60
const DETAIL_PAGE = 20
// Changes of the team hold kept with it, newest last.
const GATE_LOG_MAX = 50
const PUBLISH_SUFFIX = '__drama_publish'

const invalid = message => Object.assign(new Error(message), { code: 'bot/invalid' })

/**
 * Parse an episode list: `all`, or numbers and ranges such as `1-12,15`.
 * @param {string} text What the caller wrote.
 * @returns {'all'|Array<[number, number]>} Sorted, merged ranges.
 */
export function parseEpisodes(text) {
  const value = String(text ?? '').trim().replace(/[–—~～至到]/gu, '-').replace(/[，、\s]+/gu, ',')
  if (value === 'all' || value === '全部' || value === '整部') return 'all'
  const ranges = []
  for (const piece of value.split(',').filter(Boolean)) {
    const match = /^(\d{1,4})(?:-(\d{1,4}))?$/u.exec(piece)
    if (match === null) throw invalid(`Episodes are numbers or ranges such as 1-12,15, or all; "${piece}" is neither.`)
    const from = Number(match[1]), to = Number(match[2] ?? match[1])
    if (from < 1 || to < from) throw invalid(`The range ${piece} is empty.`)
    ranges.push([from, to])
  }
  if (ranges.length === 0) throw invalid('Name the episodes to release, such as 1-12, or all.')
  ranges.sort((a, b) => a[0] - b[0])
  const merged = [ranges[0]]
  for (const [from, to] of ranges.slice(1)) {
    const last = merged.at(-1)
    if (from <= last[1] + 1) last[1] = Math.max(last[1], to)
    else merged.push([from, to])
  }
  return merged
}

/**
 * Write episode numbers as ranges, `1–3、7`.
 * @param {number[]} numbers Episode numbers.
 * @returns {string} The ranges in Chinese punctuation.
 */
export function episodeText(numbers) {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b)
  const parts = []
  for (let index = 0; index < sorted.length;) {
    let end = index
    while (end + 1 < sorted.length && sorted[end + 1] === sorted[end] + 1) end += 1
    parts.push(end === index ? `${sorted[index]}` : `${sorted[index]}–${sorted[end]}`)
    index = end + 1
  }
  return parts.join('、')
}

/**
 * The episode a media file is: the last number in its name, `原片/0007.mp4` and `第7集.mp4` both being 7.
 * @param {string} file A media path.
 * @returns {number|undefined} The episode, or undefined when the name has no number.
 */
export function episodeOf(file) {
  const numbers = basename(String(file)).replace(/\.[^.]+$/u, '').match(/\d{1,4}/gu)
  return numbers === null ? undefined : Number(numbers.at(-1))
}

/**
 * Bots named as signers in the team's release slips.
 * @param {string} text A slip's text.
 * @returns {string[]} Signer names in order of first appearance.
 */
export function slipSigners(text) {
  return [...new Set([...String(text).matchAll(SIGNER)].map(match => match[1]))]
}

const HONGGUO_ID = /(?<!\d)(\d{19})(?!\d)/u
/**
 * The drama a folder holds, read from its name: the Hongguo series id in it, and the title without that id.
 * @param {string} path A drama folder.
 * @returns {{id: string|undefined, title: string}} `id` when the name carries a 19-digit series id.
 */
export function dramaOf(path) {
  const name = basename(String(path)).normalize('NFKC').trim()
  const id = HONGGUO_ID.exec(name)?.[1]
  const title = (id === undefined ? name : name.replace(id, '')).replace(/[《》\s]/gu, '').replace(/^[-_.]+|[-_.]+$/gu, '')
  return { id, title }
}
/**
 * Whether two folders hold the same drama: the same series id when both carry one, otherwise the same title.
 * @param {{id: string|undefined, title: string}} a One drama.
 * @param {{id: string|undefined, title: string}} b The other.
 * @returns {boolean} True for the same drama.
 */
export function sameDrama(a, b) {
  if (a.id !== undefined && b.id !== undefined) return a.id === b.id
  return a.title !== '' && a.title === b.title
}

// The episode numbers a row names: ranges as kept, or the text an unreleased attempt was written with; none for `all`,
// for an attempt whose files carried no number, or for text that does not read as episodes.
function episodeNumbers(episodes) {
  let ranges = episodes
  if (typeof episodes === 'string') {
    try { ranges = parseEpisodes(episodes) }
    catch (_error) {
      // Text that does not read as episodes names none; such an attempt stays owed.
      return []
    }
  }
  if (!Array.isArray(ranges)) return []
  return ranges.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, index) => from + index))
}

const covers = (episodes, number) => episodes === 'all' || (number !== undefined && episodes.some(([from, to]) => number >= from && number <= to))
const workKey = value => String(value ?? '').trim().replace(/^hongguo:/u, '')
const beijing = ms => `${new Date(ms + 8 * 3_600_000).toISOString().slice(0, 19)}+08:00`

/**
 * The release record kept as JSON lines in one file, appended to and never rewritten.
 * @param {string} file The file's path.
 * @param {(format: string, ...args: unknown[]) => void} [warn] Told about a line that is not JSON, which is skipped.
 * @returns {{list: () => Promise<object[]>, append: (row: object) => Promise<object>}} The store.
 */
export function fileReleaseStore(file, warn) {
  return {
    async list() {
      let text
      try { text = await readFile(file, 'utf8') }
      catch (error) {
        if (error?.code === 'ENOENT') return []
        throw error
      }
      const rows = []
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        try { rows.push(JSON.parse(line)) }
        catch (error) { warn?.('ds-bot: a line of %s is not JSON and is skipped: %s', file, error?.message ?? error) }
      }
      return rows
    },
    async append(row) {
      await appendFile(file, JSON.stringify(row) + '\n', { mode: 0o600 })
      return row
    },
  }
}

export function install(rt) {
  const { ctx } = rt
  const mode0 = rt.config?.transcribeRelease ?? 'off'
  if (!RELEASE_MODES.includes(mode0)) throw new Error(`ds-bot: transcribeRelease must be one of ${RELEASE_MODES.join(', ')}, not ${mode0}`)
  const now = () => rt.releaseNow?.() ?? Date.now()
  const file = () => join(rt.home, RECORD_FILE)
  const prefs = () => rt.state.prefs?.transcribeRelease ?? {}
  const mode = () => (RELEASE_MODES.includes(prefs().mode) ? prefs().mode : mode0)
  const botName = botId => rt.botOf(botId)?.name ?? botId
  // The team-wide hold (停批): open unless a releaser set hold, kept in the settings with its recent changes so a new chat,
  // another Bot or a restart reads the same state.
  const gate = () => (prefs().gate?.state === 'hold' ? prefs().gate : { state: 'open', ...(prefs().gate ?? {}) })
  const lasted = since => {
    const minutes = Math.max(0, Math.round((now() - Date.parse(since)) / 60_000))
    return minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
  }
  const gateShown = () => {
    const current = gate()
    return { state: current.state, ...(current.at === undefined ? {} : { since: current.at, for: lasted(current.at), by: current.by }),
      ...(current.reason === undefined ? {} : { reason: current.reason }) }
  }
  // The most episodes one drama may have with a raw result and no script once a submission goes ahead; unset, no limit.
  const backlogCap = () => (Number.isSafeInteger(prefs().backlogCap) && prefs().backlogCap > 0 ? prefs().backlogCap : undefined)
  // The most dramas the team means to have in production at once; shown on the list, never refusing. Unset, none.
  const productionCap = () => (Number.isSafeInteger(prefs().productionCap) && prefs().productionCap > 0 ? prefs().productionCap : undefined)

  // The team store reads the pending values from state when it saves. Starts wait for that write or its rollback.
  let savingPrefs
  const settingsChanged = '转写设置刚有变更，请重新提交以按最新设置检查。'
  const readOnlyRefusal = () => {
    const reason = rt.readOnly()
    return reason === undefined ? undefined : JSON.stringify({ state: 'refused', reason: `当前 Host 无法保存转写设置。${reason}` })
  }
  async function saveRequiredPrefs(next) {
    const state = rt.state.prefs ??= {}
    const previous = state.transcribeRelease
    const settled = Promise.withResolvers()
    savingPrefs = settled.promise
    state.transcribeRelease = next
    try {
      await rt.save({ required: true })
    } catch (error) {
      if (prefs() === next) {
        if (previous === undefined) delete state.transcribeRelease
        else state.transcribeRelease = previous
      }
      throw Object.assign(new Error('转写设置保存失败，请确认团队状态文件可写后重试。'), { code: 'bot/release-settings-save-failed', cause: error })
    } finally {
      savingPrefs = undefined
      settled.resolve()
    }
  }

  const storeKind = rt.config?.transcribeReleaseStore ?? 'file'
  if (!RELEASE_STORES.includes(storeKind)) throw new Error(`ds-bot: transcribeReleaseStore must be one of ${RELEASE_STORES.join(', ')}, not ${storeKind}`)
  const fileStore = fileReleaseStore(file(), (...args) => rt.warn?.(...args))
  // The store in use, looked up per call: a provided store may come and go with its plugin.
  const store = () => {
    if (storeKind === 'file') return fileStore
    const provided = ctx.get?.('museReleaseStore')
    if (typeof provided?.list !== 'function' || typeof provided?.append !== 'function') {
      throw Object.assign(new Error('放行记录存在管理台，但这里没有连上管理台的放行记录服务（museReleaseStore），这次没有读写放行。请联系管理员。'), { code: 'bot/release-store-missing' })
    }
    return provided
  }
  // A store that cannot be reached refuses the call it was for, saying so: nothing is kept here to send later, so the record
  // never splits between two places.
  const FAILED = {
    'sign-in-required': '这台电脑上的 Muse 登录没有了或过期了',
    forbidden: '这个账号不能读写放行记录',
    conflict: '管理台里已有同一编号、内容不同的记录',
    'rate-limited': '这一分钟发给管理台的放行记录太多了（每个账号每分钟 600 次），请一分钟后再试',
    timeout: '管理台没有及时回答',
    unavailable: '连不上管理台',
  }
  const guarded = async (what, run) => {
    try { return await run() }
    catch (error) {
      if (error?.code === 'bot/release-store-missing') throw error
      const why = error?.code === 'invalid' ? `管理台不收这一笔（${error?.reason ?? '字段不对'}），多半是 Muse 和管理台的版本对不上`
        : FAILED[error?.code] ?? `管理台出错（${error?.code ?? error?.message ?? error}）`
      throw Object.assign(new Error(`${what}放行记录失败：${why}。这次没有提交，也没有放行；放行要求不变，管理台恢复后再试。`), { code: 'bot/release-store-failed', cause: error })
    }
  }
  // Rows written to the local file before the record moved to the provided store go there once, ids unchanged (the store
  // answers a repeated id with the row it already kept), before anything else is read or written.
  let migrated = storeKind === 'file'
  async function migrate(target) {
    if (migrated || prefs().migrated === true) return
    const rows = await fileStore.list()
    for (const row of rows) await target.append(row)
    while (savingPrefs !== undefined) await savingPrefs
    rt.state.prefs ??= {}
    rt.state.prefs.transcribeRelease = { ...prefs(), migrated: true }
    await rt.save()
    migrated = true
    if (rows.length > 0) rt.warn?.('ds-bot: moved %d release rows from %s to the provided store; the file is no longer written', rows.length, RECORD_FILE)
  }
  const records = async () => await guarded('读取', async () => {
    const target = store()
    await migrate(target)
    return await target.list()
  })
  const append = async row => await guarded('写入', async () => {
    const target = store()
    await migrate(target)
    return await target.append(row)
  })

  // The Bot a call speaks for; a subagent speaks for the Bot at the root of its parent chain.
  async function callerOf(exec) {
    const own = rt.selfOf(exec.agent?.id) ?? rt.selfOf(exec.agent?.session?.id)
    if (own !== undefined) return own
    let parent = exec.agent?.session?.header?.parentSession
    const seen = new Set()
    while (parent !== undefined && !seen.has(parent)) {
      seen.add(parent)
      const owner = rt.selfOf(parent)
      if (owner !== undefined) return owner
      const agent = await rt.resolveAgent?.(parent).catch(() => undefined)
      parent = agent?.session?.header?.parentSession
    }
    return undefined
  }
  const realOf = async path => await realpath(path).catch(() => resolve(path))
  const projectOf = async (exec, project) => {
    if (typeof project !== 'string' || !project.trim()) throw invalid('Name the drama folder (project).')
    const cwd = exec.agent?.session?.header?.cwd
    if (!isAbsolute(project) && cwd === undefined) throw invalid('The drama folder is relative but this chat has no working folder; give the full path.')
    return await realOf(isAbsolute(project) ? project : resolve(cwd, project))
  }

  // Bots named in the team's slips, searched to a shallow depth from the team folder.
  async function slipBots() {
    const root = rt.teamFolder?.()
    if (typeof root !== 'string') return []
    const names = new Set()
    const walk = async (dir, depth) => {
      let entries
      try { entries = await readdir(dir, { withFileTypes: true }) }
      catch (error) {
        rt.warn?.('ds-bot: release slips under %s could not be listed: %s', dir, error?.message ?? error)
        return
      }
      for (const entry of entries) {
        const path = join(dir, entry.name)
        if (entry.isDirectory() && depth < SLIP_DEPTH && !entry.name.startsWith('.')) await walk(path, depth + 1)
        else if (entry.isFile() && SLIP.test(entry.name)) {
          const size = (await stat(path).catch(() => undefined))?.size ?? Infinity
          if (size > SLIP_BYTES_MAX) continue
          for (const name of slipSigners(await readFile(path, 'utf8').catch(() => ''))) names.add(name)
        }
      }
    }
    await walk(root, 0)
    return Object.values(rt.state.bots ?? {}).filter(bot => names.has(bot.name)).map(bot => bot.id)
  }
  // The Bots that may release. Unset, the list starts as the Main Bots and the slips' signers, and is saved, so the
  // owner sees and changes one list.
  async function releasers() {
    if (Array.isArray(prefs().releasers)) return prefs().releasers.filter(id => rt.botOf(id) !== undefined)
    const ids = [...new Set([...(rt.state.mainBotIds ?? []), ...await slipBots()])].filter(id => rt.botOf(id) !== undefined)
    while (savingPrefs !== undefined) await savingPrefs
    if (Array.isArray(prefs().releasers)) return prefs().releasers.filter(id => rt.botOf(id) !== undefined)
    rt.state.prefs ??= {}
    rt.state.prefs.transcribeRelease = { ...prefs(), releasers: ids }
    await rt.save()
    return ids
  }
  const releaserText = async () => {
    const names = (await releasers()).map(botName)
    return names.length === 0 ? '主理人' : `${names.join('、')} 或主理人`
  }

  // Who is releasing: the person typing in Muse, or a Bot on the list; undefined for anyone else.
  async function actorOf(exec) {
    const botId = await callerOf(exec)
    const session = exec.agent?.id
    if (whoAsked(rt, exec) === 'owner') return { kind: 'person', name: '主理人', ...(botId === undefined ? {} : { via: botName(botId) }), session }
    if (botId !== undefined && (await releasers()).includes(botId)) return { kind: 'bot', botId, name: botName(botId), session }
    return undefined
  }

  // Grants still in force: not revoked, and past their start.
  function standing(rows, at) {
    const revoked = new Map(rows.filter(row => row.action === 'revoke').map(row => [row.revokes, row]))
    return {
      live: rows.filter(row => row.action === 'grant' && !revoked.has(row.id) && (row.from === undefined || Date.parse(row.from) <= at)),
      revoked,
      waiting: rows.filter(row => row.action === 'grant' && !revoked.has(row.id) && row.from !== undefined && Date.parse(row.from) > at),
    }
  }

  const holdReason = async current => `全队停批中：${current.by ?? '?'} 于 ${current.at} 定的${current.reason === undefined ? '' : `（${current.reason}）`}，已停 ${lasted(current.at)}；恢复要 ${await releaserText()} 用 ${RELEASE_TOOL} 把 gate 改回 open。`
  const reservations = new Set()
  let admitting = Promise.resolve()

  /**
   * Decide one `audio_transcribe start`.
   * @param {{exec: object, project: string, inputs: string[], pendingSources?: (folder: string) => Promise<string[]>}} request
   *   The call, its drama folder and media files, and the tool's reader of saved pending receipts.
   * @returns {Promise<{go: true, releases: Record<string, string>, notice?: string, releaseReservation?: () => void} | {go: false, reason: string}>}
   *   A release decision. The tool releases any reservation after the start settles.
   */
  function checkTranscription(request) {
    const check = admitting.then(() => decideTranscription(request))
    admitting = check.then(() => {}, () => {})
    return check
  }

  async function decideTranscription({ exec, project, inputs, pendingSources }) {
    while (savingPrefs !== undefined) await savingPrefs
    exec.signal?.throwIfAborted()
    if (mode() === 'off') return { go: true, releases: {} }
    if (whoAsked(rt, exec) === 'owner') return { go: true, releases: Object.fromEntries(inputs.map(input => [input, 'owner'])) }
    const botId = await callerOf(exec)
    if (botId === undefined) return { go: true, releases: {} }
    const root = await realOf(project)
    const drama = dramaOf(root)
    const name = drama.title || basename(root)
    const firstGate = gate()
    if (firstGate.state === 'hold' && mode() === 'enforce') return { go: false, reason: await holdReason(firstGate) }

    const rows = await records()
    while (savingPrefs !== undefined) await savingPrefs
    let backlogNotice
    const episodeNumbers = sources => sources.map(episodeOf).filter(number => number !== undefined)
    const episodes = episodeNumbers(inputs)
    if (backlogCap() !== undefined && episodes.length !== 0) {
      // Snapshot reservations before reading receipts. Each released reservation is then either in this snapshot
      // or already represented by the tool's saved receipt.
      const counted = await scanTranscriptionBacklog(root, episodes, otherWorkspaces(rt), {
        pending: pendingSources === undefined ? undefined : async folder => episodeNumbers(await pendingSources(folder)),
        reservations: [...reservations],
      })
      while (savingPrefs !== undefined) await savingPrefs
      const cap = backlogCap()
      if (cap !== undefined && counted !== undefined && counted.after > cap && counted.after > counted.before) {
        backlogNotice = `《${name}》积压（有 raw、没正文，含在途转写）现在 ${counted.before} 集，这次提交后会到 ${counted.after} 集，超过每部剧 ${cap} 集的上限；先把正文写上来，再提交新的 ASR。`
        if (mode() === 'enforce') return { go: false, reason: backlogNotice }
      }
    }

    // A releaser can hold the team while the pending start reads release records and receipts.
    const checkedMode = mode(), checkedCap = backlogCap()
    const current = gate()
    const pauseNotice = current.state === 'hold' ? await holdReason(current) : undefined
    if (pauseNotice !== undefined && mode() === 'enforce') return { go: false, reason: pauseNotice }
    const heldNotice = pauseNotice === undefined && backlogNotice === undefined ? ''
      : `${pauseNotice ?? ''}${backlogNotice ?? ''}现在是提醒档：这次照常提交了。`
    const at = now()
    const { live, revoked, waiting } = standing(rows, at)
    const mine = row => row.scope === 'transcribe' && typeof row.project === 'string' && (row.project === root || sameDrama(dramaOf(row.project), drama))
    const releases = {}, missing = []
    for (const input of inputs) {
      const number = episodeOf(input)
      const grant = live.filter(mine).findLast(row => covers(row.episodes, number))
      if (grant === undefined) missing.push({ input, number })
      else releases[input] = grant.id
    }
    const allow = (notice) => {
      exec.signal?.throwIfAborted()
      if (savingPrefs !== undefined || mode() !== checkedMode || backlogCap() !== checkedCap || gate().state !== current.state) {
        return { go: false, reason: settingsChanged }
      }
      const answer = { go: true, releases, ...(notice === '' ? {} : { notice }) }
      if (backlogCap() === undefined || pendingSources === undefined || episodes.length === 0) return answer
      const reservation = { folder: root, episodes }
      reservations.add(reservation)
      return { ...answer, releaseReservation: () => { reservations.delete(reservation) } }
    }
    if (missing.length === 0) return allow(heldNotice)
    const numbers = missing.map(item => item.number).filter(number => number !== undefined)
    const unnamed = missing.filter(item => item.number === undefined).map(item => basename(item.input))
    const which = [numbers.length > 0 && `第 ${episodeText(numbers)} 集`, unnamed.length > 0 && `${unnamed.join('、')}（文件名里没有集号）`].filter(Boolean).join('和')
    const notes = []
    for (const row of rows.filter(row => row.action === 'grant' && mine(row) && revoked.has(row.id))) {
      if (missing.some(item => covers(row.episodes, item.number))) {
        const undo = revoked.get(row.id)
        notes.push(`${row.id} 已被 ${undo.by?.name ?? '?'} 于 ${undo.at} 撤回`)
      }
    }
    for (const row of waiting.filter(mine)) {
      if (missing.some(item => covers(row.episodes, item.number))) notes.push(`${row.id} 要到 ${row.from} 才生效`)
    }
    const reason = `《${name}》${which}没有转写放行${notes.length > 0 ? `（${notes.join('；')}）` : ''}；请找 ${await releaserText()}，用 ${RELEASE_TOOL} 放行。`
    if (mode() === 'warn') {
      await append({ id: `u-${randomUUID().slice(0, 8)}`, at: beijing(at), action: 'unreleased', scope: 'transcribe', project: root, name,
        episodes: episodeText(numbers), by: { kind: 'bot', botId, name: botName(botId) }, session: exec.agent?.id, note: reason })
      return allow(`${heldNotice}${reason}现在是提醒档：这次照常提交了，已记为未放行；改成拦截档后，这样的提交会被拒绝。`)
    }
    return { go: false, reason }
  }

  // The desk's publish, decided before it runs.
  async function checkPublish(exec) {
    if (mode() === 'off' || whoAsked(rt, exec) === 'owner') return undefined
    const botId = await callerOf(exec)
    if (botId === undefined) return undefined
    const work = workKey(exec.arguments?.work_id)
    const at = now()
    const { live } = standing(await records(), at)
    if (live.some(row => row.scope === 'publish' && workKey(row.workId) === work)) return undefined
    const reason = `作品 ${exec.arguments?.work_id ?? '?'} 没有上架放行；请找 ${await releaserText()}，用 ${RELEASE_TOOL} 放行上架（scope: publish）。`
    if (mode() === 'warn') {
      const workId = typeof exec.arguments?.work_id === 'string' && exec.arguments.work_id.trim() ? exec.arguments.work_id.trim() : undefined
      await append({ id: `u-${randomUUID().slice(0, 8)}`, at: beijing(at), action: 'unreleased', scope: 'publish', ...(workId === undefined ? {} : { workId }),
        by: { kind: 'bot', botId, name: botName(botId) }, session: exec.agent?.id, note: reason })
      return undefined
    }
    return reason
  }

  rt.transcribeRelease = { checkTranscription, checkPublish, records, releasers, mode }
  if (typeof ctx.provide === 'function') {
    ctx.effect(() => ctx.provide('museTranscribeRelease', Object.freeze({ check: request => checkTranscription(request) })), 'ds-bot: transcription releases')
  }
  ctx.on('tools/pre-execute', async (exec, next) => {
    const decision = await next()
    if (decision.kind !== 'allow' || typeof exec.name !== 'string' || !exec.name.endsWith(PUBLISH_SUFFIX)) return decision
    await rt.load()
    let reason
    try { reason = await checkPublish(exec) }
    catch (error) { reason = error?.message ?? String(error) }
    return reason === undefined ? decision : { kind: 'deny', reason }
  })

  // Unreleased attempts against the grants in force, a later grant included: one they cover in full is resolved, and stays
  // in the record marked with those grants; what no grant covers is still owed.
  function attempts(rows, live) {
    const owed = [], resolved = []
    for (const row of rows.filter(entry => entry.action === 'unreleased')) {
      const grants = row.scope === 'publish'
        ? live.filter(grant => grant.scope === 'publish' && row.workId !== undefined && workKey(grant.workId) === workKey(row.workId))
        : live.filter(grant => grant.scope === 'transcribe' && typeof grant.project === 'string' && typeof row.project === 'string'
          && (grant.project === row.project || sameDrama(dramaOf(grant.project), dramaOf(row.project))))
      const numbers = episodeNumbers(row.episodes)
      const left = row.scope === 'publish' ? (grants.length > 0 ? [] : [0]) : numbers.filter(number => !grants.some(grant => covers(grant.episodes, number)))
      const by = grants.filter(grant => row.scope === 'publish' || numbers.some(number => covers(grant.episodes, number))).map(grant => grant.id)
      if ((row.scope === 'publish' || numbers.length > 0) && left.length === 0) resolved.push({ ...shown(row), resolved_by: by })
      else owed.push({ ...shown(row), ...(numbers.length > 0 && left.length < numbers.length ? { still_owed_episodes: episodeText(left), partly_resolved_by: by } : {}) })
    }
    return { owed, resolved }
  }

  // One line per drama: its title and work id, the episodes released now, how many episodes are still owed, and its
  // latest grant; publish releases by work id. At most SUMMARY_MAX dramas, newest activity first.
  function summary(rows, live, owed) {
    const groups = []
    const groupOf = project => {
      const drama = dramaOf(project)
      let group = groups.find(entry => sameDrama(entry.drama, drama))
      if (group === undefined) groups.push(group = { drama: { ...drama }, released: [], all: false, owed: new Set(), unnamed: 0,
        latest: undefined, lastAt: Number.NEGATIVE_INFINITY, lastIndex: -1 })
      if (group.drama.id === undefined && drama.id !== undefined) group.drama.id = drama.id
      return group
    }
    for (const [index, row] of rows.entries()) {
      if (row.scope !== 'transcribe' || typeof row.project !== 'string') continue
      const group = groupOf(row.project)
      const parsed = Date.parse(row.at)
      const at = Number.isFinite(parsed) ? parsed : Number.NEGATIVE_INFINITY
      if (at >= group.lastAt) {
        group.lastAt = at
        group.lastIndex = index
      }
    }
    for (const grant of live.filter(row => row.scope === 'transcribe' && typeof row.project === 'string')) {
      const group = groupOf(grant.project)
      if (grant.episodes === 'all') group.all = true
      else group.released.push(...episodeNumbers(grant.episodes))
      group.latest = { id: grant.id, at: grant.at, by: grant.by?.name }
    }
    for (const row of owed.filter(entry => entry.scope === 'transcribe' && typeof entry.project === 'string')) {
      const group = groupOf(row.project)
      const numbers = episodeNumbers(row.episodes)
      if (numbers.length === 0) group.unnamed += 1
      for (const number of row.still_owed_episodes === undefined ? numbers : episodeNumbers(row.still_owed_episodes)) group.owed.add(number)
    }
    // The store appends oldest first and records time to the second. Break equal timestamps by append order.
    groups.sort((a, b) => a.lastAt === b.lastAt ? b.lastIndex - a.lastIndex : b.lastAt - a.lastAt)
    const shelf = new Map()
    for (const grant of live.filter(row => row.scope === 'publish')) shelf.set(workKey(grant.workId), { work_id: grant.workId, released: true, latest_grant: grant.id })
    for (const row of owed.filter(entry => entry.scope === 'publish' && entry.work_id !== undefined)) {
      const key = workKey(row.work_id)
      if (!shelf.has(key)) shelf.set(key, { work_id: row.work_id, released: false, owed: 0 })
      shelf.get(key).owed = (shelf.get(key).owed ?? 0) + 1
    }
    return {
      dramas: groups.slice(0, SUMMARY_MAX).map(group => ({
        drama: group.drama.title, ...(group.drama.id === undefined ? {} : { work_id: `hongguo:${group.drama.id}` }),
        released: group.all ? 'all' : group.released.length === 0 ? '' : episodeText(group.released),
        owed: group.owed.size + group.unnamed, ...(group.latest === undefined ? {} : { latest_grant: group.latest }),
      })),
      dramas_total: groups.length,
      ...(shelf.size === 0 ? {} : { shelf: [...shelf.values()].slice(0, SUMMARY_MAX) }),
    }
  }

  // The dramas in production: those with a transcription grant in force of which at least one released episode has no
  // script in any of its folders (a grant of `all` releases up to the drama's total). Folders of the same drama count as
  // one; a drama whose folders cannot be read counts and is named under `unreadable`. The backlog is `drama_progress`'s:
  // episodes with a raw result and no script; transcriptions still running are not in it, as only audio_transcribe reads
  // its receipts.
  async function production(live) {
    const groups = []
    for (const grant of live.filter(row => row.scope === 'transcribe' && typeof row.project === 'string')) {
      const drama = dramaOf(grant.project)
      let group = groups.find(entry => sameDrama(entry.drama, drama))
      if (group === undefined) groups.push(group = { drama: { ...drama }, name: drama.title || basename(grant.project), folders: new Set(), all: false, released: new Set() })
      if (group.drama.id === undefined && drama.id !== undefined) group.drama.id = drama.id
      group.folders.add(grant.project)
      if (grant.episodes === 'all') group.all = true
      else for (const number of episodeNumbers(grant.episodes)) group.released.add(number)
    }
    const read = await scanReleasedDramas(groups.map(group => [...group.folders]), otherWorkspaces(rt))
    const dramas = [], unreadable = []
    let backlog = 0
    for (const [index, group] of groups.entries()) {
      const drama = read[index]
      if (drama === undefined) {
        dramas.push(group.name)
        unreadable.push(group.name)
        continue
      }
      const released = group.all ? Array.from({ length: drama.total }, (_, at) => at + 1) : [...group.released]
      // A whole drama released before any of it is on disk is in production too.
      if ((group.all && drama.total === 0) || released.some(number => !drama.scripts.has(number))) {
        dramas.push(group.name)
        backlog += drama.backlog.length
      }
    }
    const cap = productionCap()
    const atCap = cap !== undefined && dramas.length >= cap
    return { count: dramas.length, cap: cap ?? 'none', backlog, backlog_cap: backlogCap() ?? 'none', at_cap: atCap,
      ...(atCap ? { note: '到上限了（只提示，不拦）' } : {}), dramas: dramas.slice(0, SUMMARY_MAX), unreadable: unreadable.slice(0, SUMMARY_MAX) }
  }

  const shown = row => ({ id: row.id, at: row.at, action: row.action, scope: row.scope, ...(row.name === undefined ? {} : { drama: row.name }),
    ...(row.project === undefined ? {} : { project: row.project }), ...(row.workId === undefined ? {} : { work_id: row.workId }),
    ...(row.episodes === undefined ? {} : { episodes: Array.isArray(row.episodes) ? episodeText(row.episodes.flatMap(([from, to]) => Array.from({ length: to - from + 1 }, (_, index) => from + index))) : row.episodes }),
    ...(row.from === undefined ? {} : { from: row.from }), ...(row.revokes === undefined ? {} : { revokes: row.revokes }),
    by: row.by?.name, ...(row.note === undefined ? {} : { note: row.note }) })

  // The tool is offered only where the Host turned releases on, so a Muse that never uses them shows no new tool.
  if (mode0 !== 'off') rt.teamTools.push(defineTool({
    name: RELEASE_TOOL,
    description: 'Transcription releases: which episodes of which drama may be transcribed (paid speech recognition through audio_transcribe start), and which dramas may be put on the shelf (drama_publish). "grant" releases episodes (scope transcribe, the default) or a whole drama for the shelf (scope publish, with work_id), and answers already, making nothing, when unrevoked grants cover all of it from the requested start time; "revoke" withdraws a grant by its id and stops later submissions only; "list" alone gives one line per drama (released episodes, how many are still owed, the latest grant); "list" with project, or with detail, gives every grant, revocation and unreleased attempt of that drama (or of all, with detail), still owed apart from those a grant now covers, in pages; ask for detail one drama at a time; "gate" reads the team-wide hold (停批) with its recent changes, and with gate open or hold (hold needs a note giving the reason) sets it: under enforce a hold refuses every transcription submission from a Bot, released or not, until it is open again; "settings" reads the mode, who may release and the per-drama backlog limit (episodes with a raw result and no script; a submission that would push a drama past it is refused under enforce) and the production limit (production_cap, the most dramas in production at once, shown only and never refusing), and only the person typing in Muse changes them. "list" also shows the current hold, and alone it starts with production: the dramas in production (a grant in force with at least one released episode without a script; folders that cannot be read count and are named under unreadable), their summed backlog, both limits and whether the production limit is reached. Only the person and the Bots on the release list may grant or revoke; the record names who did it and when.',
    parameters: {
      action: { type: 'string', required: true, enum: ['grant', 'revoke', 'list', 'gate', 'settings'], description: 'What to do' },
      project: { type: 'string', description: 'grant (transcribe): the drama folder, the project passed to audio_transcribe; list: narrow to one drama' },
      episodes: { type: 'string', description: 'grant (transcribe): episodes such as 1-12,15, or all' },
      scope: { type: 'string', enum: ['transcribe', 'publish'], description: 'grant: transcribe (default) or publish' },
      work_id: { type: 'string', description: 'grant (publish): the work id drama_publish takes, such as hongguo:7653082592249400382' },
      from: { type: 'string', description: 'grant: when the release starts, ISO time with zone such as 2026-11-30T10:00+08:00; omitted, at once' },
      id: { type: 'string', description: 'revoke: the grant id' },
      note: { type: 'string', description: 'grant/revoke/gate: one line on why' },
      gate: { type: 'string', enum: ['open', 'hold'], description: 'gate: open to let submissions go ahead, hold to stop them all; omitted, gate only reads' },
      backlog_cap: { type: 'integer', description: 'settings: the most episodes one drama may have with a raw result and no script after a submission; 0 removes the limit' },
      production_cap: { type: 'integer', description: 'settings: the most dramas the team means to have in production at once, shown on list and never refusing; 0 removes it' },
      mode: { type: 'string', enum: RELEASE_MODES, description: 'settings: off, warn (record unreleased calls, let them go ahead) or enforce (refuse them)' },
      releasers: { type: 'array', items: { type: 'string' }, description: 'settings: the Bot names that may release, replacing the list' },
      force: { type: 'boolean', description: 'grant: make the grant even when unrevoked grants already cover all of it; without it such a grant answers already with those grants' },
      detail: { type: 'boolean', description: 'list: true for every grant and unreleased attempt, in pages; without it and without project, one line per drama' },
      page: { type: 'integer', description: `list with project or detail: the page, ${DETAIL_PAGE} rows per list per page; 1 by default` },
    },
    output,
    async execute(args, exec) {
      await rt.load()
      const at = now()
      if (args.action === 'settings') {
        const change = args.mode !== undefined || args.releasers !== undefined || args.backlog_cap !== undefined || args.production_cap !== undefined
        if (change) {
          if (!ownerInMuse(rt, exec)) return JSON.stringify({ state: 'refused', reason: '只有主理人在 Muse 里亲手打字，或在 Bot 自己的私聊里点卡答复时，能改放行设置。' })
          while (savingPrefs !== undefined) await savingPrefs
          const next = { ...prefs() }
          if (args.mode !== undefined) next.mode = args.mode
          if (args.backlog_cap !== undefined) {
            if (!Number.isSafeInteger(args.backlog_cap) || args.backlog_cap < 0 || args.backlog_cap > 1000) return JSON.stringify({ state: 'refused', reason: 'backlog_cap 要写 0 到 1000 的整数，0 表示不限。' })
            if (args.backlog_cap === 0) delete next.backlogCap
            else next.backlogCap = args.backlog_cap
          }
          if (args.production_cap !== undefined) {
            if (!Number.isSafeInteger(args.production_cap) || args.production_cap < 0 || args.production_cap > 1000) return JSON.stringify({ state: 'refused', reason: 'production_cap 要写 0 到 1000 的整数，0 表示不设。' })
            if (args.production_cap === 0) delete next.productionCap
            else next.productionCap = args.production_cap
          }
          if (args.releasers !== undefined) {
            const bots = Object.values(rt.state.bots ?? {})
            const unknown = args.releasers.filter(name => !bots.some(bot => bot.name === name || bot.id === name))
            if (unknown.length > 0) return JSON.stringify({ state: 'refused', reason: `没有叫 ${unknown.join('、')} 的 Bot。` })
            next.releasers = args.releasers.map(name => bots.find(bot => bot.name === name || bot.id === name).id)
          }
          const refused = readOnlyRefusal()
          if (refused !== undefined) return refused
          await saveRequiredPrefs(next)
        }
        return JSON.stringify({ state: 'done', mode: mode(), releasers: (await releasers()).map(botName), person_always: true,
          backlog_cap: backlogCap() ?? 'none', production_cap: productionCap() ?? 'none', gate: gateShown() })
      }
      if (args.action === 'list') {
        const rows = await records()
        const root = args.project === undefined ? undefined : await projectOf(exec, args.project)
        const drama = root === undefined ? undefined : dramaOf(root)
        const relevant = rows.filter(row => drama === undefined
          || typeof row.project === 'string' && (row.project === root || sameDrama(dramaOf(row.project), drama)))
        const { live, waiting } = standing(relevant, at)
        const { owed, resolved } = attempts(relevant, live)
        // Without a drama or `detail`, one line per drama, so a coordinator's chat does not fill with every row.
        if (root === undefined && args.detail !== true) {
          return JSON.stringify({ state: 'done', mode: mode(), gate: gateShown(), sampled_at: beijing(at), production: await production(live), ...summary(relevant, live, owed),
            next: '要看某部剧的每条放行和未放行记录：list 带上 project（那部剧的目录）；要看全部明细：list 加 detail: true，用 page 翻页。' })
        }
        const page = Number.isSafeInteger(args.page) && args.page > 0 ? args.page : 1
        const paged = list => {
          const start = (page - 1) * DETAIL_PAGE
          return { rows: list.slice(start, start + DETAIL_PAGE), total: list.length }
        }
        const sections = {
          in_force: paged(live.map(shown)), not_yet: paged(waiting.map(shown)),
          revoked: paged(relevant.filter(row => row.action === 'revoke').map(shown)),
          unreleased_owed: paged(owed), unreleased_resolved: paged(resolved),
        }
        const more = Object.values(sections).some(section => section.total > page * DETAIL_PAGE)
        return JSON.stringify({ state: 'done', mode: mode(), gate: gateShown(), sampled_at: beijing(at), page, page_size: DETAIL_PAGE,
          ...Object.fromEntries(Object.entries(sections).map(([key, section]) => [key, section.rows])),
          totals: Object.fromEntries(Object.entries(sections).map(([key, section]) => [key, section.total])),
          revoked_grants: sections.revoked.rows.flatMap(row => typeof row.revokes === 'string' ? [row.revokes] : []),
          ...(more ? { next_page: page + 1 } : {}) })
      }
      if (args.action === 'gate' && args.gate === undefined) {
        return JSON.stringify({ state: 'done', gate: gateShown(), changes: (prefs().gateLog ?? []).slice(-DETAIL_PAGE).reverse() })
      }
      const actor = await actorOf(exec)
      if (actor === undefined) return JSON.stringify({ state: 'refused', reason: `只有 ${await releaserText()} 能放行、撤回、停批或恢复。` })
      if (args.action === 'gate') {
        if (!['open', 'hold'].includes(args.gate)) return JSON.stringify({ state: 'refused', reason: 'gate 只能是 open 或 hold。' })
        const reason = typeof args.note === 'string' && args.note.trim() ? args.note.trim().slice(0, 400) : undefined
        if (args.gate === 'hold' && reason === undefined) return JSON.stringify({ state: 'refused', reason: '停批要在 note 里写理由，例如「积压 26，超过 20」。' })
        while (savingPrefs !== undefined) await savingPrefs
        const previous = gate().state
        if (previous === args.gate) return JSON.stringify({ state: 'already', gate: gateShown() })
        const entry = { state: args.gate, at: beijing(at), by: actor.name, ...(reason === undefined ? {} : { reason }) }
        const refused = readOnlyRefusal()
        if (refused !== undefined) return refused
        await saveRequiredPrefs({ ...prefs(), gate: entry, gateLog: [...(prefs().gateLog ?? []), entry].slice(-GATE_LOG_MAX) })
        return JSON.stringify({ state: 'done', previous, gate: gateShown() })
      }
      const by = { kind: actor.kind, name: actor.name, ...(actor.botId === undefined ? {} : { botId: actor.botId }), ...(actor.via === undefined ? {} : { via: actor.via }) }
      if (args.action === 'revoke') {
        const rows = await records()
        const grant = rows.find(row => row.action === 'grant' && row.id === args.id)
        if (grant === undefined) return JSON.stringify({ state: 'refused', reason: `没有编号为 ${args.id ?? '?'} 的放行。` })
        if (rows.some(row => row.action === 'revoke' && row.revokes === grant.id)) return JSON.stringify({ state: 'refused', reason: `${grant.id} 已经撤回过了。` })
        const row = await append({ id: `x-${randomUUID().slice(0, 8)}`, at: beijing(at), action: 'revoke', revokes: grant.id, scope: grant.scope,
          ...(grant.project === undefined ? {} : { project: grant.project, name: grant.name }), ...(grant.workId === undefined ? {} : { workId: grant.workId }),
          by, session: actor.session, ...(args.note ? { note: String(args.note).slice(0, 400) } : {}) })
        return JSON.stringify({ state: 'done', revoked: shown(row), note: '撤回只挡之后的提交，已经提交的不取消。' })
      }
      // grant
      const scope = args.scope ?? 'transcribe'
      let from
      if (args.from !== undefined) {
        const parsed = Date.parse(args.from)
        if (!Number.isFinite(parsed) || !/[zZ]|[+-]\d{2}:?\d{2}$/u.test(args.from)) return JSON.stringify({ state: 'refused', reason: 'from 要写成带时区的时间，例如 2026-11-30T10:00+08:00。' })
        from = beijing(parsed)
      }
      const common = { id: `r-${randomUUID().slice(0, 8)}`, at: beijing(at), action: 'grant', scope, ...(from === undefined ? {} : { from }), by, session: actor.session,
        ...(args.note ? { note: String(args.note).slice(0, 400) } : {}) }
      const startsAt = from === undefined ? at : Date.parse(from)
      const standingGrants = async () => standing(await records(), startsAt).live
      const already = covering => JSON.stringify({ state: 'already', covered_by: covering.map(shown),
        reason: `这些已经放行过了（${covering.map(row => row.id).join('、')}），没有再落一条；确实要再放行一次，带 force: true。` })
      if (scope === 'publish') {
        if (typeof args.work_id !== 'string' || !workKey(args.work_id)) return JSON.stringify({ state: 'refused', reason: '上架放行要写 work_id。' })
        if (args.force !== true) {
          const covering = (await standingGrants()).filter(row => row.scope === 'publish' && workKey(row.workId) === workKey(args.work_id))
          if (covering.length > 0) return already(covering)
        }
        const row = await append({ ...common, workId: args.work_id.trim(), ...(args.project === undefined ? {} : { project: await projectOf(exec, args.project), name: basename(await projectOf(exec, args.project)) }) })
        return JSON.stringify({ state: 'done', granted: shown(row) })
      }
      let episodes
      try { episodes = parseEpisodes(args.episodes) }
      catch (error) { return JSON.stringify({ state: 'refused', reason: error.message }) }
      const project = await projectOf(exec, args.project)
      const folder = await stat(project).catch(() => undefined)
      if (folder?.isDirectory() !== true) {
        return JSON.stringify({ state: 'refused', reason: `没有这个目录：${project}。project 填提交转写时 audio_transcribe 用的那个剧目录。` })
      }
      const drama = dramaOf(project)
      if (args.force !== true) {
        const sameDramaGrants = (await standingGrants()).filter(row => row.scope === 'transcribe' && typeof row.project === 'string'
          && (row.project === project || sameDrama(dramaOf(row.project), drama)))
        const wanted = episodes === 'all' ? undefined : episodeNumbers(episodes)
        const covering = wanted === undefined
          ? sameDramaGrants.filter(row => row.episodes === 'all')
          : sameDramaGrants.filter(row => wanted.some(number => covers(row.episodes, number)))
        const full = wanted === undefined ? covering.length > 0 : wanted.every(number => covering.some(row => covers(row.episodes, number)))
        if (full) return already(covering)
      }
      const hasSource = await stat(join(project, '原片')).then(entry => entry.isDirectory(), () => false)
        || await stat(join(project, '原片-已移到TOS.json')).then(entry => entry.isFile(), () => false)
      const row = await append({ ...common, project, name: drama.title || basename(project), ...(drama.id === undefined ? {} : { workId: `hongguo:${drama.id}` }), episodes })
      return JSON.stringify({ state: 'done', granted: shown(row), mode: mode(),
        covers: drama.id === undefined ? `所有剧名为「${drama.title}」的剧目录` : `红果编号 ${drama.id} 的剧目录，以及没有写编号、剧名为「${drama.title}」的剧目录`,
        ...(hasSource ? {} : { warning: '这个目录里没有 原片/，也没有挪到 TOS 的记录；确认它就是提交转写的那个剧目录。' }) })
    },
  }))
}
