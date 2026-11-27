/**
 * Copy for settings, cards and previews: one dictionary per language with `{name}`
 * placeholders. The interface follows the host's locale service where there is
 * one (`ctx.locale`, read as dsh-ads does), else the page language; any
 * locale other than English reads Chinese.
 */

import type { StyleId } from '../style.ts'
import type { HostObservable, InjectFace } from '@deepseek-ai/dsh-client-ui-slots'

/** Every key the page reads. */
export type SettingsKey = keyof typeof EN

/** English copy and key source. */
export const EN = {
  visualize: 'Visualize',
  rendering: 'Rendering…',
  failed: 'Visualization failed',
  openWindow: 'Open in new window',
  loadingImages: 'Loading images…',
  openPage: 'Open page',
  showHere: 'Show here',
  collapse: 'Collapse',
  standalonePage: 'Standalone page',
  streamingPreview: 'Visualize · streaming preview',
  composing: 'Visualize · composing…',
  streamingTitle: 'Visualization streaming preview',
  keptDraft: 'The composer already has a draft, reference, or attachment, so the card’s text was not inserted',
  pressDraft: '(Pressed {label} on the card) Call {tool} with these values, unchanged:\n{values}',
  pressLine: '- {name}: {value}',
  pressNone: '(no values)',
  pressYes: 'yes',
  pressNo: 'no',
  pressListJoin: ', ',
  pressButton: 'a button',
  pressDrafted: 'It is in the message box: read it, then send it.',
  pressNotPressed: 'Press it in the card yourself.',
  pressTooSoon: 'Just put in. Wait a moment before pressing again.',
  pressUnavailable: 'This card cannot fill the message box here.',
  styleHeading: 'Card style',
  styleIntro: 'New cards use this style. Cards already in a conversation keep the style they were made in.',
  'style.whale': 'Whale',
  'style.whale.desc': 'Matches the dsh interface',
  'style.editorial': 'Editorial',
  'style.editorial.desc': 'Headline states the finding, one story line',
  'style.paper': 'Paper',
  'style.paper.desc': 'Like a figure in a paper',
  'style.sketch': 'Sketch',
  'style.sketch.desc': 'Hand drawn, like a whiteboard',
  'style.terminal': 'Terminal',
  'style.terminal.desc': 'Monospaced, like a terminal',
  defaultTag: 'Default',
  saving: 'Saving…',
  saved: 'Saved. The next card uses {style}.',
  saveFailed: 'Could not save the style. Try again.',
  readOnly: 'This profile cannot be edited from here.',
  overridden: 'Set in your profile',
  reset: 'Use the default',
  unavailableTitle: 'This dsh cannot change the card style here',
  unavailableBody: 'Set it in {path} instead:',
  previewTitle: 'Signups up 18% this week',
  previewNote: 'Weekly signups, last 8 weeks',
  filesHeading: 'Custom style files',
  filesIntro: 'Notes the model reads after the built-in style, such as colours or wording to prefer. The workspace file is read last. Each file counts up to {max} bytes.',
  globalFile: 'All workspaces',
  workspaceFile: 'Workspace',
  workspacePick: 'Workspace',
  fileExists: 'Exists',
  fileMissing: 'Not created',
  fileBlocked: 'This path is a link or not a regular file, so it cannot be edited here.',
  bytes: '{bytes} / {max} bytes',
  tooLarge: 'Over the {max}-byte limit by {over} bytes.',
  saveFile: 'Save',
  fileSaved: 'Saved. It applies from the next skill load.',
  fileRemoved: 'Saved empty, so the file was removed.',
  fileSaveFailed: 'Could not save the file: {reason}',
  filesUnavailable: 'This dsh cannot edit the files here. Edit them directly:',
  filesLoading: 'Loading style files…',
  placeholder: 'For example: use teal for the accent, label axes in English.',
} as const

