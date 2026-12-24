/** Verify speaker-specific voice references on the actual frozen provider card. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isHappyWan480p, storyboardMaterials } from '@deepseek-ai/dsh-jubian-api'
import type { NativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import { assertAudioNotHeld, sameAudioSource } from './audio-source.ts'

type Row = Record<string, unknown>
type Status = 'bound' | 'missing' | 'bind_existing' | 'identify_period' | 'identify_speaker'
const statusPriority: Record<Status, number> = { bound: 0, missing: 1, bind_existing: 2, identify_period: 3, identify_speaker: 4 }

const offscreenDirection = /(?:\bOS\b|\bVO\b|心声|内心|画外|旁白|电话(?:中|音|声|里|那[边头端]|另一[端头]|滤镜|失真)|听筒(?:中|里|音)|免提(?:声|音|中)|远端人声)/iu
const unsuitableSample = /(?:^|[，,、\s])(?:电话|通话|听筒|免提|扬声器|对讲机)|电流音|录音回放|变声|失真|混响|齐声|合声|多人(?:混音|同时|重叠)|人声重叠|叠音/u
const innerVoice = /\bOS\b|心声|内心/iu
const mixedVoice = /齐声|合声|同声|人声重叠|叠音|混音|(?:多人|[两二三]人).{0,8}(?:同时|重叠)|同时(?:说|开口|发声|讲话)|录音回放/u
const anonymousVoice = /(?:^|[。；;])[ \t]*(?:旁白|解说|画外(?:音|声)|VO|OS)\s*[:：]\s*[“"「『]/imu
const bindingRequired = new RegExp([
  /克隆|仿声|真人.{0,12}(?:声线|声音|音色)/u.source,
  /(?:指定|沿用|复用|保持)(?:同[一1]|原有|原来的?)?的?(?:声线|音色|参考音|原声)/u.source,
  /(?:先|须|必须|务必|只能|需要).{0,12}(?:绑定|声线|音色|参考音|原声)/u.source,
  /(?:声线|音色|声音).{0,8}(?:不得|不能)更换/u.source,
].join('|'), 'u')
const sceneConstraint = new RegExp(mixedVoice.source + '|' + bindingRequired.source, 'u')
const promptHeading = /^(?:【([^】]+)】|#{1,6}\s+([^：:]+)|\*\*([^*]+)\*\*|配音指令|配音台词|对白台词)\s*[：:]?$/u
const numberedShotHeading = /^(?:镜头|分镜|shot)\s*[\d一二三四五六七八九十百零〇]+\s*(?:[（(][^）)]*[）)]\s*)?[：:]/iu
const nativeShotHeading = /^(?:【(?:镜头|分镜)[ \t]*\d+】|(?:镜头|分镜|shot)[ \t]*\d+[ \t]*[：:])/iu
const nativeVoiceType = /^[ \t]*(?:发声类型|语音类型)[ \t]*[：:][ \t]*([^\r\n]+)$/gmu
const nativeDialogue = /^[ \t]*(?:台词|对白)[ \t]*[：:][ \t]*([^\r\n]+)/gmu
const nativePlainSpeaker = /^([\p{L}\p{N}·]{1,30})([：:])(?=[ \t]*\S)/u
const nativeOffscreenSpeaker = new RegExp(
  String.raw`^[ \t]*(?:台词|对白)[ \t]*[：:][ \t]*([\p{L}\p{N}·]{1,30})[ \t]*[（(]([^（）()\r\n]*)[）)]`
  + String.raw`[ \t]*(?:@\[[^\]\n]+\]\([^()\s]+\)[ \t]*)?[：:](?=[ \t]*\S)`, 'gmu',
)
const promptListPrefix = /^(?:[-*+]\s+|\d+[.)、]\s*)/u
const quotedText = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu
const visualField = /(?:^|[\s；;：:])(?:场景|道具|布景|站位)(?:[与和及、](?:场景|道具|布景|站位))*(?:锁定|参考|设定|描述|说明|布局|位置)?\s*[:：]/u
const speechLabel = /台词|对白|旁白|解说|画外音|画外声|心声|内心独白|VO|OS|dialogue/u
const speechField = new RegExp(String.raw`^(?:${speechLabel.source})\s*(?:[（(][^（）()]*[）)]\s*)?[：:]`, 'iu')
const silentDirection = /不说话|不发声|没有发声|无(?:对白|台词|旁白|语音)|没有(?:对白|台词|旁白|语音)|^\s*(?:沉默|默不作声|一言不发|闭口不言|静默)\s*$/u
const emptySpeech = /^(?:无(?:对白|台词|旁白|语音|声音)?|没有(?:台词|对白|旁白)?|暂无(?:台词|对白|旁白)?|不说话|不发声|none|null)[。.!！]?$/iu
const independentSoundField = /^[ \t]*(?:音效|配乐)[ \t]*[：:]/mu
const wardrobeLabel = /(?:服装|服饰|衣着|穿搭|造型|妆发|发型)(?:口径|说明|描述|锁定|设定)?/u
const wardrobeHeading = new RegExp(String.raw`^${wardrobeLabel.source}\s*[：:]?$`, 'u')
const inlineWardrobe = new RegExp(
  String.raw`${quotedText.source}|(${numberedShotHeading.source}|^|[；;])\s*`
    + String.raw`(?:${wardrobeLabel.source}\s*[：:]|(?:【${wardrobeLabel.source}】|\*\*${wardrobeLabel.source}\*\*)\s*[：:]?)`,
  'giu',
)
const visualBreak = new RegExp(quotedText.source + '|[。！？；;]', 'gu')
const dialogueLine = /^(?:[\p{L}\p{N}·]{1,30}|@\[[^\]]+\]\([^)]+\))\s*(?:[（(][^（）()]*[）)]\s*)?(?:@\[[^\]]+\]\([^)]+\)\s*)?[：:]\s*[“"「『]/u

/** One explicit speaking role and the evidence on this exact paid preview. */
export interface SpeakingVoice {
  name: string
  slot: string
  status: Status
  clear_dialogue: boolean
  scene_voice_only?: true
  existing_material_keys?: string[]
  unverified_material_keys?: string[]
}

