/** Session entry point for a same-source pronunciation trial on an issued reorder. */
import { isAbsolute } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { createFileCaptureChannel, createMediaToolkit } from './ffmpeg.ts'
import { localClipRepairBindingSchema, type LocalClipRepairVerifier } from './local-clip-evidence.ts'
import { episodeNumberOf } from './paths.ts'
import { trialSameSourceDialogue } from './same-source-dialogue-trial.ts'
import { jsonEvidenceOutput } from './tool-json-output.ts'
import type { RenderSettings } from './types.ts'

const samples = {
  type: 'object', additionalProperties: false, properties: {
    start_sample: { type: 'integer', required: true, description: '从零开始的48kHz采样点，包含起点。' },
    end_sample: { type: 'integer', required: true, description: '从零开始的48kHz采样点，不包含终点。' },
  },
} as const

/**
 * Register a local trial that issues technical evidence for a pending candidate.
 * @param scope - The renderer's service scope.
 * @param settings - Media channel and executable configuration.
 * @param verifyClip - Host verifier for the original tool receipt.
 */
export function registerSameSourceDialogueTrialTool(scope: Context, settings: RenderSettings,
  verifyClip: LocalClipRepairVerifier): void {
  scope.tools.register(defineTool({
    name: 'drama_trial_same_source_dialogue',
    description: '在已由 drama_repair_clip 换序并回读画面的同一支候选内，做一个可试听的同源单音替换实验。结果只是试听候选：保留原片、试听回执和待核结果，读音和听感对不对要另有证据，不能直接当正式成片归档。'
      + '使用换序后的48kHz时钟，画面、时长及窗外声音保持原样。'
      + '返回独立待验文件和技术回执，不登记读音通过，不用于正式选源。',
    parameters: {
      project: { type: 'string', required: true, description: '当前授权工作区中的项目根目录。' },
      episode: { type: 'integer', required: true, description: '这次原生换序的集号。' },
      reorder_receipt: { type: 'object', required: true, additionalProperties: true,
        description: '完整复制 drama_repair_clip 输出的原生换序回执。须匹配宿主记录。' },
      target: { ...samples, required: true, description: '换序候选上的目标音节窗口。' },
      donor: { ...samples, required: true, description: '同一候选内已核对的供体音节窗口。' },
      ambience: { ...samples, description: '如有需要，选同候选内最多50毫秒环境声，与供体一起补足目标长度。' },
      gain: { type: 'number', required: true, description: '供体增益倍数，范围0.25至2。' },
      fade_samples: { type: 'integer', required: true, description: '两端淡化长度，每端1至480采样点。' },
    },
    output: jsonEvidenceOutput,
    execute: async ({ project, episode, reorder_receipt, target, donor, ambience, gain, fade_samples }, exec) => {
      const session = exec.agent?.session
      if (session === undefined || session.header.origin === 'subagent') throw new Error('请在普通 Muse 会话制作同源试听候选。')
      const policy = scope.sandboxPolicy.resolve({ session })
      if (policy.mode === 'read-only') throw new Error('当前 Muse 会话只能读取文件，不能写入试听候选。')
      if (!Number.isSafeInteger(episode) || episode < 1) throw new Error('同源试听需要正整数集号。')
      const result = localClipRepairBindingSchema.safeParse(reorder_receipt)
      if (!result.success) throw new Error('同源试听需要原生换序输出的完整技术回执。')
      const reordered = result.data
      const { signal } = exec
      const workspace = await scope.fs.resolve(policy.workspaceRoot, { signal })
      const directory = await scope.fs.resolve(project, { cwd: policy.workspaceRoot, signal })
      const projectPath = scope.fs.processPath(directory)
      if (!isAbsolute(projectPath) || !scope.fs.contains(workspace, directory)
        || (await scope.fs.stat(directory, signal))?.type !== 'directory' || reordered.episode !== episodeNumberOf(episode)) {
        throw new Error('项目和集号必须对应当前授权工作区及实际换序回执。')
      }
      verifyClip(session, reordered, signal, { matchingReorder: true })
      const window = ({ start_sample, end_sample }: typeof target) => ({ startSample: start_sample, endSample: end_sample })
      const toolkit = createMediaToolkit({ ffmpeg: settings.ffmpeg, ffprobe: settings.ffprobe,
        channel: settings.channel ?? createFileCaptureChannel(signal) })
      const trial = await trialSameSourceDialogue(toolkit, {
        project: projectPath, episode, reordered,
        recipe: { target: window(target), donor: window(donor),
          ...(ambience === undefined ? {} : { ambience: window(ambience) }), gain, fadeSamples: fade_samples },
      }, signal)
      const { ambience: roomTone, ...recipe } = trial.recipe
      return { ...trial, recipe: { ...recipe, ...(roomTone === undefined ? {} : { ambience: roomTone }) } }
    },
  }))
}
