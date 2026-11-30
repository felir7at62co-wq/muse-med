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
  Undo: 'Undo',
  Redo: 'Redo',
  Quote: 'Quote',
  'Quote the episode': 'Quote the episode',
  Music: 'Music',
  'Sound effects': 'Sound effects',
  Effects: 'Effects',
  Transitions: 'Transitions',
  Picture: 'Picture',
  'From {s}s on': 'From {s}s on',
  'At {s}s': 'At {s}s',
  'Pick a segment first': 'Pick a segment first',
  'To segment {n}': 'To segment {n}',
  Use: 'Use',
  Listen: 'Listen',
  'Music volume': 'Music volume',
  'Original sound volume': 'Original sound volume',
  Remove: 'Remove',
  'Split at the playhead': 'Split at the playhead',
  Delete: 'Delete',
  'Zhuque Fangsong': 'Zhuque Fangsong',
  'The library could not be read: {reason}': 'The library could not be read: {reason}',
  '{name} could not be added: {reason}': '{name} could not be added: {reason}',
  'Try again': 'Try again',
  Watermark: 'Watermark',
  'To the end': 'To the end',
  Place: 'Place',
  Size: 'Size',
  'Bottom right': 'Bottom right',
  'Bottom left': 'Bottom left',
  'Top right': 'Top right',
  'Top left': 'Top left',
  Small: 'Small',
  Medium: 'Medium',
  Large: 'Large',
  'Joined when exported': 'Joined when exported',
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
  Undo: '撤销',
  Redo: '重做',
  Quote: '引用',
  'Quote the episode': '引用整集',
  Music: '配乐',
  'Sound effects': '音效',
  Effects: '特效',
  Transitions: '转场',
  Picture: '画面',
  'From {s}s on': '从 {s}s 起换',
  'At {s}s': '加在 {s}s',
  'Pick a segment first': '先选一段',
  'To segment {n}': '加到第 {n} 段',
  Use: '用这首',
  Listen: '试听',
  'Music volume': '配乐音量',
  'Original sound volume': '原声音量',
  Remove: '去掉',
  'Split at the playhead': '在播放头处剪开',
  Delete: '删除',
  'Zhuque Fangsong': '朱雀仿宋',
  'The library could not be read: {reason}': '曲库读不到：{reason}',
  '{name} could not be added: {reason}': '「{name}」没加上：{reason}',
  'Try again': '再试一次',
  Watermark: '水印',
  'To the end': '到结尾',
  Place: '位置',
  Size: '大小',
  'Bottom right': '右下',
  'Bottom left': '左下',
  'Top right': '右上',
  'Top left': '左上',
  Small: '小',
  Medium: '中',
  Large: '大',
  'Joined when exported': '导出时会合上',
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
