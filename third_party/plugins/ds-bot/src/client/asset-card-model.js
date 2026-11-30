// The asset card in a Bot's chat (tool `muse_asset_card`): what the host's card file says, made into what the card shows, and
// the words the card sends the Bot or puts in the message box. No React and no network here, so a test can run it without a browser.

export const ASSET_TOOL = 'muse_asset_card'

/** The kinds of asset, in the order the card shows them; the colour names the kind. */
export const CATEGORIES = [
  { key: 'character', label: 'Characters', color: 'var(--bt-asset-character)' },
  { key: 'scene', label: 'Scenes', color: 'var(--bt-asset-scene)' },
  { key: 'prop', label: 'Props', color: 'var(--bt-asset-prop)' },
  { key: 'poster', label: 'Posters', color: 'var(--bt-asset-poster)' },
]

/** The kind's word in a message to the Bot, whatever the language of the screen. */
const WORDS = { character: '角色', scene: '场景', prop: '道具', poster: '海报' }

/**
 * Where an asset is: being made while any version is, made once any version is, failed when its last try failed.
 * @param {{ versions: readonly { state: string }[] }} item - The asset.
 * @returns {'not-made' | 'making' | 'done' | 'failed'} Its state.
 */
export function stateOf(item) {
  if (item.versions.some(version => version.state === 'making')) return 'making'
  if (item.versions.some(version => version.state === 'done')) return 'done'
  return item.versions.length === 0 ? 'not-made' : 'failed'
}

/**
 * The made versions of an asset, oldest first.
 * @param {{ versions: readonly object[] }} item - The asset.
 * @returns {object[]} The versions with a saved image.
 */
export function madeOf(item) {
  return item.versions.filter(version => version.state === 'done' && typeof version.file === 'string')
}

/**
 * The version in use: the one picked, else the newest made one.
 * @param {{ picked?: number, versions: readonly object[] }} item - The asset.
 * @returns {object | undefined} The version, or nothing before any is made.
 */
export function pickedOf(item) {
  const made = madeOf(item)
  return made.find(version => version.n === item.picked) ?? made.at(-1)
}

/**
 * What the made versions of an asset cost, in fen: the recorded cost, else the quote they were submitted at.
 * @param {{ versions: readonly object[] }} item - The asset.
 * @returns {number} The sum.
 */
export function spentOf(item) {
  return item.versions.reduce((sum, version) => sum + (version.state === 'done' ? version.cost_fen ?? version.quote_fen ?? 0 : 0), 0)
}

/**
 * What the card counts: how many are made, what they cost, and what is left with its quote.
 * @param {{ items: readonly object[] }} card - The card.
 * @returns {{ total: number, done: number, spent: number, open: object[], openFen: number | null, byCategory: Record<string, { total: number, done: number }> }}
 *   `open` are the assets not made yet or whose last try failed; `openFen` is null when any of them has no quote.
 */
export function summaryOf(card) {
  const byCategory = Object.fromEntries(CATEGORIES.map(category => [category.key, { total: 0, done: 0 }]))
  for (const item of card.items) {
    const count = byCategory[item.category]
    if (count === undefined) continue
    count.total += 1
    if (stateOf(item) === 'done') count.done += 1
  }
  const open = card.items.filter(item => ['not-made', 'failed'].includes(stateOf(item)))
  return {
    total: card.items.length, done: card.items.filter(item => stateOf(item) === 'done').length,
    spent: card.items.reduce((sum, item) => sum + spentOf(item), 0), open,
    openFen: open.some(item => typeof item.quote_fen !== 'number') ? null : open.reduce((sum, item) => sum + item.quote_fen, 0), byCategory,
  }
}

/**
 * An amount for the screen.
 * @param {number | null | undefined} fen - The amount in fen.
 * @returns {string | null} `¥1.20`, or null when it is not known.
 */
export function money(fen) {
  return typeof fen === 'number' ? `¥${(fen / 100).toFixed(2)}` : null
}

/**
 * The aspect ratio a picture of this asset is drawn at.
 * @param {{ category: string, ratio?: string }} item - The asset.
 * @returns {string} A CSS aspect ratio such as `9 / 16`.
 */
export function aspectOf(item) {
  const [width, height] = (item.ratio ?? (item.category === 'poster' ? '9:16' : '16:9')).split(':')
  return `${width} / ${height}`
}

/**
 * A request key for one press of a generate button; the Bot passes it on, so a repeat of the same message cannot charge twice.
 * @param {number} [now] - The time of the press.
 * @returns {string} Letters, digits and `-`, at most 50 characters.
 */
export function requestIdOf(now = Date.now()) {
  return `asset-${now.toString(36)}`
}

/**
 * The message that asks the Bot to make images for the card. The spend goes through the owner's money rule in the tool.
 * @param {{ project: string, items: readonly { id: string, category: string, name: string }[], fen: number | null, requestId: string }} request
 * @returns {string} The user message.
 */
export function generateText({ project, items, fen, requestId }) {
  const names = items.slice(0, 8).map(item => `${WORDS[item.category] ?? ''}「${item.name}」`).join('、') + (items.length > 8 ? ` 等 ${items.length} 个` : '')
  const price = typeof fen === 'number' ? `，报价约 ${money(fen)}` : ''
  return `在资产卡里出图：${names}${price}。调用 muse_asset_generate（project=${project}，ids=${JSON.stringify(items.map(item => item.id))}，`
    + `request_id=${requestId}），每个出一版新图；提交后卡片会自己显示出好的图，不用再做别的。`
}

/**
 * What quoting an asset puts in the message box: the text the Bot reads, and the short label the box shows.
 * @param {{ id: string, category: string, name: string }} item - The asset.
 * @param {{ n: number, file: string } | undefined} version - The version shown, when one is made.
 * @returns {{ text: string, summary: { label: string, title: string, body: string } }}
 */
export function quoteOf(item, version) {
  const word = WORDS[item.category] ?? ''
  const which = version === undefined ? '（还没出图）' : ` 第 ${version.n} 版（${version.file}）`
  return {
    text: `资产卡里的${word}「${item.name}」${which}，资产编号 ${item.id}`,
    summary: { label: word, title: item.name, body: version === undefined ? item.name : `${item.name} v${version.n}` },
  }
}
