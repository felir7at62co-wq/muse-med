import { describe, expect, it } from 'vitest'
import { hasPromptSpeech, speakingVoices } from '../src/video-voice-continuity.ts'

const url = 'https://assets.example.test/child.wav'
const child = { voice_period_id: 'child', reference_audio_asset_id: 21, reference_audio: url }
const actor = { character_id: 'lead', asset_id: 11, name: '小星', aliases: ['小星星'], voice_profiles: [child] }
const face = { materialType: 'image', materialKey: 'face', materialAssetId: 11 }
const sound = { materialType: 'audio', materialKey: 'voice', materialAssetId: null, materialUrl: url }
type Row = Record<string, unknown>

function card(speech: string, cards: Row[] = [face, sound], models: Row[] | string = cards, intro = '@[小星](face)') {
  return { payload: { storyboardMaterialList: cards,
    modelConfig: JSON.stringify({ prompt: intro + '\n' + speech, materialList: models }) } }
}

describe('character dialogue voice evidence', () => {
  it.each([2, 3])('does not infer a voice from image category %i or conflate a same-name speaker', (assetType) => {
    const prop = { ...face, materialKey: 'prop', materialAssetId: 22, assetType }
    const materials = [face, prop]
    const scene = '@[大厅](prop)：灯光亮起。'
    const character = '@[小星](face)：「到了。」'
    const voices = speakingVoices(card(scene + '\n' + character, materials), [])
    expect(voices.map(voice => voice.slot)).toEqual(['asset:11/'])
    const sameName = scene.replace('大厅', '小星')
    expect(speakingVoices(card(sameName + '\n' + character, materials), []).map(voice => voice.slot)).toEqual(['asset:11/'])
  })

  it('ignores a visual reference in a second sentence and keeps later dialogue', () => {
    const hall = { ...face, materialKey: 'hall', materialAssetId: 22 }
    const prompt = '场景及道具锁定：前半段大门。后半段 @[会堂](hall)：灯光亮起。小星：「大家好。」'
    expect(speakingVoices(card(prompt, [face, hall]), [actor]).map(voice => voice.name)).toEqual(['小星'])
  })

  it.each(['场景与站位锁定：', '场景与站位锁定：前半段 ', '道具参考：'])(
    'keeps visual references out of voice slots under %s', (label) => {
      const location = { ...face, materialKey: 'hall', materialAssetId: 22 }
      const prompt = label + '@[会堂](hall)：舞台居中。小星（轻声）：「到了。」'
      for (const materials of [[face, location], [face, location, sound]]) {
        const speakers = speakingVoices(card(prompt, materials), [actor])
        expect(speakers.map(speaker => speaker.name)).toEqual(['小星'])
      }
    })
  it.each(['电话音', '电话那头', '听筒里', '通话失真', '对讲机', '多人混音', '齐声', '人声重叠'])(
    'does not nominate a %s line for a first voice sample', (direction) => {
      const prompt = '小星（' + direction + '）：「我到了。」'
      const missing = { ...actor, voice_profiles: [] }
      expect(speakingVoices(card(prompt, [face]), [missing])).toMatchObject([{ status: 'missing', clear_dialogue: false }])
      expect(speakingVoices(card(prompt.replace('）：', '）@[儿童声线](voice)：')), [actor]))
        .toMatchObject([{ status: 'bound', clear_dialogue: false }])
      expect(speakingVoices(card(prompt + '\n小星（现场）：「电话里听不清。」', [face]), [missing]))
        .toMatchObject([{ status: 'missing', clear_dialogue: true }])
    })

  it('keeps phone props and silent characters out of voice sampling', () => {
    expect(speakingVoices(card('小星（接电话，不说话）：「无台词。」'), [actor])).toEqual([])
    expect(speakingVoices(card('小星（平静）：「请接电话。」'), [actor])).toMatchObject([{ clear_dialogue: true }])
    expect(speakingVoices(card('小星（放下电话，现场）：「到了。」'), [actor])).toMatchObject([{ clear_dialogue: true }])
  })
  it('accepts the project audio when the saved native row has a URL and key in both lists but no parent ID', () => {
    const prompt = '镜头一：他坐下。小星（OS，轻声）@[儿童声线](voice)：「刚才谁来了？」\n'
      + '镜头二：她转过头。小星（很认真）@[儿童声线](voice)：「我看见了。」'
    const preview = card(prompt)
    expect(speakingVoices(preview, [actor])).toEqual([{ name: '小星', slot: 'asset:11/child', status: 'bound', clear_dialogue: true }])
    expect(speakingVoices(card('小星（OS）@[儿童声线](voice)：「刚才谁来了？」', [face, sound], JSON.stringify([sound])), [actor]))
      .toMatchObject([{ status: 'bound', clear_dialogue: false }])
    const general = card('声音参考：@[儿童声线](voice)\n小星：「你好。」')
    expect(speakingVoices(general, [actor])).toMatchObject([{ status: 'bound' }])
    expect(speakingVoices(general, [])).toMatchObject([{ status: 'bind_existing', existing_material_keys: ['voice'] }])
    expect(speakingVoices(general, [actor, { name: '其他人', voice_profile: child }])).toMatchObject([{ status: 'bind_existing' }])
    const otherSpeaker = card('伙伴（平静）@[儿童声线](voice)：「进来。」\n小星：「好。」')
    expect(speakingVoices(otherSpeaker, [actor])).toMatchObject([{ status: 'bind_existing' }])
  })

  it('does not accept a wrong, missing, undocumented or different character reference', () => {
    const speech = '小星（认真）@[儿童声线](voice)：「走吧。」'
    const wrong = { ...sound, materialUrl: 'https://assets.example.test/other.wav' }
    for (const preview of [
      card(speech, [face, wrong]), card(speech, [face, sound], [face, wrong]),
      card(speech, [face, { ...sound, materialAssetId: 22 }]), card('小星：「走吧。」', [face]),
      card(speech, [face, sound], [{ ...sound, materialKey: 'other' }]),
    ]) expect(speakingVoices(preview, [actor])).toMatchObject([{ status: 'bind_existing' }])
    expect(speakingVoices(card(speech), [])).toMatchObject([{ status: 'bind_existing' }])
    expect(speakingVoices(card('小星：「走吧。」'), [{ ...actor, voice_profiles: [{ reference_audio_asset_id: 21 }] }]))
      .toMatchObject([{ status: 'bind_existing' }])
    expect(speakingVoices(card('小星：「走吧。」'), [{ ...actor, voice_profiles: [{ reference_audio: url }] }]))
      .toMatchObject([{ status: 'bind_existing' }])
    expect(speakingVoices(card(speech, [face, { ...sound, materialAssetId: 21 }]), [actor])).toMatchObject([{ status: 'bound' }])
    const multi = card(speech + '\n伙伴：「我来了。」', [face, sound, { ...face, materialKey: 'other', materialAssetId: 12 }],
      [face, sound], '@[伙伴](other) @[小星](face)')
    expect(speakingVoices(multi, [actor])).toMatchObject([{ status: 'bound' }, { name: '伙伴', status: 'missing' }])
  })

  it('keeps aliases, offscreen dialogue and verified periods distinct, including legacy single-profile projects', () => {
    const legacy = { character_id: 'lead', name: '小星', aliases: ['小星星'], voice_profile: child }
    expect(speakingVoices(card('小星星（心声）@[儿童声线](voice)：「我做到了。」'), [legacy])).toMatchObject([
      { name: '小星星', slot: 'character:lead/child', status: 'bound', clear_dialogue: false }])
    const adult = { ...child, voice_period_id: 'adult', reference_audio: 'https://assets.example.test/adult.wav' }
    expect(speakingVoices(card('小星：「走吧。」'), [{ ...actor, voice_profiles: [child, adult] }]))
      .toMatchObject([{ status: 'identify_period' }])
    expect(speakingVoices(card('小星：「走吧。」'), [actor, { ...actor, character_id: 'other' }]))
      .toMatchObject([{ status: 'identify_period' }])
    expect(speakingVoices(card('小星：「走吧。」', [face, { ...face, materialKey: 'other', materialAssetId: 23 }], [],
      '@[小星](face) @[小星](other)'), [])).toMatchObject([{ status: 'identify_period' }])
    expect(speakingVoices(card('小星：「走吧。」', [face, { ...face, materialKey: 'other', materialAssetId: 23 }], [],
      '@[小星](face) @[小星](other)'), [actor])).toMatchObject([{ status: 'identify_period' }])
    expect(speakingVoices(card('小星：「走吧。」', [], [], ''), [{ name: '小星' }])).toEqual([])
    expect(speakingVoices(card('陌生人：「走吧。」'), [])).toEqual([])
    expect(speakingVoices(card('小星（认真）@[不在卡上的声线](unknown)：「走吧。」'), [actor])).toMatchObject([{ status: 'bind_existing' }])
  })

  it('MED-336 verifies every explicit dialogue reference without borrowing the other speaker', () => {
    const otherProfile = { voice_period_id: 'adult', reference_audio_asset_id: 22, reference_audio: 'https://assets.example.test/peer.wav' }
    const other = { name: '伙伴', asset_id: 12, character_id: 'peer', voice_profiles: [otherProfile] }
    const peerVoice = { ...sound, materialKey: 'peer', materialAssetId: 22, materialUrl: otherProfile.reference_audio }
    const materials = [face, { ...face, materialKey: 'peer-face', materialAssetId: 12 }, sound, peerVoice]
    const intro = '@[小星](face) @[伙伴](peer-face)'
    const verified = '小星@[本人](voice)：「签字。」'
    const peer = '伙伴@[本人](peer)：「收到。」'
    const incorrect = '小星@[错引](peer)：「再确认。」'
    for (const prompt of [
      [verified, incorrect, peer].join('\n'),
      [incorrect, verified, peer].join('\n'),
      [verified, incorrect, peer].join(''),
      [incorrect, verified.replace('小星', '小星星'), peer].join('\n'),
      [verified.replace('小星', '小星星'), incorrect, peer].join('\n'),
      ['声音参考：@[本人](voice)', incorrect, peer].join('\n'),
    ]) {
      const speakers = speakingVoices(card(prompt, materials, materials, intro), [actor, other])
      expect(speakers).toMatchObject([
        { slot: 'asset:11/child', status: 'bind_existing', unverified_material_keys: ['peer'] },
        { slot: 'asset:12/adult', status: 'bound' },
      ])
    }
    expect(speakingVoices(card([verified, peer, '小星：「再确认。」'].join('\n'), materials, materials, intro), [actor, other]))
      .toMatchObject([{ status: 'bound' }, { status: 'bound' }])
    expect(speakingVoices(card([verified, peer].join('\n'), materials, [
      ...materials.filter(row => row.materialKey !== 'voice'), { ...sound, materialAssetId: 22 },
    ], intro), [actor, other])).toMatchObject([
      { status: 'bind_existing', unverified_material_keys: ['voice'] }, { status: 'bound' },
    ])
    const silent = '【镜头24】\n人物：小星、伙伴\n发声类型：action\n动作：两人交接文件。\n台词：无'
    expect(hasPromptSpeech(silent)).toBe(false)
    expect(speakingVoices(card(silent, materials.slice(0, 2), materials.slice(0, 2), intro), [actor, other])).toEqual([])
  })

  it('MED-336 preserves an exact adopted period and does not guess when the same speaker has conflicting periods', () => {
    const adult = { voice_period_id: 'adult', reference_audio_asset_id: 23, reference_audio: 'https://assets.example.test/adult.wav' }
    const adultAudio = { ...sound, materialKey: 'adult', materialAssetId: 23, materialUrl: adult.reference_audio }
    const stages = [{ ...actor, voice_profiles: [child, adult] }]
    const exact = '小星@[成年声线](adult)：「我长大了。」'
    expect(speakingVoices(card(exact, [face, adultAudio]), stages)).toMatchObject([{ slot: 'asset:11/adult', status: 'bound' }])
    expect(speakingVoices(card(exact + '\n小星@[童年声线](voice)：「我回来了。」', [face, adultAudio, sound]), stages))
      .toMatchObject([{ status: 'identify_period' }])
  })

  it('leaves action, negative fields, quoted signage and silent characters out of a card that also has spoken dialogue', () => {
    const prompt = ['小星：「到了。」', '镜头二：场景名称：伙伴：客厅。', '镜头三：负面提示：伙伴：「去追！」',
      '镜头四：动作：伙伴（不说话）：「转身。」', '字幕：伙伴：「走吧。」', '旁白：「伙伴：走吧。」'].join('\n')
    expect(speakingVoices(card(prompt, [face, { ...face, materialKey: 'other', materialAssetId: 12 }], [],
      '@[伙伴](other) @[小星](face)'), [])).toMatchObject([{ name: '小星' }])
    expect(speakingVoices(card('@[小星](face)（平静）：「你好。」'), [])).toMatchObject([{ name: '小星', clear_dialogue: true }])
  })

  const dressed = { character_id: 'costume', name: '顾明昭' }
  const wardrobe = '服装口径：顾明昭：黑色长袍。'

  it.each([
    wardrobe,
    `镜头一：${wardrobe}`,
    '【服装口径】：顾明昭：“黑色长袍。”',
    '服装口径：\n顾明昭：黑色长袍。',
    '【服装口径】\n- 顾明昭：“黑色长袍。”',
    '## 服装口径\n1. 顾明昭：黑色长袍。',
    '**服装口径**\n\n顾明昭：黑色长袍。',
  ])('ignores costume descriptions in %s', (description) => {
    const prompt = '人物：顾明昭\n' + description
    expect(hasPromptSpeech(prompt)).toBe(false)
    expect(speakingVoices(card(prompt), [dressed])).toEqual([])
  })

  it.each([
    '【服装锁定】 顾明昭：黑色长袍。\n小星：“到了。”',
    `${wardrobe}\n小星：“到了。”`,
    `${wardrobe}\n小星：到了。`,
    `${wardrobe}\n小星：服装口径：和昨天一样。`,
    `${wardrobe}；台词：小星：到了。`,
    '服装口径：\n顾明昭：黑色长袍。\n台词：小星：到了。',
    '## 服装口径\n顾明昭：黑色长袍。\n【配音指令】\n- 小星：到了。',
    '【服装口径】\n顾明昭：黑色长袍。\n镜头二：小星：到了。',
  ])('keeps actual dialogue after costume descriptions in %s', (description) => {
    expect(hasPromptSpeech('人物：顾明昭、小星\n' + description)).toBe(true)
    expect(speakingVoices(card(description), [dressed, actor])).toMatchObject([
      { name: '小星', clear_dialogue: true },
    ])
  })

  it.each(['造型锁定', '服饰', '发型', '妆发设定', '衣着说明', '穿搭描述'])('ignores %s even with dialogue on the same card', (label) => {
    const prompt = '【' + label + '】 顾明昭：黑色长袍。\n小星@[儿童声线](voice)：「走吧。」'
    expect(speakingVoices(card(prompt), [dressed, actor])).toEqual([
      { name: '小星', slot: 'asset:11/child', status: 'bound', clear_dialogue: true },
    ])
  })

  it.each([
    '【服装锁定】 顾明昭：黑色长袍。小星：「走吧。」',
    '【服饰】\n顾明昭：黑色长袍。\n小星：「走吧。」',
    '【服装锁定】\n顾明昭：黑色长袍。台词：小星：走吧。',
    '【发型】 顾明昭：长发；镜头二：小星：「走吧。」',
    '【造型】\n- 顾明昭：黑色长袍。\n- 小星：白色长裙。\n小星：「走吧。」',
    '顾明昭（沉默）：点了点头。\n小星：「走吧。」',
    '顾明昭（默不作声）：点了点头。\n小星：「走吧。」',
    '顾明昭（一言不发）：点了点头。\n小星：「走吧。」',
    '【造型锁定】 顾明昭：“袖口印有字样；小星：到此为止。”。小星：「走吧。」',
  ])('retains the only speaker after an appearance or silent action in %s', (prompt) => {
    expect(hasPromptSpeech('人物：顾明昭、小星\n' + prompt)).toBe(true)
    expect(speakingVoices(card(prompt, [face]), [dressed, actor])).toEqual([
      { name: '小星', slot: 'asset:11/child', status: 'bind_existing', clear_dialogue: true },
    ])
  })

  it('keeps quoted styling, actual words after a pause and silent offscreen thoughts distinct', () => {
    const look = '【造型锁定】 顾明昭：“袖口印有字样；小星：停下。”'
    expect(hasPromptSpeech(look)).toBe(false)
    expect(speakingVoices(card(look), [actor, dressed])).toEqual([])
    expect(hasPromptSpeech('人物：顾明昭\n顾明昭（沉默）：点了点头。')).toBe(false)
    const call = '【服装】\n顾明昭：黑衣。\n小星（沉默，OS）@[儿童声线](voice)：「还好。」'
    expect(speakingVoices(card(call), [dressed, actor])).toMatchObject([{ name: '小星', status: 'bound', clear_dialogue: false }])
    const real = '【发型】 顾明昭：长发。小星（沉默片刻后说）：「发型：和昨天一样。」'
    expect(speakingVoices(card(real), [actor, dressed])).toMatchObject([{ name: '小星', clear_dialogue: true }])
  })

  it('keeps an offscreen speaker offscreen when the same character has a costume entry', () => {
    const prompt = '服装口径：小星：黑色长袍。\n小星（OS）@[儿童声线](voice)：「我看到了。」'
    expect(speakingVoices(card(prompt), [actor])).toEqual([
      { name: '小星', slot: 'asset:11/child', status: 'bound', clear_dialogue: false },
    ])
  })

  it('identifies a named phone speaker with no face or project character, even when the phone is the only speech', () => {
    const phone = '【服装口径】\n顾明昭：黑色长袍。\n镜头一：车里点开免提。顾经理（画外电话里的声音，语速很急）：「会议马上开始。」'
    expect(speakingVoices(card(phone), [actor])).toEqual([
      { name: '顾经理', slot: 'unresolved:顾经理/', status: 'identify_speaker', clear_dialogue: false },
    ])
    const registered = { character_id: 'manager', name: '顾经理', voice_profiles: [{ voice_period_id: 'adult' }] }
    expect(speakingVoices(card(phone), [actor, registered])).toMatchObject([
      { name: '顾经理', slot: 'character:manager/adult', status: 'missing', clear_dialogue: false },
    ])
    const approved = { ...registered, voice_profiles: [{ ...child, voice_period_id: 'adult' }] }
    expect(speakingVoices(card(phone.replace('）：「', '）@[电话声线](voice)：「')), [approved])).toMatchObject([
      { name: '顾经理', slot: 'character:manager/adult', status: 'bound', clear_dialogue: false },
    ])
  })

  it('does not require a new character identity for directions and on-screen examples of a phone cue', () => {
    expect(speakingVoices(card('负面提示：顾经理（画外电话里的声音）：「请进。」'), [actor])).toEqual([])
    expect(speakingVoices(card('镜头一：屏幕文字：「顾经理（画外电话里的声音）：『请进』。」'), [actor])).toEqual([])
    expect(speakingVoices(card('旁白（VO）：「三天以后。」'), [actor])).toEqual([])
    expect(speakingVoices(card('顾经理（画外电话中没有发声）：「无对白。」'), [actor])).toEqual([])
  })
})
