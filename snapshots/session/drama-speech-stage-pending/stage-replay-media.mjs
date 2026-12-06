import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { writeFileSync, writeSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { basename, isAbsolute, relative, resolve, sep } from 'node:path'
import { projectDeliveryPaths } from '../drama-project-delivery/artifact-fixture.mjs'
import { assertStagePending, bindStageEvidence } from './bind-stage-evidence.mjs'

const commands = new Set(['speech-stage-fixture-ffmpeg', 'speech-stage-fixture-ffprobe'])
const knownVideo = new Set(['source.mp4', 'shot_001.mp4', 'subtitled.mp4', 'candidate.mp4', 'output.mp4'])
export const name = 'strict-speech-stage-replay-media'
export const inject = ['tools', 'sessionCoordinator']

function probeVideo(file) {
  assert.ok(knownVideo.has(file))
  const final = file === 'candidate.mp4' || file === 'subtitled.mp4' || file === 'output.mp4'
  const clock = final ? { start_time: '0', duration: '5' } : {}
  return {
    // Omit reference source time bases in this scenario to match the existing
    // animation renderer fixture. Its exact-frame alternate has a separate owner.
    streams: [
      { codec_type: 'video', codec_name: 'h264', width: 480, height: 854, avg_frame_rate: '24/1', r_frame_rate: '24/1',
        ...(final ? { ...clock, nb_frames: '120' } : {}) },
      ...(file === 'subtitled.mp4' ? [] : [{
        codec_type: 'audio', codec_name: 'aac', sample_rate: '48000', channels: 2, ...clock,
      }]),
    ],
    format: { duration: '5', size: '5000000', bit_rate: '8000000' },
  }
}
function within(cwd, path) {
  const part = relative(cwd, resolve(cwd, path))
  return part !== '' && part !== '..' && !part.startsWith('..' + sep) && !isAbsolute(part)
}

/** Real tools run through the Headless loader. Stub only process-level input/output for media. */
export function apply(ctx) {
  const cwd = process.cwd()
  const project = resolve(cwd, '.dsh/stage-demo')
  let bound
  assert.equal(ctx.sessionCoordinator.mode.unattended, true)
  ctx.effect(() => {
    const original = childProcess.spawn
    const pending = new Set()
    childProcess.spawn = function (command, args, options) {
      if (!commands.has(command)) return original(command, args, options)
      assert.ok(Array.isArray(options.stdio) && typeof options.stdio[1] === 'number')
      const stdout = options.stdio[1]
      const child = new EventEmitter()
      const completed = Promise.withResolvers()
      pending.add(completed.promise)
      queueMicrotask(() => {
        try {
          const target = args.at(-1)
          if (command.endsWith('-ffprobe')) {
            assert.ok(within(cwd, target))
            writeSync(stdout, JSON.stringify(probeVideo(basename(target))))
          } else if (target === '-' && args.includes('null')) {
            if (args.includes('showinfo')) writeSync(options.stdio[2], '[Parsed_showinfo_0] n: 0\n')
          } else {
            assert.ok(args.includes('-y') && within(cwd, target), 'Unexpected media mutation')
            writeFileSync(target, 'fixture encoded media\n')
          }
          child.emit('close', 0)
        } catch (error) {
          child.emit('error', error)
          child.emit('close', 1)
        } finally {
          pending.delete(completed.promise)
          completed.resolve()
        }
      })
      return child
    }
    syncBuiltinESMExports()
    return async () => {
      childProcess.spawn = original
      syncBuiltinESMExports()
      await Promise.all(pending)
    }
  })

  ctx.on('tools/post-execute', async (exec, result, next) => {
    const observed = await next()
    if (!['call_speech_stage_prepare', 'call_speech_stage_render', 'call_speech_stage_finalize'].includes(exec.callId)
      || observed.kind !== 'accept') return observed
    assert.equal(result.isError, false, JSON.stringify(result.content))
    const report = JSON.parse(result.content[0].text)
    const projected = projectDeliveryPaths(report, cwd)
    if (exec.callId === 'call_speech_stage_render') {
      bound = await bindStageEvidence(project)
      const log = projected.log_path
      assert.match(log, /\/exports\/\.render_cache\/01\/resume-[a-z0-9]+\/render\.log$/iu)
      assert.ok(projected.written.includes(log))
      const stableLog = log.replace(/\/resume-[a-z0-9]+\/render\.log$/iu, '/resume-{{staging}}/render.log')
      projected.log_path = stableLog
      projected.written = projected.written.map(path => path === log ? stableLog : path)
    }
    if (exec.callId === 'call_speech_stage_finalize') {
      assert.ok(bound, 'Real render never issued the evidence')
      assert.ok(report.ok && report.delivery_package, JSON.stringify(report.checks))
      const proof = await assertStagePending(project, report, bound)
      writeFileSync(resolve(cwd, 'stage-proof.json'), JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' })
      const sourceCheck = projected.checks.find(check => check.id === 'output_source_record')
      const actualPrefix = '清单记录 ' + bound.renderedAt + ' 渲染的'
      assert.ok(sourceCheck.ok && sourceCheck.detail.startsWith(actualPrefix))
      sourceCheck.detail = sourceCheck.detail.replace(actualPrefix, '清单记录 {{rendered_at}} 渲染的')
    }
    return { kind: 'accept',
      content: [{ type: 'text', text: JSON.stringify(projected, null, 2) }],
    }
  })
}
