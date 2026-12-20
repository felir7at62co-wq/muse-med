/** Verify speaker-specific voice references on the actual frozen provider card. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { storyboardMaterials } from '@deepseek-ai/dsh-jubian-api'
import type { NativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import { assertAudioNotHeld, sameAudioSource } from './audio-source.ts'

type Row = Record<string, unknown>
type Status = 'bound' | 'missing' | 'bind_existing' | 'identify_period' | 'identify_speaker'

const offscreenDirection = /(?:\bOS\b|\bVO\b|心声|内心|画外|旁白|电话(?:中|音|声|里|那[边头端]|另一[端头]|滤镜|失真)|听筒(?:中|里|音)|免提(?:声|音|中)|远端人声)/iu
const unsuitableSample = /(?:^|[，,、\s])(?:电话|通话|听筒|免提|扬声器|对讲机)|电流音|录音回放|变声|失真|混响|齐声|合声|多人(?:混音|同时|重叠)|人声重叠|叠音/u
const promptHeading = /^(?:【([^】]+)】|#{1,6}\s+([^：:]+)|\*\*([^*]+)\*\*|配音指令|配音台词|对白台词)\s*[：:]?$/u
const numberedShotHeading = /^(?:镜头|分镜|shot)\s*[\d一二三四五六七八九十百零〇]+\s*(?:[（(][^）)]*[）)]\s*)?[：:]/iu
const promptListPrefix = /^(?:[-*+]\s+|\d+[.)、]\s*)/u
const quotedText = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"/gu
const visualField = /(?:^|[\s；;：:])(?:场景|道具|布景|站位)(?:[与和及、](?:场景|道具|布景|站位))*(?:锁定|参考|设定|描述|说明|布局|位置)?\s*[:：]/u
const speechLabel = /台词|对白|旁白|解说|画外音|画外声|心声|内心独白|VO|OS|dialogue/u
const speechField = new RegExp(String.raw`^(?:${speechLabel.source})\s*(?:[（(][^（）()]*[）)]\s*)?[：:]`, 'iu')
const silentDirection = /不说话|不发声|没有发声|无(?:对白|台词|旁白|语音)|没有(?:对白|台词|旁白|语音)|^\s*(?:沉默|默不作声|一言不发|闭口不言|静默)\s*$/u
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
  existing_material_keys?: string[]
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
  const emptySpeech = /^(?:无(?:对白|台词|旁白|语音|声音)?|没有(?:台词|对白|旁白)?|暂无(?:台词|对白|旁白)?|不说话|不发声|none|null)[。.!！]?$/iu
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

/** Identify speaker cues on the frozen card and verify audio against both saved material lists.
 * @param preview - Immutable paid preview, including saved prompt and material lists.
 * @param characters - Characters and adopted voice profiles in the same project.
 * @param directCue - Optional local listener for direct dialogue in the frozen prompt, without inferring actual speech.
 * @returns Speakers with an explicit dialogue cue, including named offscreen roles awaiting an identity.
 */
export function speakingVoices(preview: Pick<NativeVideoPreview, 'payload'>, characters: Row[],
  directCue?: (slot: string, line: string) => void): SpeakingVoice[] {
  const config = JSON.parse(String(preview.payload.modelConfig)) as Row
  const prompt = text(config.prompt)
  const cuePrompt = withoutWardrobeDescriptions(prompt)
  const materials = storyboardMaterials(preview.payload).materials
  const modelRows = rows(typeof config.materialList === 'string' ? JSON.parse(config.materialList) : config.materialList)
  const audio = materials.filter(row => row.materialType === 'audio')
  const names = new Set(characters.flatMap(aliases))
  const offscreenNames = new Set<string>()
  // A phone or voice-over role may have no visual asset and no character entry on its first appearance.
  const offscreenCue = new RegExp(String.raw`(?:^|[。！？.!?；;])\s*([\p{L}\p{N}·]{1,30})\s*[（(]([^（）()\r\n]*)[）)]`
    + String.raw`\s*(?:@\[[^\]\n]+\]\([^()\s]+\)\s*)?[：:]\s*(?=[“"「『])`, 'gmu')
  for (const cue of cuePrompt.matchAll(offscreenCue)) {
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
    const cue = new RegExp('(?:^|[\\s：:，,；;。！？.!?])' + escaped
      + '\\s*(?:[（(]([^（）()\\n]*)[）)]\\s*)?(?:@\\[[^\\]\\n]+\\]\\(([^()\\s]+)\\)\\s*)?'
      + '[：:]\\s*([^\\r\\n；;]+)', 'gimu')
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
    const linkedKeys = spoken.map(match => match[2]).filter((key): key is string => Boolean(key))
    const matches = adopted.filter(profile => audio.some(row =>
      sameAudioSource(row.materialUrl, profile.reference_audio)
      && (linkedKeys.includes(text(row.materialKey)) || (cardReferenceKeys.has(text(row.materialKey))
        && !speechReferenceKeys.has(text(row.materialKey))
        && projectProfiles.filter(other => sameAudioSource(other.reference_audio, profile.reference_audio)).length === 1))
      && (row.materialAssetId == null || Number(row.materialAssetId) === Number(profile.reference_audio_asset_id))
      && modelRows.some(copy => copy.materialType === 'audio' && copy.materialKey === row.materialKey
        && sameAudioSource(copy.materialUrl, row.materialUrl))))
    const period = matches.length === 1 ? matches[0] : profiles.length === 1 ? profiles[0] : undefined
    const ambiguous = identities.length > 1 || (faceIds?.size ?? 0) > 1 || (profiles.length > 1 && !period)
    const existingKeys = audio.filter(row => linkedKeys.includes(text(row.materialKey)) || uncatalogued.includes(row))
      .map(row => text(row.materialKey)).filter(Boolean)
    const suppliedVoice = profiles.some(profile => Number(profile.reference_audio_asset_id) > 0 || text(profile.reference_audio))
      || existingKeys.length > 0
    const status: Status = ambiguous ? 'identify_period' : matches.length === 1 ? 'bound'
      : suppliedVoice ? 'bind_existing' : 'missing'
    const slot = identity + '/' + text(period?.voice_period_id)
    const direct = spoken.filter((match) => {
      const direction = match[1] ?? ''
      return !offscreenDirection.test(direction) && !unsuitableSample.test(direction)
    })
    if (directCue && (!faceIds || assetId && faceIds.has(assetId))) {
      for (const match of direct) directCue(slot, String(match[3]))
    }
    result.set(slot, { name, slot, status, clear_dialogue: direct.length > 0 || result.get(slot)?.clear_dialogue === true,
      ...(status === 'bind_existing' && existingKeys.length ? { existing_material_keys: existingKeys } : {}) })
  }
  return [...result.values()]
}
