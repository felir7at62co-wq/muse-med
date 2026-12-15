import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { compressRecording } from '../src/video-compress.ts'

let cwd: string
let input: string
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'muse-recording-'))
  input = join(cwd, '制作证明.mp4')
  await writeFile(input, Buffer.alloc(300000))
})
afterEach(async () => { await rm(cwd, { recursive: true, force: true }) })

function fixture(sizes: number[], duration = 2, audio = true) {
  const controller = new AbortController()
  const encodes: (readonly string[])[] = []
  const runtime: Parameters<typeof compressRecording>[0] = {
    resolveExecutable: async (name: string) => name,
    spawn({ argv }) {
      const encode = argv.includes('libx264')
      if (encode) {
        const output = argv.at(-1)
        if (!output) throw new Error('Missing recording output path')
        encodes.push(argv)
        writeFileSync(output, Buffer.alloc(sizes.shift() ?? 400000))
      }
      const text = JSON.stringify({
        format: { duration: encodes.length ? duration : 2 },
        streams: [{ codec_type: 'video', width: 2560, height: 1440 },
          ...(!encodes.length || audio ? [{ codec_type: 'audio' }] : [])],
      })
      return {
        stdin: undefined,
        stdout: undefined,
        stderr: undefined,
        control: undefined,
        done: Promise.resolve({ exitCode: 0, signal: null }),
        waitForExit: async () => true,
        terminate() {},
        collected: { stdout: { readFrom: () => ({ text, nextOffset: Buffer.byteLength(text), lossy: false }) } },
      }
    },
  }
  return { encodes, controller, run: (limit = 0.2) => compressRecording(runtime, input, cwd, limit, controller.signal) }
}

it('delivers immediately and preserves an existing output', async () => {
  const { encodes, run } = fixture([200000])
  const result = await run()
  expect(result).toEqual({ path: join(cwd, '制作证明_压缩版.mp4'), bytes: 200000, attempts: 1 })
  await expect(run()).rejects.toThrow('未覆盖')
  expect(encodes).toHaveLength(1)
  expect((await readFile(input)).length).toBe(300000)
})

it('reuses a small recording without encoding', async () => {
  const { run, encodes } = fixture([])
  expect(await run(9.5)).toEqual({ path: input, bytes: 300000, attempts: 0 })
  expect(encodes).toHaveLength(0)
})

it('lowers the bitrate only on overshoot', async () => {
  const { run, encodes } = fixture([220000, 190000])
  expect((await run()).attempts).toBe(2)
  const [first, second] = encodes.map(args => Number.parseInt(args[args.indexOf('-b:v') + 1] ?? '', 10))
  if (!first || !second) throw new Error('Expected two positive recording bitrates')
  expect(second).toBeLessThan(first)
})

it('limits overshoot to two attempts and cleans temporary files', async () => {
  const { run, encodes } = fixture([230000, 220000])
  await expect(run()).rejects.toThrow('仍超限')
  expect(encodes).toHaveLength(2)
  expect(await readdir(cwd)).toEqual(['制作证明.mp4'])
})

it('rejects truncated or silent outputs and cancellation', async () => {
  await expect(fixture([150000], 1).run()).rejects.toThrow('时长')
  await expect(fixture([150000], 2, false).run()).rejects.toThrow('音轨')
  const { controller, run } = fixture([])
  controller.abort()
  await expect(run()).rejects.toThrow()
  expect(await readdir(cwd)).toEqual(['制作证明.mp4'])
})
