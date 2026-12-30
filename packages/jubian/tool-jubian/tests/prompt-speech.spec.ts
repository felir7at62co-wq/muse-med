/** Voice preview advice for spoken, silent and off-screen storyboard content. */
import { describe, expect, it } from 'vitest'
import { voiceContinuityReview } from '../src/prompt-speech.ts'

describe('voice continuity review', () => {
  it.each([
    '人物：林夏\n镜头1：动作：林夏：转身拿伞。',
    '镜头1：不要 台词：把伞带上。',
    '负面提示：心声：她不会回来。',
    '镜头1：台词（不发声）：把伞带上。',
    '字幕：“把伞带上。”',
    '对白：暂无台词',
  ])('keeps non-speech cues silent with or without audio: %s', (prompt) => {
    for (const hasAudio of [false, true]) {
      expect(voiceContinuityReview(prompt, hasAudio)).toStrictEqual({
        status: 'no_dialogue_detected',
        message: '未从本卡提示词识别到明确对白；如实际有对白，请人工核对。',
      })
    }
  })

  it.each([
    '对白：林夏：把伞带上。',
    '角色：林夏\n镜头1：近景，林夏（低声）：把伞带上。',
    '心声：雨要下到什么时候？',
    '镜头1：她闭口不语。她的内心独白以画外音响起：雨要下到什么时候？',
  ])('flags speech without a reference and omits the source text: %s', (prompt) => {
    expect(voiceContinuityReview(prompt, false)).toStrictEqual({
      status: 'dialogue_without_voice_reference',
      message: '本卡有对白，但未绑定任何声线参考。首包可作为取样来源；若同一角色还会在后续包说话，先核对首包实际声线并绑定同一角色的认可参考，再提交后续包。仅重复文字描述不能保证跨包同音色。',
    })
  })

  it('leaves speaker identity and tone unverified when audio is present', () => {
    expect(voiceContinuityReview('说话人：林夏\n林夏：把伞带上。', true)).toStrictEqual({
      status: 'voice_reference_present_unverified',
      message: '本卡有音频参考，仍须逐角色核对实际说话人、引用身份及生成后的听感；存在参考不保证同音色。',
    })
  })
})