function rows(value: unknown): Row[] {
  return Array.isArray(value) ? value.filter((row): row is Row => row !== null && typeof row === 'object') : []
}
function text(value: unknown): string { return typeof value === 'string' ? value.trim() : '' }
function aliases(character: Row): string[] {
  const others: unknown[] = Array.isArray(character.aliases) ? character.aliases : []
  return [character.name, ...others].map(text).filter(Boolean)
}
function voiceProfiles(character: Row | undefined): Row[] {
  const phases = rows(character?.voice_profiles)
  return phases.length ? phases : character?.voice_profile ? [character.voice_profile as Row] : []
}

/** Read the current project's registered characters and approved period voices.
 * @param root - Verified local project directory.
 * @returns Registered project identities, including legacy projects without a bible.
 */
export async function readVoiceCharacters(root: string): Promise<Row[]> {
  const config = JSON.parse((await readFile(join(root, 'project_config.json'), 'utf8')).replace(/^\uFEFF/u, '')) as {
    project_bible?: { characters?: unknown }
  }
  return rows(config.project_bible?.characters)
}

/** Identify a saved voice from a different period when the shot has one verified speaking role.
 * @param preview - Saved storyboard payload with its model configuration and bound materials.
 * @param characters - Currently registered project character profiles.
 * @param characterId - Character required by the authored shot.
 * @param expectedPeriod - Period required by the authored shot.
 * @returns The bound voice identity when its period is verified and differs from the requirement.
 */
export function mismatchedProductionVoice(preview: Pick<NativeVideoPreview, 'payload'>, characters: Row[],
  characterId: string, expectedPeriod: string): { name: string; period_id: string; asset_id: number; material_key: string } | undefined {
  const config = JSON.parse(String(preview.payload.modelConfig)) as Row
  const prompt = withoutWardrobeDescriptions(text(config.prompt))
  if ([...prompt.matchAll(nativeDialogue)].length !== 1 || anonymousVoice.test(prompt)
    || mixedVoice.test(prompt.replace(quotedText, ''))) return
  let directCues = 0
  const [speaker, anotherSpeaker] = speakingVoices(preview, characters, () => { directCues += 1 })
  if (!speaker || anotherSpeaker || directCues !== 1 || speaker.status !== 'bound' || !speaker.clear_dialogue) return
  const [character, sameName] = characters.filter(row => aliases(row).includes(speaker.name))
  if (!character || sameName || character.character_id !== characterId) return
  const profiles = voiceProfiles(character)
  if (profiles.filter(profile => text(profile.voice_period_id) === expectedPeriod).length !== 1) return
  const [audio, extraAudio] = storyboardMaterials(preview.payload).materials.filter(row => row.materialType === 'audio')
  if (!audio || extraAudio || typeof audio.materialKey !== 'string') return
  const [actual, duplicate] = profiles.filter(profile => text(profile.voice_period_id)
    && speaker.slot.endsWith('/' + text(profile.voice_period_id))
    && sameAudioSource(profile.reference_audio, audio.materialUrl))
  if (!actual || duplicate || text(actual.voice_period_id) === expectedPeriod) return
  return { name: speaker.name, period_id: text(actual.voice_period_id),
    asset_id: Number(actual.reference_audio_asset_id), material_key: audio.materialKey }
}

