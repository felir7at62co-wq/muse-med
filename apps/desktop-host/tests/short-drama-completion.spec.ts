import { AttachmentId } from '@deepseek-ai/dsh-attachment'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { expect, it } from 'vitest'
import { shortDramaDraftRequirement } from '../src/short-drama-completion.ts'

function instruction(text: string) {
  return createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
}

it('keeps individually listed episodes separate and expands an explicitly requested range', () => {
  const request = instruction('交付第三、五集、第八,十集、第十二，十四集及第十六到十八集的成片和对应草稿')
  expect(shortDramaDraftRequirement([request])).toEqual({ episodes: [3, 5, 8, 10, 12, 14, 16, 17, 18], series: false })
})

it('excludes reference and completed episodes and ignores zero and out-of-range identifiers', () => {
  const request = instruction('交付第0集、第1000集、第十集已完成，参考第十一集，参考 EP04，EP00，EP06 和第九集的成片与草稿')
  expect(shortDramaDraftRequirement([request])).toEqual({ episodes: [6, 9], series: false })
})

it('uses an episode specified in a separate sentence when the delivery instruction omits it', () => {
  expect(shortDramaDraftRequirement([instruction('这次做第十一集。请保存 MP4 和剪映草稿。')]))
    .toEqual({ episodes: [11], series: false })
})

it('retains an all-episodes assignment across an image-only message and clears it on explicit review-only input', () => {
  const request = instruction('Export an MP4 and a CapCut draft for all episodes.')
  const screenshot = createUserMessage({ source: { kind: 'user' }, content: [{
    type: 'image', attachment: { attachmentId: AttachmentId(`sha256:${'a'.repeat(64)}`), mediaType: 'image/png', bytes: 3, width: 1, height: 1 },
  }] })
  expect(shortDramaDraftRequirement([request, screenshot])).toEqual({ episodes: [], series: true })
  expect(shortDramaDraftRequirement([request, screenshot, instruction('只预览，输出报告。')])).toBeUndefined()
  expect(shortDramaDraftRequirement([request, instruction('只给成片，不用导出剪映草稿')])).toBeUndefined()
})

it('requires both deliverables in the action and leaves draft-only and video-only work alone', () => {
  expect(shortDramaDraftRequirement([instruction('剪映草稿仅供参考。请输出成片。')])).toBeUndefined()
  expect(shortDramaDraftRequirement([instruction('输出剪映草稿。')])).toBeUndefined()
  expect(shortDramaDraftRequirement([instruction('只做预览再导出成片与草稿。')])).toBeUndefined()
})
