/**
 * The words the edit card shows, by language. The card runs in a frame of its own, outside the page's locale service, so it picks
 * the language the page gives it and falls back to English; keys are the English text, as in DS Bot's dictionaries.
 *
 * @module
 */

/** Every text the card shows, in English. */
const EN = {
  'Episode {n}': 'Episode {n}',
  Episodes: 'Episodes',
  Play: 'Play',
  Pause: 'Pause',
  Export: 'Export',
  'Export video': 'Export video',
  'Export 剪映 draft': 'Export 剪映 draft',
  'Exporting…': 'Exporting…',
  'Making the draft…': 'Making the draft…',
  Open: 'Open',
  'Show in Finder': 'Show in Finder',
  'Show in folder': 'Show in folder',
  Regenerate: 'Regenerate',
  Transition: 'Transition',
  None: 'None',
  Subtitles: 'Subtitles',
  Start: 'Start',
  End: 'End',
  'Subtitle text': 'Subtitle text',
  'Start again': 'Start again',
  'The video of this episode changed after it was cut; the cut may not match the picture': 'The video of this episode changed after it was cut; the cut may not match the picture',
  'Content made by AI': 'Content made by AI',
  'Close': 'Close',
} as const

/** A text key of the card. */
export type CopyKey = keyof typeof EN

const ZH: Readonly<Record<CopyKey, string>> = {
  'Episode {n}': '第 {n} 集',
  Episodes: '集数',
  Play: '播放',
  Pause: '暂停',
  Export: '导出',
  'Export video': '导出视频',
  'Export 剪映 draft': '导出剪映草稿',
  'Exporting…': '正在导出…',
  'Making the draft…': '正在出草稿…',
  Open: '打开',
  'Show in Finder': '在访达中显示',
  'Show in folder': '在文件夹中显示',
  Regenerate: '重新生成',
  Transition: '转场',
  None: '无',
  Subtitles: '字幕',
  Start: '开始',
  End: '结束',
  'Subtitle text': '字幕文字',
  'Start again': '重新开始',
  'The video of this episode changed after it was cut; the cut may not match the picture': '这一集的视频在剪辑之后变过了，剪辑可能对不上画面',
  'Content made by AI': '内容由AI生成',
  Close: '关闭',
}

/** A function that gives the card's text in one language. */
export type Translate = (key: CopyKey, params?: Readonly<Record<string, string | number>>) => string

/**
 * The card's words in a language.
 * @param language - A language tag such as `zh-CN` or `en`; anything that is not Chinese reads English.
 * @returns The lookup, which fills `{name}` placeholders from its params.
 */
export function copyFor(language: string | undefined): Translate {
  const table: Readonly<Record<CopyKey, string>> = (language ?? '').toLowerCase().startsWith('zh') ? ZH : EN
  return (key, params) => table[key].replace(/\{(\w+)\}/gu, (whole, name: string) => (params !== undefined && Object.hasOwn(params, name) ? String(params[name]) : whole))
}
