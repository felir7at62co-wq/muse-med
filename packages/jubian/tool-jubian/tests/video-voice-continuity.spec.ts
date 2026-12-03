import { describe, expect, it } from 'vitest'
import type { NativeVideoPreview } from '@deepseek-ai/dsh-jubian-api'
import { speakingVoices } from '../src/video-voice-continuity.ts'

const url = 'https://assets.example.test/child.wav'
const child = { voice_period_id: 'child', reference_audio_asset_id: 21, reference_audio: url }
const actor = { character_id: 'lead', asset_id: 11, name: '小星', aliases: ['小星星'], voice_profiles: [child] }
const face = { materialType: 'image', materialKey: 'face', materialAssetId: 11 }
const sound = { materialType: 'audio', materialKey: 'voice', materialAssetId: null, materialUrl: url }
type Row = Record<string, unknown>

function card(speech: string, cards: Row[] = [face, sound], models: Row[] | string = cards, intro = '@[小星](face)') {
  return { payload: { storyboardMaterialList: cards,
    modelConfig: JSON.stringify({ prompt: intro + '\n' + speech, materialList: models }) } } as NativeVideoPreview
}

describe('character dialogue voice evidence', () => {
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

  it('leaves action, negative fields, quoted signage and silent characters out of a card that also has spoken dialogue', () => {
    const prompt = ['小星：「到了。」', '镜头二：场景名称：伙伴：客厅。', '镜头三：负面提示：伙伴：「去追！」',
      '镜头四：动作：伙伴（不说话）：「转身。」', '字幕：伙伴：「走吧。」', '旁白：「伙伴：走吧。」'].join('\n')
    expect(speakingVoices(card(prompt, [face, { ...face, materialKey: 'other', materialAssetId: 12 }], [],
      '@[伙伴](other) @[小星](face)'), [])).toMatchObject([{ name: '小星' }])
    expect(speakingVoices(card('@[小星](face)（平静）：「你好。」'), [])).toMatchObject([{ name: '小星', clear_dialogue: true }])
  })
})
