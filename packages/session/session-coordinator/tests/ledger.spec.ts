/** Stored task records keep their human-input anchors, and routing projections keep only declared report fields. */
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { coordinationDomain, latest, reportTask } from '../src/ledger.ts'
import { equivalentStep, fileVersion, invalidInput, productionOrder, stageProgress, waitingFor } from '../src/production-queue.ts'

const schema = coordinationDomain.tables.tasks.valueSchema

const ordinary = {
  revision: 1, key: 'episode-two', requestHash: 'a'.repeat(64), instructions: 'Revise episode two only.', reason: 'Owner asked.',
  sourceSeq: 3, messageId: 'message-1', briefId: 'brief-1', forwardedIds: ['message-1'], sessionId: 'worker-1',
  createSession: true, cwd: '/worker', sourceCwd: '/main', videoKey: null, status: 'running', report: null, issue: null,
  noticeId: 'notice-1', notifiedStatus: null,
}

const reconciliation = {
  ...ordinary, revision: 2, key: 'check-episode-two', forwardedIds: [], status: 'reconciling',
  reconciliation: { throughSeq: 9, humanSeq: 3, humanMessageId: 'message-1' },
}

function record(...attempts: object[]) {
  return { id: 'task-1', owner: 'main-1', title: 'Deliver episode two', createdAt: 1, attempts }
}

function issues(value: object): string[] {
  const result = schema.safeParse(value)
  return result.success ? [] : result.error.issues.map(issue => issue.message)
}

const stage = { episode: 6, stage: 'check', unit: 'main', after: [], queued: 1 }

function planned(id: string, step: object = {}, change: object = {}) {
  return schema.parse({ ...record({ ...ordinary, unattendedProduction: true, production: { ...stage, ...step }, ...change }), id })
}

it('prioritizes only ready finishing work in the same request, eventually letting older work go first', () => {
  const input = [planned('old', { stage: 'prepare' }), schema.parse(record(ordinary)),
    planned('edit', { stage: 'edit', queued: 4 }), planned('other', {}, { sourceSeq: 1 }),
    planned('near', { stage: 'candidate', queued: 6 })]
  expect(productionOrder(input, 10).map(task => task.id)).toEqual(['near', 'task-1', 'edit', 'other', 'old'])
  expect(productionOrder(input, 600002).map(task => task.id)).toEqual(['old', 'task-1', 'near', 'other', 'edit'])
  expect(issues(record({ ...ordinary, production: stage }))).toContain('Missing unattended assignment')
  const rows = [...input, planned('file', { stage: 'candidate', evidence: '1'.repeat(64) }, { status: 'completed' }),
    planned('stale', { stage: 'candidate', after: [{ id: 'file', revision: 2 }] }, { status: 'completed' }),
    planned('cloud', { watchPending: true }, { status: 'blocked' }),
    planned('modified', {}, { status: 'completed', changedInputSeq: 11 })]
  expect(stageProgress(rows, latest(planned('scope')))).toEqual({ queued: 0, active: 3, watching: 1, attention: 2, finished: 1, candidates: 1 })
})

it('reuses receipts through a project alias but not through redirected children', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'project-alias-')))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const project = join(root, 'project'), alias = join(root, 'short')
  await mkdir(project)
  await mkdir(join(project, 'real'))
  await symlink(project, alias, 'junction')
  await symlink(join(project, 'real'), join(project, 'redirect'), 'junction')
  await symlink(root, join(project, 'outside'), 'junction')
  const file = join('real', 'candidate.txt')
  await writeFile(join(project, file), 'candidate')
  await writeFile(join(root, 'foreign.txt'), 'not in project')
  const version = (path: string) => fileVersion(latest(planned('check', {}, {
    cwd: alias, status: 'completed', report: { files: [{ path }], outcome: 'completed', summary: 'candidate', throughSeq: 1 },
  })))
  const expected = await version(join(project, file))
  expect(expected).toMatch(/^[a-f0-9]{64}$/u)
  expect(await version(join(alias, file))).toBe(expected)
  expect(await version(file)).toBe(expected)
  expect(await version(join(alias, 'redirect', 'candidate.txt'))).toBeUndefined()
  expect(await version(join(alias, 'outside', 'foreign.txt'))).toBeUndefined()
})

it('bounds file checks to nonempty regular files under the project and never trusts an unverified receipt', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'scope-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const path = join(cwd, 'caption.txt')
  const report = { files: [{ path }], outcome: 'completed', summary: 'candidate', throughSeq: 4 }
  const data = { cwd, status: 'completed', report }
  const check = planned('verified', {}, data)
  const original = latest(check)
  expect(await fileVersion(original)).toBeUndefined()
  await writeFile(path, '')
  for (const name of [path, cwd, tmpdir()]) {
    expect(await fileVersion(latest(planned('test', {}, { ...data, report: { ...report, files: [{ path: name }] } })))).toBeUndefined()
  }
  await writeFile(path, 'valid')
  const evidence = await fileVersion(original)
  const stored = planned('verified', { evidence }, data)
  expect(await equivalentStep([stored], original)).toEqual(stored)
  expect(await equivalentStep([], latest(schema.parse(record(ordinary))))).toBeUndefined()
  await expect(equivalentStep([stored], { ...original, instructions: 'New evidence' })).rejects.toThrow('不同指令')
  await expect(equivalentStep([stored], { ...original, videoKey: 'new' })).rejects.toThrow('不同指令')
  await expect(equivalentStep([check], original)).rejects.toThrow('原成果')
  await writeFile(path, 'two new words')
  await expect(equivalentStep([stored], original)).rejects.toThrow('原成果')
})

