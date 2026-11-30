/** Host memory readings, the pool size a host affords and the memory check that stops new frame decoding. */
import { totalmem } from 'node:os'
import { getHeapStatistics } from 'node:v8'

/** One reading of the Host process and machine memory, in bytes. */
export interface MemoryReading {
  /** JavaScript heap in use. */
  readonly heapUsed: number
  /** Largest JavaScript heap the process may grow to; passing it ends the process. */
  readonly heapLimit: number
  /** Resident memory of the process. */
  readonly rss: number
  /** Memory available to the process: the container or job limit when one is set, otherwise the machine's memory. */
  readonly total: number
}

/** Deployment-resolved memory limits; a ratio of zero turns its check off. */
export interface MemoryLimits {
  /** Largest share of `heapLimit` in use at which a new inspection still starts. */
  readonly maxHeapRatio: number
  /** Largest share of `total` resident at which a new inspection still starts. */
  readonly maxMemoryRatio: number
}

const GIB = 1024 ** 3
/** Machine memory assumed for one simultaneous inspection when the pool is sized by the host. */
const SLOT_MEMORY_BYTES = 2 * GIB

/**
 * Read the current process and machine memory.
 * @returns Heap use and limit, resident memory and the memory available to the process.
 */
export function readMemory(): MemoryReading {
  const heap = getHeapStatistics()
  const constrained = process.constrainedMemory()
  return { heapUsed: heap.used_heap_size, heapLimit: heap.heap_size_limit, rss: process.memoryUsage.rss(),
    total: constrained > 0 ? Math.min(constrained, totalmem()) : totalmem() }
}

/**
 * Pool size of a host whose deployment sets none: a quarter of its CPU threads from 2 to 8, and no more than one
 * inspection per 2 GiB of memory.
 * @param threads - CPU threads available to the process.
 * @param memoryBytes - Memory available to the process.
 * @returns The number of simultaneous inspections, at least 1.
 */
export function hostSlotCount(threads: number, memoryBytes: number): number {
  const byThreads = Math.min(8, Math.max(2, Math.floor(threads / 4)))
  return Math.max(1, Math.min(byThreads, Math.floor(memoryBytes / SLOT_MEMORY_BYTES)))
}

function gib(bytes: number): string {
  return `${(bytes / GIB).toFixed(1)} GB`
}

/**
 * Why no new inspection may start now, or undefined when memory allows one.
 * @param reading - Current memory.
 * @param limits - Deployment limits.
 * @returns A sentence naming the exceeded limit and its numbers.
 */
export function memoryShortage(reading: MemoryReading, limits: MemoryLimits): string | undefined {
  if (limits.maxHeapRatio > 0 && reading.heapUsed > reading.heapLimit * limits.maxHeapRatio) {
    return `Muse's JavaScript memory is at ${gib(reading.heapUsed)} of the ${gib(reading.heapLimit)} it may use `
      + `(start limit ${Math.round(limits.maxHeapRatio * 100)}%)`
  }
  if (limits.maxMemoryRatio > 0 && reading.rss > reading.total * limits.maxMemoryRatio) {
    return `Muse is using ${gib(reading.rss)} of this computer's ${gib(reading.total)} memory `
      + `(start limit ${Math.round(limits.maxMemoryRatio * 100)}%)`
  }
  return undefined
}
