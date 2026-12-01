// A stand-in for generation: versions queue, run and finish on a clock. Nothing is generated and nothing is paid.
import { addVersion, nextLook, placed, refresh, state, versionsOf } from './state.ts'
import type { Span } from '../src/cut.ts'
import type { Version } from './state.ts'
import { arriving, drawJobs, expect, land, lookAtArrival } from './strip.ts'
import { drawShelfJobs } from './shelf.ts'
import { say } from './util.ts'

/** Tests run the clock faster. */
const SPEED = location.hash.includes('fast') ? 6 : 1
const AT_ONCE = 2

interface Job { version: Version; length: number; started: number; after: number; from: number }
const jobs: Job[] = []
const now = (): number => performance.now() * SPEED

/** Make a new version of a stretch. It is the stretch that was approved, whatever became of the shot since. */
export function generate(span: Span, wait = 0): Version {
  const version = addVersion({ video: span.video, from: span.from, to: span.to, source: nextLook(span), lo: Math.round(span.from), hi: Math.round(span.to) }, { state: 'queued', progress: 0 })
  jobs.push({ version, length: 6400 + (jobs.length % 3) * 900, started: 0, after: now() + 900 + wait, from: 0 })
  refresh()
  return version
}
/** A version that has been running since before the page opened. */
export function running(clipId: string, progress: number, length: number): void {
  const clip = placed(clipId)?.clip
  if (clip === undefined) return
  const version = generate(clip)
  const job = jobs.find(item => item.version === version)
  if (job === undefined) return
  version.state = 'running'
  version.progress = progress
  job.from = progress
  job.length = length
  job.started = now()
}

// Real progress comes in uneven steps; this one slows down towards the end and never goes back.
const eased = (part: number): number => 1 - (1 - part) ** 1.6
let arrival = 0
let landing = false
function tick(): void {
  const time = now()
  let changed = false
  for (const job of [...jobs]) {
    const { version } = job
    if (version.state === 'queued') {
      if (time < job.after || jobs.filter(item => item.version.state === 'running').length >= AT_ONCE) continue
      version.state = 'running'
      job.started = time
      changed = true
    }
    const part = Math.min(1, (time - job.started) / job.length)
    version.progress = Math.max(version.progress, job.from + (1 - job.from) * eased(part))
    if (part < 1) continue
    version.state = 'ready'
    version.progress = 1
    version.fresh = true
    jobs.splice(jobs.indexOf(job), 1)
    changed = true
    const at = state.layout.find(item => versionsOf(item.clip).includes(version))
    if (at !== undefined) say(`镜头 ${String(at.index + 1)} 的第 ${String(versionsOf(at.clip).indexOf(version) + 1)} 版好了`)
  }
  if (arrival > 0 && !landing) {
    const part = Math.min(1, (time - arrival) / 4600)
    const was = arriving.progress
    arriving.progress = Math.max(was, 0.62 + 0.38 * eased(part))
    if (was < 0.8 && arriving.progress >= 0.8) lookAtArrival()
    // A drag is not interrupted.
    if (part >= 1 && !state.busy) {
      landing = true
      arriving.progress = 1
      drawJobs()
      void land()
    }
  }
  if (changed) refresh()
  else {
    drawJobs()
    drawShelfJobs()
  }
}
setInterval(tick, 100)

/** The second video is under way; it goes on only while somebody is looking. */
export function comeIn(): void {
  expect()
  const begin = (): void => {
    if (document.hidden || arrival > 0) return
    arrival = now() + 700
  }
  begin()
  document.addEventListener('visibilitychange', begin)
}