function withDeclaredOffscreenCues(prompt: string): string {
  const boundaries = new RegExp(`(?=${nativeShotHeading.source})`, 'gimu')
  return prompt.split(boundaries).map((shot) => {
    if (!nativeShotHeading.test(shot)) return shot
    const declarations = [...shot.matchAll(nativeVoiceType)]
    const speech = [...shot.matchAll(nativeDialogue)]
    const direction = declarations[0]?.[1] ?? ''
    if (declarations.length !== 1 || speech.length !== 1 || !offscreenDirection.test(direction)
      || silentDirection.test(direction)) return shot
    const cue = direction.replace(/[（）()]/gu, ' ')
    return shot.replace(nativeDialogue, (field, value: string) =>
      field.slice(0, field.length - value.length) + value.replace(nativePlainSpeaker,
        (_full, name: string, separator: string) => name + '（' + cue + '）' + separator))
  }).join('')
}

// A quote inside a costume value belongs to the description. Only a new speech cue can end it.
function dialogueAfterAppearance(value: string): string {
  for (const part of value.matchAll(visualBreak)) {
    if (part[0].length !== 1) continue
    const next = value.slice(part.index + 1).trimStart()
    if (speechField.test(next) || dialogueLine.test(next) || numberedShotHeading.test(next)) return next
  }
  return ''
}

function withoutWardrobeDescriptions(prompt: string): string {
  if (!wardrobeLabel.test(prompt)) return prompt
  let section: 'start' | 'described' | undefined
  return prompt.split(/\r?\n/u).map((raw) => {
    const trimmed = raw.trimStart()
    const line = trimmed.replace(promptListPrefix, '')
    const heading = promptHeading.exec(line.trimEnd())
    const title = heading?.[1] ?? heading?.[2] ?? heading?.[3] ?? line.replace(numberedShotHeading, '')
    if (wardrobeHeading.test(title.trim())) {
      section = 'start'
      return '【服装】'
    }
    if (heading || numberedShotHeading.test(line) || speechField.test(line)
      || (section === 'described' && line === trimmed && dialogueLine.test(line))) section = undefined
    if (section) {
      const speech = dialogueAfterAppearance(line)
      if (speech) section = undefined
      else if (line.trim()) section = 'described'
      return speech
    }
    for (const match of line.matchAll(inlineWardrobe)) {
      if (match[1] === undefined) continue
      const prefix = raw.slice(0, raw.length - line.length + match.index) + match[1]
      const speech = dialogueAfterAppearance(line.slice(match.index + match[0].length))
      return prefix + '\n' + speech
    }
    return raw
  }).join('\n')
}

/** Detect speech and off-screen thoughts outside action, wardrobe, visual and negative fields.
 * @param prompt - Provider-saved video instructions with the original line boundaries.
 * @returns Whether the prompt contains a positive spoken cue.
 */
