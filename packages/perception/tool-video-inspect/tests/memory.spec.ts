/** The host pool size follows CPU threads and memory, and the memory check names the exceeded limit with its numbers. */
import { totalmem } from 'node:os'
import { expect, it, onTestFinished, vi } from 'vitest'
import { hostSlotCount, memoryShortage, readMemory } from '../src/memory.ts'

const GIB = 1024 ** 3
const limits = { maxHeapRatio: 0.8, maxMemoryRatio: 0.7 }

it('sizes the pool by a quarter of the threads from 2 to 8 and at most one slot per 2 GiB of memory', () => {
  expect(hostSlotCount(10, 64 * GIB)).toBe(2)
  expect(hostSlotCount(64, 64 * GIB)).toBe(8)
  expect(hostSlotCount(32, 8 * GIB)).toBe(4)
  expect(hostSlotCount(16, 3 * GIB)).toBe(1)
})

it('names the heap limit first, then resident memory, and passes below both or with both checks off', () => {
  const calm = { heapUsed: 1 * GIB, heapLimit: 4 * GIB, rss: 2 * GIB, total: 16 * GIB }
  expect(memoryShortage(calm, limits)).toBeUndefined()
  expect(memoryShortage({ ...calm, heapUsed: 3.5 * GIB, rss: 15 * GIB }, limits))
    .toBe('Muse\'s JavaScript memory is at 3.5 GB of the 4.0 GB it may use (start limit 80%)')
  expect(memoryShortage({ ...calm, rss: 12 * GIB }, limits)).toBe('Muse is using 12.0 GB of this computer\'s 16.0 GB memory (start limit 70%)')
  expect(memoryShortage({ ...calm, heapUsed: 3.9 * GIB, rss: 15 * GIB }, { maxHeapRatio: 0, maxMemoryRatio: 0 })).toBeUndefined()
})

it('reads the process heap, its limit, resident memory and the memory available to the process', () => {
  const reading = readMemory()
  expect(reading.heapUsed).toBeGreaterThan(0)
  expect(reading.heapLimit).toBeGreaterThan(reading.heapUsed)
  expect(reading.rss).toBeGreaterThan(0)
  expect(reading.total).toBeGreaterThan(reading.rss)
})

it('uses the smaller process or machine memory limit and treats zero as unconstrained', () => {
  const machineMemory = totalmem()
  const smallerLimit = Math.floor(machineMemory / 2)
  const constrained = vi.spyOn(process, 'constrainedMemory')
    .mockReturnValueOnce(smallerLimit)
    .mockReturnValueOnce(machineMemory * 2)
    .mockReturnValueOnce(0)
  onTestFinished(() => { constrained.mockRestore() })

  expect(readMemory().total).toBe(smallerLimit)
  expect(readMemory().total).toBe(machineMemory)
  expect(readMemory().total).toBe(machineMemory)
})