/** Chinese copy. */
export const ZH: Record<SettingsKey, string> = {
  visualize: '可视化',
  rendering: '正在生成…',
  failed: '可视化生成失败',
  openWindow: '在新窗口打开',
  loadingImages: '正在载入图片…',
  openPage: '打开页面',
  showHere: '在对话中展开',
  collapse: '收起',
  standalonePage: '独立页面',
  streamingPreview: '可视化 · 实时预览',
  composing: '可视化 · 正在生成…',
  streamingTitle: '可视化实时预览',
  keptDraft: '输入框里已有草稿、引用或附件，卡片的内容没有写入',
  pressDraft: '（在卡片上按了「{label}」）请用这些值调用 {tool}，值不要改：\n{values}',
  pressLine: '- {name}：{value}',
  pressNone: '（没有填值）',
  pressYes: '是',
  pressNo: '否',
  pressListJoin: '、',
  pressButton: '卡上的按钮',
  pressDrafted: '已放进输入框，看过后按发送',
  pressNotPressed: '要在卡上亲手按一下',
  pressTooSoon: '刚放进去过，稍等一下再按',
  pressUnavailable: '这里的卡没法往输入框放字',
  styleHeading: '卡片风格',
  styleIntro: '新生成的卡片用这个风格。对话里已有的卡片保持它生成时的风格。',
  'style.whale': '鲸蓝',
  'style.whale.desc': '和 dsh 界面一致',
  'style.editorial': '报刊',
  'style.editorial.desc': '标题写结论，一条主线',
  'style.paper': '论文',
  'style.paper.desc': '论文插图式',
  'style.sketch': '手绘',
  'style.sketch.desc': '白板手绘',
  'style.terminal': '终端',
  'style.terminal.desc': '等宽终端风',
  defaultTag: '默认',
  saving: '保存中…',
  saved: '已保存，下一张卡片用「{style}」。',
  saveFailed: '风格没有保存成功，请重试。',
  readOnly: '这个配置不能在这里修改。',
  overridden: '已在配置中设置',
  reset: '恢复默认',
  unavailableTitle: '这个版本的 dsh 不能在这里切换卡片风格',
  unavailableBody: '请在 {path} 里设置：',
  previewTitle: '本周注册量上涨 18%',
  previewNote: '近 8 周每周注册量',
  filesHeading: '自定义风格文件',
  filesIntro: '模型在内置风格之后读的补充说明，比如偏好的颜色或措辞；工作区文件最后读。每个文件最多计入 {max} 字节。',
  globalFile: '所有工作区',
  workspaceFile: '工作区',
  workspacePick: '工作区',
  fileExists: '已存在',
  fileMissing: '未创建',
  fileBlocked: '这个路径是链接或不是普通文件，不能在这里编辑。',
  bytes: '{bytes} / {max} 字节',
  tooLarge: '超出 {max} 字节上限 {over} 字节。',
  saveFile: '保存',
  fileSaved: '已保存，下次加载 skill 时生效。',
  fileRemoved: '内容为空，已删除该文件。',
  fileSaveFailed: '文件没有保存成功：{reason}',
  filesUnavailable: '这个版本的 dsh 不能在这里编辑这些文件，请直接编辑：',
  filesLoading: '正在读取风格文件…',
  placeholder: '例如：强调色用青绿色，坐标轴标签用英文。',
}

/** The two languages the page ships. */
export type SettingsLang = 'zh' | 'en'

/** Renderer-bound locale selector used by card and preview registrations. */
export type VisualizeLocaleInjected = Partial<InjectFace<{ hooks: { visualizeLocale: HostObservable<{ active: string }> } }>>

/**
 * Resolve the optional locale source for renderer-bound selectors.
 * @param host - Client context providing the locale service.
 * @returns A hooks compartment, or an empty object on older hosts.
 */
export function localeInjection(host: { get(name: string): unknown }) {
  const source = host.get('locale') as HostObservable<{ active: string }> | undefined
  return typeof source?.getSnapshot === 'function' && typeof source.subscribe === 'function'
    ? { hooks: { visualizeLocale: source } } : {}
}

/**
 * Read the language for an event handler without retaining a stale locale.
 * @param host - Client context providing the locale service.
 * @returns The active supported language, falling back to the page language.
 */
export function hostLanguage(host: { get(name: string): unknown }): SettingsLang {
  const active = localeInjection(host).hooks?.visualizeLocale.getSnapshot().active
  return active === undefined ? documentLang() : settingsLang(active)
}

/** A translate function over the page's keys. */
export type Translate = (key: SettingsKey, params?: Record<string, string | number>) => string

/**
 * Map a host locale id to the page's language.
 * @param active - the host's active locale id, if known.
 * @returns English only for an `en` locale; everything else reads Chinese.
 */
export function settingsLang(active: string | undefined): SettingsLang {
  return active !== undefined && active.toLowerCase().startsWith('en') ? 'en' : 'zh'
}

/**
 * The page language without a locale service, from the document.
 * @returns the language.
 */
export function documentLang(): SettingsLang {
  const lang = typeof document === 'undefined' ? '' : document.documentElement.lang
  return lang === '' ? 'zh' : settingsLang(lang)
}

/** Fill `{name}` placeholders. */
function fill(text: string, params: Record<string, string | number> | undefined): string {
  return params === undefined ? text : text.replace(/\{(\w+)\}/gu, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match)
}

/**
 * Build the translate function for one language.
 * @param lang - the language.
 * @returns the translate function.
 */
export function translator(lang: SettingsLang): Translate {
  const dict: Record<SettingsKey, string> = lang === 'en' ? EN : ZH
  return (key, params) => fill(dict[key], params)
}

/** The display name of a style. */
export function styleName(t: Translate, id: StyleId): string {
  return t(`style.${id}`)
}