export function hasPromptSpeech(prompt: string): boolean {
  const names = new Set<string>()

  for (const match of prompt.matchAll(/@\[([^\]]+)\]\([^)]*\)/gu)) names.add((match[1] as string).trim())
  for (const match of prompt.matchAll(/^[ \t]*说话人\s*[：:]\s*([^\n\r；;]+)/gmu)) {
    names.add((match[1] as string).trim())
  }
  for (const match of prompt.matchAll(/^[ \t]*(?:人物|角色|角色名|出镜人物)\s*[：:]\s*([^\n\r]+)/gmu)) {
    for (const raw of (match[1] as string).split(/[、，,；;\/|]/u)) {
      const entry = raw.trim()
      if (/^(?:不要|不得|禁止|避免|排除|不出现)/u.test(entry)
        || /[（(][^）)]*(?:不要|不得|禁止|避免|排除|不出现|不说话|不发声|无台词|没有台词)[^）)]*[）)]/u.test(entry)) continue
      const name = entry.replace(/\s*[（(][^）)]*[）)]\s*$/u, '').trim()
      if (/^[\p{L}\p{N}·][\p{L}\p{N}· .]{0,29}$/u.test(name)
        && !/^(?:无|没有|暂无|none|null)$/iu.test(name)) names.add(name)
    }
  }
  const fields = new Set(['场景', '场景名称', '核心场景', '镜头', '景别', '时长', '动作', '人物动作', '动作状态',
    '人物', '角色', '角色名', '出镜人物', '说话人', '主体', '主体状态追踪', '道具', '关键道具',
    '风格', '声音', '声音参考', '音色', '语气', '语速', '音量', '停顿', '音效', '配乐', '说明', '参考',
    '字幕', '画面', '画面文字', '屏幕显示', '发声类型', '语音类型', '负面提示', '负向提示', '禁止', '规则', '提示词'])
  const negativeField = /^(?:负面提示|负向提示|negative prompt|negative|禁止|规则)$/iu
  const negatedCue = /(?:不要|不得|禁止|避免|不写|无|没有|不|并未)(?:使用|通过|用)?\s*$/u
  const speakerName = /^[\p{L}\p{N}·][\p{L}\p{N}· .]{0,29}$/u
  const explicitSpeech = new RegExp(
    String.raw`(?:^|[\s，,；;：:。！？.!?—–])(?:${speechLabel.source})`
      + String.raw`\s*(?:[（(]([^（）()]*)[）)]\s*)?[：:]\s*([^；;]+)`,
    'giu',
  )
  const shotSpeech = new RegExp(
    String.raw`(?:画内开口(?:说)?|(?:随即|再次)开口|(?:内心独白|内心话)(?:以画外音)?(?:响起|继续)|画外内心独白|`
      + String.raw`画外音(?:在画外)?(?:响起|继续|说完这一句))(?:[，,]\s*语气[^：:，,；;。！？]{1,24})?\s*[：:]\s*([^；;]+)`,
    'gu',
  )
  let inVoiceInstructions = false
  for (const raw of withoutWardrobeDescriptions(prompt).split(/\r?\n/u)) {
    const heading = promptHeading.exec(raw.trim())
    if (heading !== null) {
      inVoiceInstructions = /^(?:配音指令|配音台词|对白台词)$/u.test((heading[1] ?? heading[2] ?? heading[3] ?? heading[0]).replace(/[：:]$/u, '').trim())
      continue
    }
    const line = raw.trim().replace(promptListPrefix, '')
    if (/^(?:负面提示|负向提示|negative prompt|negative|禁止|规则)\s*[：:]/iu.test(line)) {
      inVoiceInstructions = false
      continue
    }
    const numberedShot = numberedShotHeading.test(line)
    if (numberedShot) inVoiceInstructions = false
    const ignored = [...line.matchAll(
      /(?:^|[\s：:，,；;。！？.!?])(场景|场景名称|核心场景|动作|人物动作|动作状态|主体状态追踪|字幕|画面文字|屏幕文字|屏幕显示|文字内容|负面提示|负向提示|negative prompt|negative|禁止|规则)\s*[：:]/giu,
    )]
    const quotes = [...line.matchAll(quotedText)]
    const outsideQuote = (index: number): boolean => !quotes.some(quote => index > quote.index
      && index < quote.index + quote[0].length)
    const speechAt = (index: number, explicitField = false): boolean => outsideQuote(index) && !ignored.some((field) => {
      if (field.index > index || !outsideQuote(field.index)) return false
      if (negativeField.test(String(field[1]))) return true
      const action = /^(?:动作|人物动作|动作状态|主体状态追踪)$/u.test(String(field[1]))
      if (action && explicitField) return false
      if ([...line.slice(field.index, index + 1).matchAll(action ? /[；;。！？.!?]/gu : /[；;]/gu)]
        .some(separator => outsideQuote(field.index + separator.index))) return false
      if (explicitField && /\s/u.test(line[index] ?? '')
        && line.slice(field.index + field[0].length, index).trim() !== '') return false
      return true
    })
    for (const speech of line.matchAll(explicitSpeech)) {
      if (speech[2] === undefined || silentDirection.test(speech[1] ?? '') || !speechAt(speech.index, true)) continue
      const before = line.slice(0, speech.index).trim()
      const content = speech[2].trim().replace(/^[^：:]{1,30}[：:]\s*/u, '').trim()
      if (!negatedCue.test(before)
        && content !== '' && !emptySpeech.test(content)) return true
    }
    if (numberedShot) {
      // Positioned voice cues in saved shot descriptions may include prose before the actual words.
      for (const cue of line.matchAll(shotSpeech)) {
        if (cue[1] !== undefined && speechAt(cue.index, true) && !negatedCue.test(line.slice(0, cue.index).trim())
          && cue[1].trim() !== '' && !emptySpeech.test(cue[1].trim())) return true
      }
      for (const name of names) {
        if (name === '') continue
        const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
        for (const inline of line.matchAll(new RegExp(`(?:^|[\\s：:，,；;。！？.!?])${escaped}\\s*(?:[（(]([^（）()\\r\\n]*)[）)])?\\s*[：:]\\s*([^；;]+)`, 'giu'))) {
          if (inline[2] !== undefined && !silentDirection.test(inline[1] ?? '') && speechAt(inline.index)
            && !/(?:不要|不得|禁止|避免|不写|无|没有)\s*$/u.test(line.slice(0, inline.index).trim())
            && !emptySpeech.test(inline[2].trim())) return true
        }
      }
    }
    const named = /^([^：:]{1,30})\s*[：:]\s*(.+)$/u.exec(line)
    if (named?.[1] === undefined || named[2] === undefined) continue
    const direction = /[（(]([^（）()\r\n]*)[）)]\s*$/u.exec(named[1])
    const speaker = named[1].trim().replace(/\s*[（(][^（）()\r\n]*[）)]\s*$/u, '')
    const content = named[2].trim()
    if (!silentDirection.test(direction?.[1] ?? '')
      && !fields.has(speaker) && !/^(?:无(?:对白|台词|旁白|语音|声音|人物|角色)?$|没有|不要|禁止|避免|不得)/u.test(speaker)
      && !emptySpeech.test(content)
      && (names.has(speaker) || (inVoiceInstructions && speakerName.test(speaker))
        || (/^[\p{L}\p{N}·]{1,30}$/u.test(speaker) && /^[“"「『]/u.test(content)))) return true
  }
  return false
}

/**
 * Match the native input receipt to one project voice and, when speaking, both frozen material lists.
 * @param preview - Original saved card.
 * @param characters - Characters of the verified project.
 * @param name - Speaker named outside the attachment path.
 * @param receipt - Digest of the native upload's content hash and object address.
 * @returns Whether the card respects the declared input without sharing it across speakers.
 */
export function matchesAttachedVoice(preview: Pick<NativeVideoPreview, 'payload'>, characters: Row[],
  name: string, receipt: string): boolean {
  const [character, duplicate] = characters.filter(row => aliases(row).includes(name))
  if (!character || duplicate) return false
  const profiles = voiceProfiles(character)
  const profile = profiles.find(row => Number(row.reference_audio_asset_id) > 0
    && createHash('sha256').update(JSON.stringify([row.reference_audio_sha256, row.reference_audio])).digest('hex') === receipt)
  if (!profile || profiles.filter(row => text(row.voice_period_id) === text(profile.voice_period_id)).length !== 1
    || characters.flatMap(voiceProfiles).filter(row =>
      sameAudioSource(profile.reference_audio, row.reference_audio)).length !== 1) return false
  assertAudioNotHeld(profile.reference_audio)
  const speakers = speakingVoices(preview, characters)
  const voices = speakers.filter(row => aliases(character).includes(row.name))
  if (voices.length) return voices.every(row => row.status === 'bound' && row.slot.endsWith('/' + text(profile.voice_period_id)))
  const prompt = text((JSON.parse(String(preview.payload.modelConfig)) as Row).prompt)
  const spoken = hasPromptSpeech(prompt) || prompt.split(/[。！？；]/u).some(hasPromptSpeech)
  return !storyboardMaterials(preview.payload).materials.some(row => sameAudioSource(row.materialUrl, profile.reference_audio))
    && (!spoken || speakers.length > 0 && !aliases(character).some(alias => prompt.includes(alias)))
}

function supportsSceneVoiceWithoutReference(config: Row): boolean {
  return isHappyWan480p(config) || (config.platformId === 'FZ_HUAN_CHANG' && config.modelId === 'happywan'
    && config.standardId === 135 && config.videoStandardId === 630 && config.genType === 3
    && config.modelGenerationTypeId === 182 && config.resolution === '480p' && config.ratio === '9:16' && config.genNum === 1)
}

function verifiedVoiceKeys(profile: Row, audio: Row[], modelRows: Row[]): string[] {
  return audio.flatMap((row) => {
    const key = text(row.materialKey)
    if (!key || audio.filter(candidate => candidate.materialKey === key).length !== 1
      || !sameAudioSource(row.materialUrl, profile.reference_audio)
      || row.materialAssetId != null && Number(row.materialAssetId) !== Number(profile.reference_audio_asset_id)) return []
    const [copy, duplicate] = modelRows.filter(candidate => candidate.materialKey === key)
    return copy && !duplicate && copy.materialType === 'audio' && sameAudioSource(copy.materialUrl, row.materialUrl)
      && (copy.materialAssetId == null || Number(copy.materialAssetId) === Number(profile.reference_audio_asset_id)) ? [key] : []
  })
}

/**
 * Check whether a single action shot supersedes the card's sole direct-dialogue reference.
 * @param preview - Current card and both saved material lists.
 * @param replacement - Full replacement prompt for the same card.
 * @param readCharacters - Read adopted voice profiles only for a candidate removal.
 * @returns Whether the old audio is bound exclusively to dialogue removed by this update.
 */
export async function replacesOnlyDialogueVoice(preview: Pick<NativeVideoPreview, 'payload'>, replacement: string,
  readCharacters: () => Promise<Row[]>): Promise<boolean> {
  const sections = replacement.split(/\r?\n/u).filter(line => nativeShotHeading.test(line.trim()))
  const [type, conflictingType] = replacement.matchAll(nativeVoiceType)
  if (sections.length !== 1 || type?.[1]?.trim().toLowerCase() !== 'action' || conflictingType
    || [...replacement.matchAll(nativeDialogue)].some(line => !emptySpeech.test(text(line[1])))
    || offscreenDirection.test(replacement) || sceneConstraint.test(replacement)
    || independentSoundField.test(replacement) || hasPromptSpeech(replacement)) return false
  const config = JSON.parse(String(preview.payload.modelConfig)) as Row
  const [audio, extra] = storyboardMaterials(preview.payload).materials.filter(row => row.materialType === 'audio')
  const [copy, extraCopy] = storyboardMaterials({ storyboardMaterialList: config.materialList ?? [] })
    .materials.filter(row => row.materialType === 'audio')
  const assetId = Number(audio?.materialAssetId)
  if (!audio || extra || !copy || extraCopy || !Number.isSafeInteger(assetId) || assetId < 1
    || Number(copy.materialAssetId) !== assetId || copy.materialKey !== audio.materialKey
    || !sameAudioSource(copy.materialUrl, audio.materialUrl)) return false
  const placeholder = /@\[[^\]\n]+\]\(([^()\s]+)\)/gu
  const original = text(config.prompt)
  if (offscreenDirection.test(original) || sceneConstraint.test(original) || independentSoundField.test(original)) return false
  const oldMarkers = [...original.matchAll(placeholder)]
  const [voice, duplicate] = oldMarkers.filter(marker => marker[1] === audio.materialKey)
  if (!voice || duplicate || replacement.includes('](' + String(audio.materialKey) + ')')
    || JSON.stringify(oldMarkers.filter(marker => marker !== voice).map(marker => marker[0]))
      !== JSON.stringify([...replacement.matchAll(placeholder)].map(marker => marker[0]))) return false
  const spokenKeys: string[] = []
  const [speaker, other] = speakingVoices(preview, await readCharacters(), (_slot, _line, key) => {
    if (key) spokenKeys.push(key)
  })
  return !other && speaker?.status === 'bound' && !speaker.slot.endsWith('/')
    && spokenKeys.length === 1 && spokenKeys[0] === audio.materialKey
}

/** Identify speaker cues on the frozen card and verify audio against both saved material lists.
 * @param preview - Immutable paid preview, including saved prompt and material lists.
 * @param characters - Characters and adopted voice profiles in the same project.
 * @param directCue - Optional local listener for direct dialogue in the frozen prompt, without inferring actual speech.
 * @returns Speakers with an explicit dialogue cue, including named offscreen roles awaiting an identity.
 */
export function speakingVoices(preview: Pick<NativeVideoPreview, 'payload'>, characters: Row[],
  directCue?: (slot: string, line: string, key: string | undefined) => void): SpeakingVoice[] {
  const config = JSON.parse(String(preview.payload.modelConfig)) as Row
  const prompt = text(config.prompt)
  const declaredPrompt = withoutWardrobeDescriptions(prompt)
  const supportsSceneVoice = supportsSceneVoiceWithoutReference(config)
  const cuePrompt = supportsSceneVoice ? withDeclaredOffscreenCues(declaredPrompt) : declaredPrompt
  const materials = storyboardMaterials(preview.payload).materials
  const modelRows = rows(typeof config.materialList === 'string' ? JSON.parse(config.materialList) : config.materialList)
  const audio = materials.filter(row => row.materialType === 'audio')
  const sceneRoute = supportsSceneVoice && !anonymousVoice.test(cuePrompt)
    && !sceneConstraint.test(prompt.replace(quotedText, ''))
  const names = new Set(characters.flatMap(aliases))
  const offscreenNames = new Set<string>()
  // A phone or voice-over role may have no visual asset and no character entry on its first appearance.
  const offscreenCue = new RegExp(String.raw`(?:^|[。！？.!?；;])\s*([\p{L}\p{N}·]{1,30})\s*[（(]([^（）()\r\n]*)[）)]`
    + String.raw`\s*(?:@\[[^\]\n]+\]\([^()\s]+\)\s*)?[：:]\s*(?=[“"「『])`, 'gmu')
  const offscreenCues = [...cuePrompt.matchAll(offscreenCue)]
  if (supportsSceneVoice) offscreenCues.push(...cuePrompt.matchAll(nativeOffscreenSpeaker))
  for (const cue of offscreenCues) {
    const name = cue[1] as string
    const direction = cue[2] as string
    if (!offscreenDirection.test(direction) || /^(?:旁白|解说|画外音|画外声|心声|内心独白|VO|OS)$/iu.test(name)) continue
    names.add(name)
    offscreenNames.add(name)
  }
  const faces = new Map<string, Set<string>>()
  const visualKeys = new Set<string>()
  for (const marker of prompt.matchAll(/@\[([^\]\n]+)\]\(([^()\s]+)\)/gu)) {
    const face = materials.find(row => row.materialType === 'image' && row.materialKey === marker[2])
    if (!face || !Number.isSafeInteger(Number(face.materialAssetId)) || Number(face.materialAssetId) <= 0) continue
    const name = String(marker[1]).trim()
    const type = Number(face.assetType ?? face.asset_type)
    if (type === 2 || type === 3) {
      visualKeys.add(String(marker[2]))
      continue
    }
    names.add(name)
    const ids = faces.get(name) ?? new Set<string>()
    ids.add(String(face.materialAssetId))
    faces.set(name, ids)
  }
  const result = new Map<string, SpeakingVoice>()
  const sceneSlots = new Map<string, boolean>()
  const boundSources = new Map<string, string>()
  const cardReferenceKeys = new Set([...prompt.matchAll(/@\[[^\]\n]+\]\(([^()\s]+)\)/gu)].map(match => match[1]))
  const speechReferenceKeys = new Set([...cuePrompt.matchAll(/@\[[^\]\n]+\]\(([^()\s]+)\)\s*[：:]/gu)].map(match => match[1]))
  const projectProfiles = characters.flatMap(voiceProfiles)
  const uncatalogued = audio.filter(row => cardReferenceKeys.has(text(row.materialKey))
    && !speechReferenceKeys.has(text(row.materialKey))
    && !projectProfiles.some(profile => sameAudioSource(profile.reference_audio, row.materialUrl)))
  const withFaceNames = (input: string) => input.replace(
    /@\[([^\]\n]+)\]\(([^()\s]+)\)(?=\s*(?:[（(][^（）()\r\n]*[）)]\s*)?[：:])/gu,
    (full, name: string, key: string) => faces.has(name) && !visualKeys.has(key) ? name : full,
  )
  // Reuse the production grammar for negative prompts, on-screen text and silent actions.
  // Speaker-bound @audio markers may occur between a stage direction and its colon.
  const voiced = withFaceNames(prompt).replace(/@\[[^\]\n]+\]\([^()\s]+\)(?=\s*[：:])/gu, '')
  const hasSpeech = hasPromptSpeech(voiced) || voiced.split(/\r?\n/u)
    .some(line => visualField.test(line) && hasPromptSpeech(dialogueAfterAppearance(line)))
  const speechPrompt = withFaceNames(cuePrompt)
  for (const name of names) {
    if (!hasSpeech && !offscreenNames.has(name)) continue
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    const cue = new RegExp('(?:^|[\\s：:，,；;。！？.!?”」』"])' + escaped
      + '\\s*(?:[（(]([^（）()\\n]*)[）)]\\s*)?(?:@\\[[^\\]\\n]+\\]\\(([^()\\s]+)\\)\\s*)?'
      + '[：:]\\s*(?=(' + quotedText.source + '|[^\\r\\n；;]+))', 'gimu')
    const spoken = [...speechPrompt.matchAll(cue)].filter((match) => {
      const lineStart = speechPrompt.lastIndexOf('\n', match.index)
      const before = speechPrompt.slice(lineStart + 1, match.index + match[0].indexOf(name))
      if (visualField.test(before) && !/^[“"「『]/u.test(String(match[3]).trim()) && !match[2]
        && !/(?:台词|对白|旁白|画外音|OS|VO)\s*[:：][^。；;]*$/iu.test(before)
        && !characters.some(character => aliases(character).includes(name))) return false
      const content = String(match[3]).trim().replace(/^[“"「『](.*)[”"」』]$/u, '$1').trim()
      if (silentDirection.test(match[1] ?? '')
        || /^(?:无|无台词|无对白|不说话|不发声|none|null)[。.!！]?$/iu.test(content)
        || /(?:^|[\s；;：:])(?:负面提示|负向提示|禁止|规则)\s*[:：]/u.test(before)
        || /(?:^|[\s；;：:])(?:场景名称|场景|字幕|画面文字|屏幕文字|屏幕显示|动作|主体状态追踪)\s*[:：][^；;。！？]*$/u.test(before)
        || /(?:不要|不得|避免|禁止)\s*$/u.test(before)) return false
      return [...before.matchAll(/“|”|「|」|『|』|"/gu)].length % 2 === 0
    })
    if (!spoken.length) continue
    const identities = characters.filter(char => aliases(char).includes(name))
    const character = identities[0]
    const faceIds = faces.get(name)
    const assetId = typeof character?.asset_id === 'number' || typeof character?.asset_id === 'string'
      ? String(character.asset_id) : faceIds?.size === 1 ? [...faceIds][0] : undefined
    if (!assetId && !text(character?.character_id) && !faceIds?.size) {
      if (offscreenNames.has(name)) {
        const slot = `unresolved:${name}/`
        result.set(slot, { name, slot, status: 'identify_speaker', clear_dialogue: false })
      }
      continue
    }
    const identity = assetId ? 'asset:' + assetId : character?.character_id
      ? 'character:' + text(character.character_id) : 'unresolved:' + name
    const profiles = voiceProfiles(character)
    const adopted = profiles.filter(profile => Number(profile.reference_audio_asset_id) > 0 && text(profile.reference_audio))
    const linkedKeys = [...new Set(spoken.map(match => match[2]).filter((key): key is string => Boolean(key)
      && !materials.some(row => row.materialType === 'image' && row.materialKey === key)))]
    const candidates = adopted.map(profile => ({ profile, keys: verifiedVoiceKeys(profile, audio, modelRows) }))
    const matches = candidates.filter(({ profile, keys }) => linkedKeys.length
      ? linkedKeys.every(key => keys.includes(key))
      : keys.some(key => cardReferenceKeys.has(key) && !speechReferenceKeys.has(key)
        && projectProfiles.filter(other => sameAudioSource(other.reference_audio, profile.reference_audio)).length === 1))
      .map(candidate => candidate.profile)
    const unverifiedKeys = linkedKeys.filter(key => !candidates.some(candidate => candidate.keys.includes(key)))
    const period = matches.length === 1 ? matches[0] : profiles.length === 1 ? profiles[0] : undefined
    const ambiguous = identities.length > 1 || (faceIds?.size ?? 0) > 1 || (profiles.length > 1 && !period)
    const existingKeys = audio.filter(row => linkedKeys.includes(text(row.materialKey)) || uncatalogued.includes(row))
      .map(row => text(row.materialKey)).filter(Boolean)
    const suppliedVoice = profiles.some(profile => Number(profile.reference_audio_asset_id) > 0 || text(profile.reference_audio))
      || existingKeys.length > 0 || linkedKeys.length > 0
    const status: Status = ambiguous ? 'identify_period' : matches.length === 1 ? 'bound'
      : suppliedVoice ? 'bind_existing' : 'missing'
    const slot = identity + '/' + text(period?.voice_period_id)
    const direct = spoken.filter((match) => {
      const direction = match[1] ?? ''
      return !offscreenDirection.test(direction) && !unsuitableSample.test(direction)
    })
    const boundSource = text(matches[0]?.reference_audio)
    if (sceneRoute && status === 'bound' && boundSource) boundSources.set(slot, boundSource)
    if (sceneRoute && status === 'missing') {
      const stableRole = character && (text(character.character_id) || assetId) && text(period?.voice_period_id)
        && (!faceIds || assetId && faceIds.has(assetId))
        && !characters.some(other => other !== character && (text(character.character_id)
          && other.character_id === character.character_id || assetId && String(other.asset_id) === assetId))
      const standalone = stableRole && !text(period?.speaker_id) && !text(period?.reference_audio_sha256)
        && !period?.reference_audio_duration_seconds
        && !bindingRequired.test(text(period?.description))
        && spoken.every(match => offscreenDirection.test(match[1] ?? '') && !innerVoice.test(match[1] ?? '') && !match[2])
      sceneSlots.set(slot, !!standalone && sceneSlots.get(slot) !== false)
    }
    if (directCue && (!faceIds || assetId && faceIds.has(assetId))) {
      for (const match of direct) directCue(slot, String(match[3]), match[2])
    }
    const prior = result.get(slot)
    const mergedStatus = prior && statusPriority[prior.status] > statusPriority[status] ? prior.status : status
    const mergedExisting = [...new Set([...(prior?.existing_material_keys ?? []), ...existingKeys])]
    const mergedUnverified = [...new Set([...(prior?.unverified_material_keys ?? []), ...unverifiedKeys])]
    result.set(slot, { name, slot, status: mergedStatus, clear_dialogue: direct.length > 0 || prior?.clear_dialogue === true,
      ...(mergedStatus === 'bind_existing' && mergedExisting.length ? { existing_material_keys: mergedExisting } : {}),
      ...(mergedUnverified.length ? { unverified_material_keys: mergedUnverified } : {}) })
  }
  const speakers = [...result.values()]
  if (!sceneSlots.size) return speakers
  const unresolved = speakers.filter(speaker => speaker.status !== 'bound')
  const [voice] = unresolved
  const sources = [...boundSources.values()]
  if (voice && unresolved.length === 1 && !voice.clear_dialogue && sceneSlots.get(voice.slot)
    && audio.length === sources.length
    && audio.every(row => sources.filter(url => sameAudioSource(row.materialUrl, url)).length === 1)
    && sources.every(url => audio.filter(row => sameAudioSource(row.materialUrl, url)).length === 1)) {
    voice.scene_voice_only = true
  }
  return speakers
}