it('waits for an original watch, rejects stale or foreign links and checks a shared prerequisite once', async () => {
  const link = { id: 'upstream', revision: 1 }
  const downstream = latest(planned('downstream', { after: [link, link] }))
  const ordinaryTask = schema.parse(record(ordinary))
  expect(waitingFor(latest(ordinaryTask), new Map())).toBeNull()
  for (const tasks of [[], [planned(link.id, {}, { revision: 2 })], [planned(link.id, {}, { sourceSeq: 4 })],
    [{ ...ordinaryTask, id: planned(link.id).id }]]) {
    await expect(equivalentStep(tasks, downstream)).rejects.toThrow('前置任务')
    expect(waitingFor(downstream, new Map(tasks.map(task => [task.id, task])))).toEqual({ id: link.id, waiting: false })
  }
  const report = { files: [], outcome: 'blocked', throughSeq: 8, summary: 'watching' }
  const failed = planned(link.id, { stage: 'cloud' }, { status: 'blocked', report })
  expect(waitingFor(downstream, new Map([[link.id, failed]]))).toEqual({ id: link.id, waiting: false })
  const watch = planned(link.id, { stage: 'cloud', watchPending: true }, { status: 'blocked', report })
  expect(waitingFor(downstream, new Map([[link.id, watch]]))).toEqual({ id: link.id, waiting: true })
  const complete = planned(link.id, {}, { status: 'completed', report: { ...report, outcome: 'completed' } })
  const index = new Map([[link.id, complete]])
  expect(waitingFor(downstream, index)).toBeNull()
  expect(await invalidInput(downstream, index)).toBe(link.id)
})

it('accepts a forwarded assignment followed by a reconciliation anchored to its human input', () => {
  expect(issues(record(ordinary, reconciliation))).toEqual([])
})

it('binds a retained redispatch to the previous worker, directory, revision and original input', () => {
  const previous = { ...ordinary, status: 'needs-report' }
  const resumed = { ...previous, revision: 2, status: 'dispatching', createSession: false, messageId: 'next-brief', briefId: 'next-brief',
    forwardedIds: [], redispatch: { after: 'needs-report' } }
  const mismatch = 'Retained re-dispatch must continue its original worker and input'
  expect(issues(record(previous, resumed))).toEqual([])
  expect(issues(record(resumed))).toContain(mismatch)
  for (const change of [{ revision: 4 }, { sessionId: 'another-worker' }, { cwd: '/other' }, { sourceSeq: 8 }, { redispatch: { after: 'stopped' } },
    { forwardedIds: ['other'] }, { briefId: 'different' }, { briefId: previous.messageId, messageId: previous.messageId }]) {
    expect(issues(record(previous, { ...resumed, ...change }))).toContain(mismatch)
  }
})

it.each([
  ['without forwarded human input', { ...ordinary, forwardedIds: [] }],
  ['marked as reconciling', { ...ordinary, status: 'reconciling' }],
])('rejects a stored ordinary assignment %s', (_label, attempt) => {
  expect(issues(record(attempt))).toEqual(['Ordinary assignments require forwarded human input'])
})

it.each([
  ['anchors another human message', { ...reconciliation, reconciliation: { ...reconciliation.reconciliation, humanMessageId: 'message-2' } }],
  ['anchors input after its recorded worker position', { ...reconciliation, reconciliation: { ...reconciliation.reconciliation, humanSeq: 10 } }],
  ['forwards human input again', { ...reconciliation, forwardedIds: ['message-1'] }],
])('rejects a stored reconciliation that %s', (_label, attempt) => {
  expect(issues(record(ordinary, attempt))).toEqual(['Reconciliation must retain its existing human input anchor without forwarding it'])
})

it('fails loudly when a task has no assignment revision', () => {
  const task = schema.parse(record(ordinary))
  expect(() => latest({ ...task, attempts: [] })).toThrow('Task has no assignment revisions')
})

it('keeps a report file description only when the worker declared one', () => {
  const task = schema.parse(record({ ...ordinary, status: 'completed', report: {
    outcome: 'completed', summary: 'Delivered', throughSeq: 8,
    files: [{ path: '/worker/described.md', description: 'Episode two' }, { path: '/worker/plain.md' }],
  } }))
  expect(reportTask(task).report?.files).toStrictEqual([
    { path: '/worker/described.md', description: 'Episode two' },
    { path: '/worker/plain.md' },
  ])
})

it('returns workspace warnings in the report card after the task has been persisted', () => {
  const warning = 'Workspace attachment failed during the original dispatch.'
  const task = schema.parse(record({ ...ordinary, warnings: [warning] }))
  expect(reportTask(task).warnings).toEqual([warning])
})
