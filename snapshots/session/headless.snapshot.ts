/** Recorded-session replay through the shipped headless `dsh` profile. */

import { assertWorkingBudgetExpectations, deriveShadowedBudgetExpectations, deriveWorkingBudgetExpectations } from './working-budget-oracle.ts'
import { sessionProductBudgetInput } from './muse-session-product/budget.ts'
import { creationBudgetInput } from './muse-creation-ptc/budget.ts'
import { startHttpMcpFixture } from '../../packages/mcp/mcp-client/tests/http-fixture.ts'
import { expectedVisualSpeechHash, visualSpeechRecords } from './drama-subtitle-visual-review/evidence.ts'
import { expectedMigrationFingerprint, migrationSnapshot } from './drama-project-migration/evidence.ts'
import { capabilityOcrRecords, expectedCapabilityOcrHash } from './muse-video-novel-ocr-capability/evidence.ts'
import { assertAsyncChildOutcome, assertAsyncChildPreset, assertAsyncChildQuestion, assertAsyncChildWithoutMessageTool } from './subagent-child-question-rejection/assertions.ts'
import { assertAcpSubagentDiagnostics, assertProductSubagentDiagnostics } from './managed-subagent-assertions.ts'
import { assertProductionDelivery, normalizeProductionDeliveryPaths, prepareProductionDeliveryExpectedWorkspace } from './muse-production-delivery/assertions.ts'
import { assertVideoObservationReportArtifacts, normalizeVideoObservationReportHashes } from '../../packages/perception/tool-video-inspect/tests/snapshot-reports.ts'
import { prepareCharacterObservationWorkspace } from './muse-source-character-observation/assertions.ts'
import { chmod, cp, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, sep, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import { deriveEventMessage, foldSurface, SESSION_FORMAT_VERSION } from '@deepseek-ai/dsh-session'
import { releasedV0SessionFormatCodec } from '@deepseek-ai/dsh-session-format-v0-to-v1'
import type { SessionFormatEvent, SessionFormatMigrationContext } from '@deepseek-ai/dsh-session-format'
import type { PackageReport, ShotReport } from '../../packages/drama/tool-shot-script/src/types.ts'
import { assertWorkspaceOutsideTemp, outsideTempWorkspaceParent } from '../../scripts/snapshot-workspace-parent.ts'
import {
  assertPersistedSessionVersion,
  assertSessionFixtureVersion,
  captureExpectedWorkspaceSnapshot,
  captureWorkspaceSnapshot,
  fixtureContext,
  formatSystemPromptSnapshot,
  formatToolSchemasSnapshot,
  latestPersistedSessionPaths,
  materializeProfilePatch,
  normalizeSessionSnapshots,
  normalizedHeaders,
  normalizedSystemPrompts,
  normalizedToolSchemas,
  parseSnapshotManifest,
  parseSessionFixtureName,
  parseToolSchemasSnapshot,
  redactSessionSnapshotIds,
  refreshFixtureReplacements,
  REPLAY_CREDENTIAL_ENV,
  restorePinnedToolSchemas,
  scrubSessionSnapshot,
  scrubSystemPrompts,
  scrubToolSchemas,
  sessionFixtureName,
  systemPromptPrecedesRequests,
  sessionFixtureNames,
  sessionHeaderVersion,
  writerSnapshotName,
  snapshotSpillRoot,
  stabilizeFixtureMessageIds,
  stabilizeRefreshLog,
  tokenizeSessionFixtureCwd,
  writesCurrentSessionFixtures,
  type HarvestedLog,
  type NormalizeContext,
  type SnapshotManifest,
  type WorkspaceSnapshotEntry,
} from '@deepseek-ai/dsh-session-snapshot'
import { LOADER_SMOKE_TEST_TIMEOUT_MS, loaderSmokeProcessTimeout, resolveExampleMode, runLoaderSmoke } from '@deepseek-ai/dsh-loader-smoke'
import { resolvePwshPath } from '@deepseek-ai/dsh-pwsh-local'
import { parseSessionLog, prepareSessionSnapshotFixtureForComparison } from '@deepseek-ai/dsh-llm-replay'
import { renderSkillContent } from '@deepseek-ai/dsh-skill'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const snapshotsRoot = fileURLToPath(new URL('./', import.meta.url))
const dshBin = join(repoRoot, 'apps/cli/src/bin.ts')
const tsconfigPath = join(repoRoot, 'tsconfig.json')
// Legacy guide bodies belong to their recorded workspaces; current discovery uses product resources.
const museLegacySkills = join(snapshotsRoot, 'muse-video-screenplay-skills/legacy-skills')
const museEditingSkill = join(museLegacySkills, 'editing.skill.txt')
const museSharedSkills = [
  ['screenplay-project', join(museLegacySkills, 'screenplay-project.skill.txt')],
  ['tweet-drama-project-bible', join(repoRoot, 'packages/drama/skills/skills/tweet-drama-project-bible/SKILL.md')],
  ['tweet-drama-voice-continuity', join(repoRoot, 'packages/drama/skills/skills/tweet-drama-voice-continuity/SKILL.md')],
  ['muse-project-participation', join(museLegacySkills, 'muse-project-participation.skill.txt')],
  ['muse-llm-wiki', join(museLegacySkills, 'muse-llm-wiki.skill.txt')],
  ['douyin-download', join(museLegacySkills, 'douyin-download.skill.txt')],
  ['screenplay-format', join(repoRoot, 'apps/desktop-host/tests/fixtures/retired-writing-skills/screenplay-format/SKILL.md')],
  ['wechat-shortdrama-harvest', join(museLegacySkills, 'wechat-shortdrama-harvest.skill.txt')],
  ['audio-transcribe', join(repoRoot, 'apps/desktop-host/skills/audio-transcribe/SKILL.md')],
  ['transcript-to-novel', join(museLegacySkills, 'transcript-to-novel.skill.txt')],
  ['transcript-to-script', join(museLegacySkills, 'transcript-to-script.skill.txt')],
  ['novel-to-script', join(museLegacySkills, 'novel-to-script.skill.txt')],
  ['trope-adaptation', join(museLegacySkills, 'trope-adaptation.skill.txt')],
] as const

type SnapshotMode = 'replay' | 'record' | 'refresh'

function snapshotMode(value: string | undefined): SnapshotMode {
  switch (value) {
    case undefined:
    case '':
    case 'replay': return 'replay'
    case 'record': return 'record'
    case 'refresh': return 'refresh'
    default: throw new Error(`unknown DSH_SNAPSHOT mode: ${value}`)
  }
}

const mode = snapshotMode(process.env.DSH_SNAPSHOT)
const RUNTIME_WORKSPACE_ENTRIES = ['.agents', '.dsh', '.snapshot-patches'] as const

interface JsonObject {
  [key: string]: unknown
}

interface HeadlessScenario {
  readonly name: string
  readonly dir: string
  readonly manifest: SnapshotManifest & {
    composition: string
    recording: 'live' | 'authored'
    header: NonNullable<SnapshotManifest['header']>
  }
}

interface SessionLog {
  readonly content: string
  readonly header: JsonObject
}

const fixedBudgetWorkspaceScenarios = new Set([
  'compaction-recovery',
  'muse-skill-market-bounded-catalog-ptc',
  'muse-skill-market-creation-binding-ptc',
  'muse-video-screenplay-entry-creation',
  'prompt-usage-recovery',
  'prompt-usage-stop',
])

/** Keep recorded request budgets independent of the platform's temporary-root length. */
async function fixedBudgetWorkspaceOptions(): Promise<{ tempDirParent: string; tempDirPrefix: string }> {
  const tempDirParent = await realpath(tmpdir())
  const prefix = 'dsh-log-snap-'
  // mkdtemp appends six characters; JSON quoting is part of the runtime-context text.
  const unpaddedLength = JSON.stringify(join(tempDirParent, `${prefix}XXXXXX`)).length
  const paddingLength = 192 - unpaddedLength
  if (paddingLength < 0) throw new Error('snapshot temporary root exceeds its fixed cwd text length')
  return { tempDirParent, tempDirPrefix: prefix + '-'.repeat(paddingLength) }
}

function propertyName(node: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node) || ts.isNumericLiteral(node)) return node.text
  return undefined
}

function bindsOsAssignedPort(argument: ts.Expression | undefined): boolean {
  if (argument === undefined) return false
  if (ts.isNumericLiteral(argument)) return Number(argument.text) === 0
  if (!ts.isObjectLiteralExpression(argument)) return false
  if (argument.properties.some(property => !ts.isSpreadAssignment(property) && propertyName(property.name) === 'path')
    && argument.properties.every(property => !ts.isSpreadAssignment(property) && propertyName(property.name) !== 'port')) return true
  let portIsZero: boolean | undefined
  for (const property of argument.properties) {
    if (ts.isSpreadAssignment(property)) {
      portIsZero = undefined
      continue
    }
    if (propertyName(property.name) !== 'port') continue
    portIsZero = ts.isPropertyAssignment(property)
      && ts.isNumericLiteral(property.initializer)
      && Number(property.initializer.text) === 0
  }
  return portIsZero === true
}

function listenerPortViolations(path: string, sourceText: string): string[] {
  const source = ts.createSourceFile(path, sourceText, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS)
  const violations: string[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)
      && ts.isPropertyAccessExpression(node.expression)
      && node.expression.name.text === 'listen'
      && !bindsOsAssignedPort(node.arguments[0])) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
      const received = node.arguments[0]?.getText(source) ?? '<missing>'
      violations.push(
        `${path}:${line}: listener port ${received} must use listen(0, ...) or listen({ port: 0, ... })`,
      )
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return violations
}

function harvested(log: SessionLog): HarvestedLog {
  return {
    id: String(log.header.id),
    createdAt: Number(log.header.createdAt),
    ...(typeof log.header.parentSession === 'string' ? { parentSession: log.header.parentSession } : {}),
    content: log.content,
  }
}

function records(log: string): JsonObject[] {
  return log.split(/\r?\n/)
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line) as JsonObject)
}

/** Compare deterministic recorded tool output with raw writer fields; only message ids are volatile. */
function verifyToolResultWriterParity(fixture: string, actual: string): void {
  expect(sessionHeaderVersion(fixture, 'retained tool-result input')).toBe(3)
  expect(sessionHeaderVersion(actual, 'raw tool-result writer')).toBe(SESSION_FORMAT_VERSION)
  const withoutMessageId = (message: object): JsonObject => Object.fromEntries(
    Object.entries(message).filter(([key]) => key !== 'id'),
  )
  const expected = parseSessionLog(fixture).flatMap(event => event.type === 'tool/result'
    ? [withoutMessageId(event.data.message)] : [])
  const written = records(actual).flatMap(event => event.type === 'tool/result'
    ? [withoutMessageId((event.data as JsonObject).message as JsonObject)] : [])
  expect(expected.length, 'recorded stock tool results').toBeGreaterThan(0)
  expect(written, 'native tool-result messages match migration output').toEqual(expected)
}

function headerOf(log: string): JsonObject {
  return records(log)[0] ?? {}
}

function contextOf(logs: readonly string[]): NormalizeContext {
  const headers = logs.map(headerOf)
  const cwd = typeof headers[0]?.cwd === 'string' ? headers[0].cwd : '\0missing-cwd\0'
  return {
    sessionIds: headers.flatMap(header => typeof header.id === 'string' ? [header.id] : []),
    cwd,
    cwdAliases: [cwd.replaceAll('\\', '/'), JSON.stringify(cwd).slice(1, -1)],
  }
}

async function persistedSessions(cwd: string): Promise<SessionLog[]> {
  const root = join(cwd, '.dsh', 'sessions')
  const files = latestPersistedSessionPaths(await readdir(root, { recursive: true }))
  const logs = await Promise.all(files.map(async (file): Promise<SessionLog> => {
    const content = await readFile(join(root, file), 'utf8')
    expect(assertPersistedSessionVersion(basename(file), content), `${file}: current writer`).toBe(SESSION_FORMAT_VERSION)
    return { content, header: headerOf(content) }
  }))
  // Siblings bind to fixture roles by catalog publication order; concurrent
  // provider startup can publish an older Session after a newer one.
  const catalogOrders = new Map(logs.map(log => [log.header.id, new Map(
    records(log.content)
      .filter(event => event.type === 'subagent/catalog')
      .map((event, index) => [(event.data as JsonObject).childId, index]),
  )]))
  return logs.sort((left, right) => {
    const leftChild = typeof left.header.parentSession === 'string'
    const rightChild = typeof right.header.parentSession === 'string'
    if (leftChild !== rightChild) return leftChild ? 1 : -1
    if (left.header.parentSession === right.header.parentSession) {
      const catalogOrder = catalogOrders.get(left.header.parentSession)
      const childOrder = (catalogOrder?.get(left.header.id) ?? Infinity) - (catalogOrder?.get(right.header.id) ?? Infinity)
      if (childOrder) return childOrder
    }
    return Number(left.header.createdAt) - Number(right.header.createdAt)
  })
}

async function fixtureSessions(scenario: HeadlessScenario, selectedFiles?: readonly string[]): Promise<string[]> {
  const files = selectedFiles ?? sessionFixtureNames(await readdir(scenario.dir))
  return Promise.all(files.map(async (file) => {
    const content = await readFile(join(scenario.dir, file), 'utf8')
    assertSessionFixtureVersion(file, content)
    return content
  }))
}

/** Check the default generations independently of any explicitly selected historical replay input. */
async function assertReplayInputsUnchanged(
  scenario: HeadlessScenario,
  canonicalBefore: readonly string[],
  retained?: { readonly file: string; readonly content: string },
): Promise<void> {
  expect(await fixtureSessions(scenario), 'historical replay input remains unchanged').toEqual(canonicalBefore)
  if (retained !== undefined) {
    expect(await readFile(join(scenario.dir, retained.file), 'utf8'), 'retained replay input bytes').toBe(retained.content)
  }
}

/** First live recordings use manifest input and the composition's model until a Session exists. */
function recordingFixtureNames(names: readonly string[], recordingMode: SnapshotMode): string[] {
  const hasFixtures = names.some(name => parseSessionFixtureName(name) !== undefined)
  return recordingMode === 'record' && !hasFixtures ? [] : sessionFixtureNames(names)
}

async function primaryFixtureFile(dir: string): Promise<string> {
  const [primary] = sessionFixtureNames(await readdir(dir))
  if (primary === undefined) throw new Error(`${dir}: missing parent Session fixture`)
  const content = await readFile(join(dir, primary), 'utf8')
  assertSessionFixtureVersion(primary, content)
  return primary
}

async function writeSessionFixtures(
  scenario: HeadlessScenario,
  actualLogs: readonly SessionLog[],
  existing: readonly string[],
  ctx: NormalizeContext,
  writeMode: SnapshotMode = mode,
): Promise<string[]> {
  const names = actualLogs.map((log, index) => scenario.manifest.sessionFormat === undefined && scenario.manifest.writerOutput !== true
    ? sessionFixtureName(index, sessionHeaderVersion(log.content, `harvested Session ${index}`))
    : writerSnapshotName(index))
  const prior = names.map((_, index) => existing[index] ?? '')
  const replacements = writeMode === 'refresh'
    ? refreshFixtureReplacements(actualLogs.map(harvested), prior)
    : []
  for (const replacement of [...replacements]) {
    if (replacement.from === ctx.cwd) replacements.push({ from: ctx.cwd.split(sep).join('/'), to: replacement.to })
  }
  // Strictly restore complete graphs before shared ids can be replaced by per-record stabilization.
  const prepared = actualLogs.map(log => prepareSessionSnapshotFixtureForComparison(log.content))
  const identified = redactSessionSnapshotIds(prepared)
  const fresh = identified.map((content, index) => {
    const stable = tokenizeRefreshedFixtureCwd(writeMode === 'refresh'
      ? stabilizeRefreshLog(content, prior[index] as string, replacements, ctx)
      : content, ctx.cwd)
    return scrubSessionSnapshot(prepareSessionSnapshotFixtureForComparison(stable))
  })
  const redacted = redactSessionSnapshotIds(stabilizeFixtureMessageIds(fresh, prior))
  const output = videoObservationOwners.has(scenario.name) ? normalizeVideoObservationReportHashes(redacted)
    : scenario.name === 'muse-video-novel-ocr-capability'
      ? redacted.map(log => capabilityOcrRecords(log, '0'.repeat(64), false).map(row => JSON.stringify(row)).join('\n') + '\n')
      : scenario.name === 'drama-project-migration' ? redacted.map(log => migrationSnapshot(log))
      : redacted
  await Promise.all(output.map((content, index) => writeFile(join(scenario.dir, names[index] as string), content)))
  return output
}

/** Refresh can retain a tokenized header while a new tool result contains the run's real cwd. */
function tokenizeRefreshedFixtureCwd(log: string, cwd: string): string {
  const lines = log.split('\n')
  const header = JSON.parse(lines[0] as string) as JsonObject
  if (header.cwd === '{{cwd}}') lines[0] = JSON.stringify({ ...header, cwd })
  if (!insidePrimaryCwd(header.cwd, cwd)) return tokenizeSessionFixtureCwd(lines.join('\n'))
  // Replay normalizes child roles against the primary cwd, so a child in a subdirectory keeps its suffix.
  return tokenizeSessionFixtureCwd([JSON.stringify({ cwd }), ...lines].join('\n')).split('\n').slice(1).join('\n')
}

/** Whether a role's retained or raw header cwd is a strict subdirectory of the primary cwd. */
function insidePrimaryCwd(value: unknown, cwd: string): boolean {
  if (typeof value !== 'string') return false
  if (/^\{\{cwd\}\}[\\/]/u.test(value)) return true
  const path = relative(cwd, value)
  return path !== '' && path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}

/**
 * Write prompt and tool-schema sidecars independently of Session-generation retention.
 * @param scenario - scenario and sidecar ownership metadata.
 * @param actualLogs - current run's primary-first Session logs.
 * @param ctx - volatile run values used by header normalization.
 */
async function writeHeaderSidecars(
  scenario: HeadlessScenario,
  actualLogs: readonly SessionLog[],
  ctx: NormalizeContext,
): Promise<void> {
  if (scenario.manifest.header.pin === true
    || [...headerPins.values()].some(pin => pin.manifest.header.systemPromptSource === scenario.name
      || pin.manifest.header.toolSchemasSource === scenario.name)) {
    const primary = actualLogs[0]
    if (primary === undefined) throw new Error(`${scenario.name}: write-back has no primary session`)
    const prompts = normalizedSystemPrompts(primary.content, ctx)
    const schemas = normalizedToolSchemas(primary.content, ctx)
    const promptOwner = scenario.manifest.header.systemPromptSource ?? scenario.name
    const schemaOwner = scenario.manifest.header.toolSchemasSource ?? scenario.name
    if (promptOwner === scenario.name) {
      await writeFile(
        join(scenario.dir, 'system-prompt.expected.md'),
        formatSystemPromptSnapshot(prompts[0] as string, prompts.slice(1)),
      )
    }
    if (schemaOwner === scenario.name) {
      await writeFile(
        join(scenario.dir, 'tool-schemas.expected.json'),
        formatToolSchemasSnapshot(schemas[0] as unknown[], schemas.slice(1)),
      )
    }
  }
  for (const index of scenario.manifest.header.childSystemPrompts ?? []) {
    const child = actualLogs[index]
    if (child === undefined) throw new Error(`${scenario.name}: write-back has no child ${index} prompt`)
    const prompts = normalizedSystemPrompts(child.content, ctx)
    await writeFile(
      join(scenario.dir, `system-prompt.${index}.expected.md`),
      formatSystemPromptSnapshot(prompts[0] as string, prompts.slice(1)),
    )
  }
  for (const index of scenario.manifest.header.childToolSchemas ?? []) {
    const child = actualLogs[index]
    if (child === undefined) throw new Error(`${scenario.name}: write-back has no child ${index} schemas`)
    const schemas = normalizedToolSchemas(child.content, ctx)
    await writeFile(
      join(scenario.dir, `tool-schemas.${index}.expected.json`),
      formatToolSchemasSnapshot(schemas[0] as unknown[], schemas.slice(1)),
    )
  }
}

function taskFromSession(log: string): string | undefined {
  const text = (value: unknown): string | undefined => {
    if (value === null || typeof value !== 'object') return undefined
    const message = value as JsonObject
    const source = message.source as JsonObject | undefined
    if (source?.kind !== 'user' || !Array.isArray(message.content)) return undefined
    const blocks = message.content as JsonObject[]
    return blocks.length === 1 && blocks[0]?.type === 'text' && typeof blocks[0].text === 'string'
      ? blocks[0].text
      : undefined
  }
  // Inbox text retains canonical mentions that pre-step renders as readable labels.
  for (const record of records(log)) {
    if (record.type !== 'agent/inbox/spliced') continue
    const data = record.data as JsonObject | undefined
    if (!Array.isArray(data?.inserted)) continue
    for (const message of data.inserted) {
      const task = text(message)
      if (task !== undefined) return task
    }
  }
  for (const record of records(log)) {
    if (record.type !== 'user/message') continue
    const task = text(record.data)
    if (task !== undefined) return task
  }
  return undefined
}

function finalTextFromSession(log: string): string {
  const messages = records(log).flatMap((record) => {
    if (record.type !== 'assistant/message') return []
    const data = record.data as JsonObject | undefined
    const message = data?.message as JsonObject | undefined
    return message === undefined ? [] : [message]
  })
  const content = messages.at(-1)?.content
  if (!Array.isArray(content)) return ''
  return (content as JsonObject[])
    .flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
    .join('')
}

function turnReasonFromSession(log: string): JsonObject | undefined {
  const endings = records(log).flatMap((record) => {
    if (record.type !== 'turn/end') return []
    const data = record.data as JsonObject | undefined
    return data?.reason !== null && typeof data?.reason === 'object'
      ? [data.reason as JsonObject]
      : []
  })
  return endings.at(-1)
}

function stderrFromSession(log: string): string {
  let output = ''
  let started = false
  let open = false
  let endsWithNewline = true
  const appendReasoning = (text: string): void => {
    if (text === '') return
    if (!open) {
      output += 'dsh: reasoning:\n'
      open = true
    }
    output += text
    endsWithNewline = text.endsWith('\n')
  }
  const close = (): void => {
    if (!open) return
    if (!endsWithNewline) output += '\n'
    open = false
    endsWithNewline = true
  }
  const consume = (type: unknown, data: JsonObject | undefined): void => {
    if (type === 'reasoning-chunks') {
      if (!Array.isArray(data?.texts) || data.texts.some(text => typeof text !== 'string')) {
        throw new Error('headless snapshot reasoning chunks have invalid text')
      }
      for (const text of data.texts as string[]) appendReasoning(text)
      return
    }
    if (type === 'text-chunks' || type === 'tool-call-chunks') {
      close()
      return
    }
    if (type !== 'assistant/chunk' && type !== 'chunk') return
    const chunk = data?.chunk as JsonObject | undefined
    switch (chunk?.type) {
      case 'reasoning-delta':
        if (typeof chunk.text !== 'string') throw new Error('headless snapshot reasoning delta has invalid text')
        appendReasoning(chunk.text)
        break
      case 'block-start':
        if (chunk.blockType !== 'reasoning') close()
        break
      case 'block-end': {
        const block = chunk.block as JsonObject | undefined
        if (block?.type !== 'reasoning') close()
        break
      }
      case 'usage':
        break
      case 'text-delta':
      case 'tool-call-delta':
      case 'finish':
        close()
        break
    }
  }
  for (const record of records(log)) {
    if (record.type === 'turn/start') {
      close()
      started = true
      continue
    }
    if (!started) continue
    const data = record.data as JsonObject | undefined
    if ((record.type === 'assistant/message' || record.type === 'assistant/attempt')
      && Array.isArray(data?.stream)) {
      for (const entry of data.stream) {
        if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
          throw new Error('headless snapshot embedded stream has an invalid entry')
        }
        const streamRecord = entry as JsonObject
        consume(streamRecord.type, streamRecord)
      }
      close()
      continue
    }
    consume(record.type, data)
  }
  close()
  const reason = turnReasonFromSession(log)
  if (reason?.kind !== 'error') return output
  const error = reason.error as JsonObject | undefined
  if (typeof error?.code !== 'string' || typeof error.message !== 'string') {
    throw new Error('headless snapshot error reason has no code and message')
  }
  return `${output}dsh: ${error.code}: ${error.message}\n`
}

function modelFromSession(log: string): { provider: string; model: string } {
  for (const record of records(log)) {
    if (record.type !== 'request/header') continue
    const data = record.data as JsonObject | undefined
    const header = data?.header as JsonObject | undefined
    const config = header?.config as JsonObject | undefined
    if (typeof config?.provider === 'string' && typeof config.model === 'string') {
      return { provider: config.provider, model: config.model }
    }
  }
  throw new Error('headless snapshot session has no request model')
}

interface PreparedWorkspace {
  readonly expectedRoot?: string
}

function expandSubtitleOverlayExpectedReport(text: string, cwd: string): string {
  const report = JSON.parse(text) as JsonObject
  const expand = (value: unknown): string => {
    if (typeof value !== 'string' || !value.startsWith('{{cwd}}/')) {
      throw new Error('subtitle-overlay expected paths must start with {{cwd}}/')
    }
    return join(cwd, ...value.slice('{{cwd}}/'.length).split('/'))
  }
  for (const field of ['plan_path', 'original_srt', 'resolved_srt', 'decision_report']) {
    report[field] = expand(report[field])
  }
  if (!Array.isArray(report.sources)) throw new Error('subtitle-overlay expected sources must be an array')
  report.sources = report.sources.map((source: JsonObject) => ({ ...source, path: expand(source.path) }))
  return `${JSON.stringify(report, null, 2)}\n`
}

async function prepareSubtitleOverlayExpectedWorkspace(cwd: string, scenarioDir: string): Promise<string> {
  const expectedRoot = join(cwd, '.snapshot-patches', 'expected-workspace')
  await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true, verbatimSymlinks: true })
  const report = join(expectedRoot, 'editing', 'review-overlay.srt.decision-report.json')
  await writeFile(report, expandSubtitleOverlayExpectedReport(await readFile(report, 'utf8'), await realpath(cwd)))
  return expectedRoot
}

async function prepareHuanchangExpectedWorkspace(cwd: string, scenarioDir: string): Promise<string> {
  const expectedRoot = join(cwd, '.snapshot-patches', 'expected-huanchang-workspace')
  await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true })
  const file = join(expectedRoot, 'shot_reviews', '01', 'review.json')
  const report = JSON.parse(await readFile(file, 'utf8')) as JsonObject
  expect(report.script).toBe('{{cwd}}/shots.txt')
  expect(report.assets_manifest).toBe('{{cwd}}/assets_manifest.json')
  expect(report.written).toEqual(['{{cwd}}/shot_reviews/01/shot_script.txt', '{{cwd}}/shot_reviews/01/review.json'])
  report.script = join(cwd, 'shots.txt')
  report.assets_manifest = join(cwd, 'assets_manifest.json')
  report.written = [join(cwd, 'shot_reviews', '01', 'shot_script.txt'), join(cwd, 'shot_reviews', '01', 'review.json')]
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`)
  return expectedRoot
}

function expandManuscriptDeliveryLedger(text: string, cwd: string, parentSession: string, owner: 'native' | 'ptc' | 'no-receipt' = 'native'): string {
  const ledger = JSON.parse(text) as JsonObject
  if (!Array.isArray(ledger.baselines)) throw new Error('manuscript delivery oracle requires baselines')
  const files = new Set(owner === 'ptc' ? ['ptc-final.md'] : owner === 'no-receipt' ? ['final.md'] : ['final.md', 'partial.md', 'final.docx', 'unpresented.md'])
  ledger.baselines = ledger.baselines.map((baseline: JsonObject) => {
    if (typeof baseline.path !== 'string' || !baseline.path.startsWith('{{cwd}}/')) {
      throw new Error('manuscript delivery expected path must start with {{cwd}}/')
    }
    const filename = baseline.path.slice('{{cwd}}/'.length)
    if (!files.has(filename)) throw new Error('manuscript delivery expected filename is not owned')
    if (baseline.session !== '{{session:1}}') throw new Error('manuscript delivery expected owner must be {{session:1}}')
    return { ...baseline, path: join(cwd, filename), session: parentSession }
  })
  return `${JSON.stringify(ledger)}\n`
}

async function prepareManuscriptDeliveryExpectedWorkspace(cwd: string, scenarioDir: string, parentSession: string, owner: 'native' | 'ptc' | 'no-receipt'): Promise<string> {
  const expectedRoot = join(cwd, '.snapshot-patches', 'expected-manuscript-delivery')
  await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true, verbatimSymlinks: true })
  const file = join(expectedRoot, '.muse', 'manuscript-revisions', 'ledger.json')
  await writeFile(file, expandManuscriptDeliveryLedger(await readFile(file, 'utf8'), await realpath(cwd), parentSession, owner))
  return expectedRoot
}

async function prepareManuscriptVersionsExpectedWorkspace(cwd: string, scenarioDir: string, parentSession: string): Promise<string> {
  const expectedRoot = join(cwd, '.snapshot-patches', 'expected-manuscript-versions')
  await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true })
  const file = join(expectedRoot, '.muse', 'manuscript-revisions', 'versions', 'index.json')
  const index = JSON.parse(await readFile(file, 'utf8')) as JsonObject
  if (!Array.isArray(index.records)) throw Error('manuscript versions expected records are missing')
  index.records = index.records.map((record: JsonObject) => {
    if (record.source_path !== '{{cwd}}/current.md' || record.session_id !== '{{session:1}}') throw Error('manuscript versions expected owner or source is not declared')
    return { ...record, source_path: join(cwd, 'current.md'), session_id: parentSession }
  })
  await writeFile(file, JSON.stringify(index) + '\n')
  return expectedRoot
}

async function prepareManuscriptNotesExpectedWorkspace(cwd: string, scenarioDir: string, parentSession: string,
  humans: readonly { id: string; text: string }[]): Promise<string> {
  const expectedRoot = join(cwd, '.snapshot-patches', 'expected-manuscript-notes')
  await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true })
  for (const name of ['versions/index.json', 'notes.json']) {
    const file = join(expectedRoot, '.muse', 'manuscript-revisions', name)
    const index = JSON.parse(await readFile(file, 'utf8')) as JsonObject
    const field = name === 'notes.json' ? 'documents' : 'records'
    const records = index[field]
    if (!Array.isArray(records)) throw Error('manuscript notes expected records are missing')
    index[field] = records.map((record: JsonObject) => {
      if (record.source_path !== '{{cwd}}/current.docx' || record.session_id !== '{{session:1}}') throw Error('manuscript notes expected owner or source is undeclared')
      const result: JsonObject = { ...record, source_path: join(cwd, 'current.docx'), session_id: parentSession }
      if (name === 'notes.json') {
        if (!Array.isArray(result.user_requests)) throw Error('manuscript notes expected human requests are missing')
        result.user_requests = result.user_requests.map((request: JsonObject, position: number) => {
          const human = humans[position]
          if (human === undefined || request.message_id !== `{{human:${position + 1}}}` || request.text !== human.text) throw Error('manuscript notes expected human requirement does not match the actual input')
          return { ...request, message_id: human.id }
        })
      }
      return result
    })
    await writeFile(file, JSON.stringify(index) + '\n')
  }
  return expectedRoot
}

function expandDouyinExpectedReceipt(text: string, cwd: string): string {
  const receipt = JSON.parse(text) as JsonObject
  for (const field of ['path', 'receipt']) {
    const value = receipt[field]
    if (typeof value !== 'string' || !value.startsWith('{{cwd}}/source/media/douyin/')) {
      throw new Error('Douyin expected receipt paths must remain under {{cwd}}/source/media/douyin/')
    }
    const suffix = value.slice('{{cwd}}/'.length)
    if (!/^source\/media\/douyin\/\d{10,25}\.mp4(?:\.source\.json)?$/u.test(suffix)) throw new Error('Douyin expected receipt paths require a selected video filename')
    receipt[field] = join(cwd, ...suffix.split('/'))
  }
  return `${JSON.stringify(receipt, null, 2)}\n`
}

function expandCompanyMediaExpectedReceipt(text: string, cwd: string, selectedName?: 'video (1).mp4'): string {
  const receipt = JSON.parse(text) as JsonObject
  if (typeof receipt.path !== 'string'
    || (selectedName === undefined
      ? !/^\{\{cwd\}\}\/source\/media\/company\/[a-f0-9-]{36}-[A-Za-z0-9._ -]+$/u.test(receipt.path)
      : receipt.path !== `{{cwd}}/source/media/company/91000000-0000-4000-8000-000000000001-${selectedName}`)
    || receipt.path.includes('..')) throw new Error('Company media expected receipt requires a path under {{cwd}}/source/media/company/')
  receipt.path = join(cwd, ...receipt.path.slice('{{cwd}}/'.length).split('/'))
  return `${JSON.stringify(receipt)}\n`
}

async function prepareCompanyMediaExpectedWorkspace(
  cwd: string, scenarioDir: string, fileName: 'fixture.mp4' | 'video (1).mp4',
): Promise<string> {
  const expectedRoot = join(cwd, '.snapshot-patches', 'expected-company-media')
  await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true })
  const receiptPath = `source/media/company/91000000-0000-4000-8000-000000000001-${fileName}.source.json`
  const expected = join(expectedRoot, receiptPath)
  await writeFile(expected, expandCompanyMediaExpectedReceipt(
    await readFile(expected, 'utf8'), await realpath(cwd), fileName === 'fixture.mp4' ? undefined : fileName,
  ))
  return expectedRoot
}

function expandLvpaopaoExpectedMedia(text: string, cwd: string): string {
  const document = JSON.parse(text) as JsonObject
  const expand = (media: JsonObject): void => {
    for (const field of ['localPath', 'receiptPath']) {
      const value = media[field]
      if (typeof value !== 'string' || !/^\{\{cwd\}\}\/downloads\/lvpaopao\/lvpaopao-[a-f0-9]{24}\/episodes\/\d{4}\/episode-\d{4}\.mp4(?:\.receipt\.json)?$/u.test(value)) {
        throw new Error('Lvpaopao expected media paths require a saved series episode under {{cwd}}/downloads/lvpaopao/')
      }
      media[field] = join(cwd, ...value.slice('{{cwd}}/'.length).split('/'))
    }
  }
  if (Array.isArray(document.episodes)) {
    for (const episode of document.episodes as JsonObject[]) {
      if (episode.media !== undefined) expand(episode.media as JsonObject)
    }
  } else if (document.kind === 'verified-episode-copy' && document.media !== undefined) expand(document.media as JsonObject)
  else throw new Error('Lvpaopao expected JSON must be a series manifest or verified episode receipt')
  return `${JSON.stringify(document, null, 2)}\n`
}

async function seedWorkspace(scenario: HeadlessScenario, cwd: string): Promise<PreparedWorkspace> {
  const source = join(scenario.dir, 'workspace')
  if (existsSync(source)) {
    for (const entry of await readdir(source)) {
      await cp(join(source, entry), join(cwd, entry), { recursive: true, verbatimSymlinks: true })
    }
  }
  const setup = scenario.manifest.workspace?.setup
  if (setup === undefined) return {}
  const prepare = workspaceSetups[setup]
  if (prepare === undefined) throw new Error(`${scenario.name}: unknown workspace setup ${setup}`)
  return await prepare(cwd, scenario.dir) ?? {}
}

const WORKTREE_CHECKOUT_FILTER = "printf 'FILTERED CHECKOUT CONTENT\\n'"
const WORKTREE_CHECKOUT_ATTRIBUTES = 'tracked.txt filter=dsh-snapshot-checkout\n'

const workspaceSetups: Record<string, (cwd: string, scenarioDir?: string) => Promise<PreparedWorkspace | void>> = {
  async 'muse-lvpaopao-series'(cwd, scenarioDir) {
    if (scenarioDir === undefined) throw new Error('Lvpaopao tasks require their complete expected workspace')
    const expectedRoot = join(cwd, '.snapshot-patches', 'expected-lvpaopao-tasks')
    await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true })
    const directory = join(expectedRoot, 'downloads/lvpaopao')
    for (const relative of await readdir(directory, { recursive: true })) {
      if (relative.endsWith('manifest.json') || relative.endsWith('.receipt.json')) {
        const path = join(directory, relative)
        await writeFile(path, expandLvpaopaoExpectedMedia(await readFile(path, 'utf8'), await realpath(cwd)))
      }
    }
    return { expectedRoot }
  },
  async 'muse-douyin-media'(cwd, scenarioDir) {
    if (scenarioDir === undefined) throw new Error('Douyin tasks require their complete expected workspace')
    const expectedRoot = join(cwd, '.snapshot-patches', 'expected-douyin-tasks')
    await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true })
    const directory = join(expectedRoot, 'source/media/douyin')
    for (const file of await readdir(directory)) if (file.endsWith('.source.json')) {
      const path = join(directory, file)
      await writeFile(path, expandDouyinExpectedReceipt(await readFile(path, 'utf8'), await realpath(cwd)))
    }
    return { expectedRoot }
  },
  async 'drama-subtitle-visual-review'(cwd, scenarioDir) {
    if (scenarioDir === undefined) throw new Error('visual review requires its complete expected workspace')
    const expectedRoot = join(cwd, '.snapshot-patches', 'expected-subtitle-visual')
    await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true })
    const path = join(expectedRoot, 'editing/01-sources.json')
    const document = JSON.parse(await readFile(path, 'utf8')) as { shots: { video: string; audio: string }[] }
    const actualCwd = await realpath(cwd)
    for (const shot of document.shots) {
      shot.video = join(actualCwd, 'source.mp4')
      shot.audio = join(actualCwd, 'source.mp4')
    }
    await writeFile(path, `${JSON.stringify(document, null, 2)}\n`)
    return { expectedRoot }
  },
  async 'drama-subtitle-overlay'(cwd, scenarioDir) {
    if (scenarioDir === undefined) throw new Error('subtitle-overlay expected workspace requires its owner directory')
    const skillRoot = join(cwd, '.dsh', 'skills', 'tweet-drama-draft-build')
    const sourceRoot = join(repoRoot, 'packages/drama/skills/skills/tweet-drama-draft-build')
    await mkdir(skillRoot, { recursive: true })
    await copyFile(join(sourceRoot, 'SKILL.md'), join(skillRoot, 'SKILL.md'))
    await cp(join(sourceRoot, 'references'), join(skillRoot, 'references'), { recursive: true })
    return { expectedRoot: await prepareSubtitleOverlayExpectedWorkspace(cwd, scenarioDir) }
  },
  async 'muse-video-observation'(cwd, scenarioDir) {
    if (scenarioDir === undefined) throw new Error('video observation requires its owner directory')
    await writeFile(join(cwd, 'fixture.mp4'), 'Deterministic media source for the external-process fixture.\n')
    await writeFile(join(cwd, 'episode.md'), '# 第1集\n▲合成画面从黑色切换为白色。\n')
    await writeFile(join(cwd, 'transcript.json'), JSON.stringify([
      { start: 0, end: 1, text: '合成画面', speaker_id: 1 },
      { start: 1, end: 3, text: '从黑色切换为白色。', speaker_id: 1 },
    ]) + '\n')
    const expectedRoot = join(cwd, '.snapshot-patches', 'expected-video-observation')
    await cp(join(scenarioDir, 'workspace.expected'), expectedRoot, { recursive: true })
    return { expectedRoot }
  },
  async 'muse-video-inspect'(cwd) {
    await writeFile(join(cwd, 'fixture.mp4'), 'Deterministic media source for the external-process fixture.\n')
  },
  async 'muse-video-review-lifecycle'(cwd) {
    await writeFile(join(cwd, 'fixture.mp4'), 'Deterministic media source for the external-process fixture.\n')
    await writeFile(join(cwd, 'unrelated.md'), 'A separate document whose delivery does not complete video observations.\n')
  },
  async 'readonly-patch-directory'(cwd) {
    const directory = join(cwd, 'locked')
    await mkdir(directory)
    await chmod(directory, 0o555)
  },
  async 'cua-script-guidance'(cwd) {
    // Keep the real prompt's bridge URL under the fixture workspace on every host.
    const source = join(repoRoot, 'packages/experimental/cua')
    const target = join(cwd, 'cua-runtime')
    const face = resolveExampleMode() === 'lib' ? 'lib' : 'src'
    const extension = face === 'lib' ? 'js' : 'ts'
    const guidanceDirectory = face === 'lib' ? 'lib/types' : 'src'
    await cp(join(source, face), join(target, face), { recursive: true })
    await copyFile(join(source, 'package.json'), join(target, 'package.json'))
    await symlink(join(source, 'node_modules'), join(target, 'node_modules'), 'dir')
    await copyFile(join(repoRoot, `packages/experimental/cua-macos/${guidanceDirectory}/guidance.${extension}`), join(target, `guidance.${extension}`))
  },
  async 'dsh-doc-resources'(cwd) {
    await cp(join(repoRoot, 'packages/preset/agent-preset/skills/dsh-doc'), join(cwd, '.dsh/skills/dsh-doc'), { recursive: true })
  },
  async 'windows-acl-skill'(cwd) {
    const target = join(cwd, '.dsh', 'skills', 'diagnose-windows-sandbox-acl', 'SKILL.md')
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(repoRoot, 'packages/sandbox/sandbox-windows-acl/assets/diagnose-windows-sandbox-acl/SKILL.md'), target)
  },
  async 'office-skills'(cwd) {
    await cp(join(repoRoot, 'packages/skill/skill-office/assets'), join(cwd, 'office-skills'), { recursive: true })
  },
  async 'office-retired-ptc'(cwd) {
    await workspaceSetups['office-skills']!(cwd)
    // A copied macOS Node binary cannot find its adjacent libnode.dylib.
    const nodePath = process.execPath.replaceAll("'", "'\\''")
    await writeFile(join(cwd, 'office-node'), `#!/bin/sh\nexec '${nodePath}' "$@"\n`, { mode: 0o755 })
    // Keep the removed-tool error without process-specific stack locations.
    await writeFile(join(cwd, 'office-ptc-node'), '#!/bin/sh\nexec "$(dirname "$0")/office-node" --stack-trace-limit=0 "$@"\n', { mode: 0o755 })
  },
  async 'git-worktree'(cwd) {
    snapshotGit(cwd, ['init', '--initial-branch=main', '--object-format=sha1'])
    snapshotGit(cwd, ['config', 'core.autocrlf', 'false'])
    snapshotGit(cwd, ['add', 'tracked.txt'])
    snapshotGit(cwd, ['commit', '-m', 'Snapshot seed'])
    await writeFile(join(cwd, '.git', 'info', 'attributes'), WORKTREE_CHECKOUT_ATTRIBUTES)
    snapshotGit(cwd, ['config', 'filter.dsh-snapshot-checkout.smudge', WORKTREE_CHECKOUT_FILTER])
    await copyFile(join(cwd, '.git', 'config'), join(cwd, '.git', 'config.before-worktree'))
    await writeFile(join(cwd, '.git', 'info', 'exclude'), '/.dsh/\n/.snapshot-patches/\n')
    await writeFile(join(cwd, 'tracked.txt'), 'DIRTY SOURCE\n')
    await writeFile(join(cwd, 'local.txt'), 'UNTRACKED SOURCE\n')
  },
  async 'editing-cordis-skill'(cwd) {
    const target = join(cwd, '.dsh', 'skills', 'editing-cordis-compositions', 'SKILL.md')
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(snapshotsRoot, 'skill-load/workspace/.dsh/skills/editing-cordis-compositions/SKILL.md'), target)
  },
  async 'skill-root-isolation'(cwd) {
    await workspaceSetups['editing-cordis-skill']!(cwd)
    // The fixture injects the failing root only after the first complete skill catalog.
  },
  async 'muse-minimal-writing'(cwd) {
    await cp(join(repoRoot, 'apps/desktop-host/skills'), join(cwd, '.dsh/skills'), { recursive: true })
    await cp(join(repoRoot, 'packages/drama/skills/skills'), join(cwd, '.dsh/skills'), { recursive: true })
  },
  async 'muse-editing-skill'(cwd) {
    for (const [name, source] of [['muse-script-editing', museEditingSkill], ...museSharedSkills]) {
      const target = join(cwd, '.dsh', 'skills', name, 'SKILL.md')
      await mkdir(dirname(target), { recursive: true })
      await copyFile(source, target)
    }
    const episodeGuide = join(cwd, '.dsh/skills/trope-adaptation/references/episode-design.md')
    await mkdir(dirname(episodeGuide), { recursive: true })
    await copyFile(join(repoRoot, 'apps/desktop-host/tests/fixtures/retired-writing-skills/trope-adaptation/references/episode-design.md'), episodeGuide)
    for (const name of ['screenplay-format', 'screenplay-project']) {
      await cp(join(repoRoot, 'apps/desktop-host/tests/fixtures/retired-writing-skills', name, 'references'),
        join(cwd, '.dsh/skills', name, 'references'), { recursive: true })
    }
    await cp(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-project-bible/references'),
      join(cwd, '.dsh/skills/tweet-drama-project-bible/references'), { recursive: true })
  },
  async 'muse-character-reference-skill'(cwd) {
    await workspaceSetups['muse-editing-skill']!(cwd)
    const target = join(cwd, '.dsh/skills/character-reference-library')
    await mkdir(target, { recursive: true })
    await copyFile(join(repoRoot, 'packages/drama/skills/skills/character-reference-library/SKILL.md'),
      join(target, 'SKILL.md'))
  },
  async 'muse-script-safety-skill'(cwd) {
    await cp(join(repoRoot, 'apps/desktop-host/tests/fixtures/retired-writing-skills/reviewing-micro-drama-scripts'),
      join(cwd, '.dsh/skills/reviewing-micro-drama-scripts'), { recursive: true })
  },
  async 'muse-editing-trial-skills'(cwd) {
    await workspaceSetups['muse-editing-skill']!(cwd)
    for (const name of ['muse-episode-design', 'muse-script-doctor', 'muse-dialogue-polish']) {
      await cp(join(repoRoot, 'apps/desktop-host/tests/fixtures/retired-writing-skills', name), join(cwd, '.dsh', 'skills', name), { recursive: true })
      if (name !== 'muse-script-doctor') {
        await copyFile(join(museLegacySkills, `${name}.skill.txt`), join(cwd, '.dsh', 'skills', name, 'SKILL.md'))
      }
    }
  },
  async 'muse-time-context'(cwd) {
    await workspaceSetups['muse-editing-trial-skills']!(cwd)
    await workspaceSetups['windows-acl-skill']!(cwd)
  },
  async 'muse-current-professional-skills'(cwd) {
    for (const name of ['muse-dialogue-polish', 'muse-episode-design', 'muse-script-doctor', 'novel-to-script', 'screenplay-format']) {
      await cp(join(repoRoot, 'apps/desktop-host/skills', name), join(cwd, '.dsh', 'skills', name), { recursive: true })
    }
  },
  async 'muse-creation-skills'(cwd) {
    await workspaceSetups['muse-editing-trial-skills']!(cwd)
    await cp(join(repoRoot, 'packages/drama/skills/skills'), join(cwd, '.dsh/skills'), { recursive: true })
    const productSkills = join(repoRoot, 'apps/desktop-host/skills')
    // Recovery recordings retain their seeded writing guides; current discovery has its own scenario.
    const legacyWritingSkills = ['muse-dialogue-polish', 'muse-episode-design', 'muse-script-doctor', 'novel-to-script', 'screenplay-format']
      .map(name => join(productSkills, name))
    await cp(productSkills, join(cwd, '.dsh/skills'), {
      recursive: true,
      filter: source => !legacyWritingSkills.includes(source),
    })
    await copyFile(join(museLegacySkills, 'video-review.skill.txt'), join(cwd, '.dsh/skills/video-review/SKILL.md'))
  },
  async 'muse-current-delivery-review'(cwd) {
    await workspaceSetups['muse-creation-skills']!(cwd)
    await copyFile(join(repoRoot, 'apps/desktop-host/skills/video-review/SKILL.md'),
      join(cwd, '.dsh/skills/video-review/SKILL.md'))
  },
  async 'muse-audio-transcribe-skill-legacy'(cwd) {
    await workspaceSetups['muse-editing-skill']!(cwd)
    await copyFile(join(repoRoot, 'snapshots/session/muse-audio-transcribe-skill/audio-transcribe.skill.txt'), join(cwd, '.dsh/skills/audio-transcribe/SKILL.md'))
  },
  async 'muse-transcript-to-script-skill-legacy'(cwd) {
    await workspaceSetups['muse-editing-skill']!(cwd)
    await copyFile(join(repoRoot, 'snapshots/session/muse-transcript-to-script-skill/transcript-to-script.skill.txt'), join(cwd, '.dsh/skills/transcript-to-script/SKILL.md'))
  },
  async 'muse-asr-purpose'(cwd) {
    const workspace = await realpath(cwd)
    await workspaceSetups['muse-editing-skill']!(cwd)
    await mkdir(join(cwd, 'source'), { recursive: true })
    await mkdir(join(cwd, 'transcript/jobs'), { recursive: true })
    const id = '71000000-0000-4000-8000-000000000001'
    await writeFile(join(cwd, 'source/fixture.mp4'), 'The source of an already submitted screenplay transcription.\n')
    await writeFile(join(cwd, 'transcript/jobs/fixture-v1.json'), JSON.stringify({
      id, source: join(workspace, 'source/fixture.mp4'), accountUsername: 'fixture', stem: 'fixture', version: 1,
      language: 'zh', purpose: 'screenplay', sha256: 'a'.repeat(64), mp3: join(workspace, `transcript/jobs/.${id}.wav`), status: 'processing',
    }) + '\n')
  },
  async 'muse-asr-recovery-guard'(cwd) {
    const workspace = await realpath(cwd)
    await workspaceSetups['muse-editing-skill']!(cwd)
    await mkdir(join(cwd, 'transcript/jobs'), { recursive: true })
    for (const [index, stem] of ['flash', 'standard'].entries()) {
      const id = `71000000-0000-4000-8000-00000000000${index + 1}`
      const flash = stem === 'flash'
      await writeFile(join(cwd, `transcript/jobs/${stem}-v1.json`), JSON.stringify({
        id, source: join(workspace, `source/${stem}.mp4`), accountUsername: 'fixture', stem, version: 1,
        language: 'zh', purpose: 'screenplay', sha256: 'a'.repeat(64), mp3: join(workspace, `transcript/jobs/.${id}.wav`),
        status: flash ? 'uncertain' : 'failed', service_version: flash ? 'flash' : 'standard-v2', error_code: flash ? 'provider_unavailable' : 'provider_rejected',
        provider_diagnostic: flash ? { reason: 'timeout', operation: 'flash' }
          : { reason: 'response', operation: 'query', http_status: 200, provider_code: '45000006' },
        recovery: { capability: flash ? 'no_query' : 'none', next_action: 'inspect_receipt', automatic_resubmit: false },
      }, null, 2) + '\n')
    }
  },
  async 'muse-bgm-project-feedback'(cwd) {
    for (const name of ['tweet-drama-project-bible', 'tweet-drama-background-render']) {
      const source = join(repoRoot, 'packages/drama/skills/skills', name)
      const target = join(cwd, '.dsh/skills', name)
      await mkdir(target, { recursive: true })
      await copyFile(join(source, 'SKILL.md'), join(target, 'SKILL.md'))
      if (existsSync(join(source, 'references'))) await cp(join(source, 'references'), join(target, 'references'), { recursive: true })
    }
  },
  async 'muse-drama-pipeline-skill'(cwd) {
    const renderTarget = join(cwd, '.dsh/skills/tweet-drama-background-render/SKILL.md')
    await mkdir(dirname(renderTarget), { recursive: true })
    await copyFile(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-background-render/SKILL.md'), renderTarget)
  },
  async 'muse-jianying-project-style-skill'(cwd) {
    await cp(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-draft-build'),
      join(cwd, '.dsh/skills/tweet-drama-draft-build'), { recursive: true })
  },
  async 'muse-prop-action-fit-skill'(cwd) {
    for (const name of ['tweet-drama-core', 'tweet-drama-shot-asset-match', 'tweet-drama-asset-vision-check']) {
      const target = join(cwd, '.dsh/skills', name, 'SKILL.md')
      await mkdir(dirname(target), { recursive: true })
      await copyFile(join(repoRoot, 'packages/drama/skills/skills', name, 'SKILL.md'), target)
    }
  },
  async 'muse-project-evidence-inspection'(cwd) {
    const target = join(cwd, '.dsh/skills/tweet-drama-project-inspect/SKILL.md')
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-project-inspect/SKILL.md'), target)
  },
  async 'muse-drama-explicit-work-scope'(cwd) {
    await cp(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-core'),
      join(cwd, '.dsh/skills/tweet-drama-core'), { recursive: true })
  },
  async 'muse-core-display-source-lines'(cwd) {
    await workspaceSetups['muse-drama-explicit-work-scope']!(cwd)
  },
  async 'muse-shot-director-format'(cwd) {
    // The recorded resource belongs to the retired compiler, not the installed skill catalogue.
    const resource = await readFile(join(repoRoot, 'packages/drama/tool-shot-script/tests/director-format.fixture.txt'), 'utf8')
    const resourcePath = join(cwd, '.dsh/skills/tweet-drama-early-shot-script/references/director-format.md')
    await mkdir(dirname(resourcePath), { recursive: true })
    await writeFile(resourcePath, resource)
    const examples = [...resource.matchAll(/```(?:json|text)\n([\s\S]*?)\n```/g)].map(match => match[1]!)
    const [assets, script] = examples
    if (assets === undefined || script === undefined) throw new Error('Missing packaged compiler examples')
    await writeFile(join(cwd, 'assets_manifest.json'), assets)
    await writeFile(join(cwd, 'shot-script.txt'), script)
  },
  async 'muse-shot-material-identities'(cwd) {
    const target = join(cwd, '.dsh', 'skills', 'tweet-drama-shot-asset-match', 'SKILL.md')
    await mkdir(dirname(target), { recursive: true })
    await copyFile(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-shot-asset-match/SKILL.md'), target)
  },
  async 'muse-shot-scene-context'(cwd) {
    await mkdir(join(cwd, 'episodes'), { recursive: true })
  },
  async 'muse-entity-match-preview'(cwd) {
    for (const name of ['tweet-drama-shot-asset-match', 'tweet-drama-voice-continuity']) {
      const target = join(cwd, '.dsh', 'skills', name, 'SKILL.md')
      await mkdir(dirname(target), { recursive: true })
      await copyFile(join(repoRoot, 'packages/drama/skills/skills', name, 'SKILL.md'), target)
    }
  },
  async 'muse-entity-reuse-preview'(cwd) {
    await workspaceSetups['muse-entity-match-preview']!(cwd)
  },
  async 'muse-entity-existing-binding'(cwd) {
    await workspaceSetups['muse-entity-match-preview']!(cwd)
  },
  async 'muse-audio-skills'(cwd) {
    for (const name of ['tweet-drama-voice-continuity', 'tweet-drama-project-bible']) {
      const target = join(cwd, '.dsh', 'skills', name, 'SKILL.md')
      await mkdir(dirname(target), { recursive: true })
      await copyFile(join(repoRoot, 'packages/drama/skills/skills', name, 'SKILL.md'), target)
    }
    await cp(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-project-bible/references'),
      join(cwd, '.dsh/skills/tweet-drama-project-bible/references'), { recursive: true })
  },
  async 'delimiter-path'(cwd) {
    const dir = join(cwd, 'scope</system-reminder>')
    await mkdir(dir, { recursive: true })
    await Promise.all([
      writeFile(join(dir, 'AGENTS.md'), 'Delimiter path snapshot instruction.\n'),
      writeFile(join(dir, 'task.txt'), 'delimiter path snapshot task\n'),
    ])
  },
  async 'fixed-search-mtimes'(cwd) {
    const tree = join(cwd, 'tree')
    const files = [
      join('archive', 'a.ts'),
      join('archive', 'b.ts'),
      join('archive', 'c.ts'),
      join('docs', 'guide.md'),
      join('src', 'index.ts'),
      join('test', 'spec.ts'),
      'top.txt',
      'notes.md',
    ]
    for (const [index, relative] of files.entries()) {
      const target = join(tree, relative)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, 'fixture\n')
      const mtime = new Date(2000, 0, 1, 0, 0, 0, index + 1)
      await utimes(target, mtime, mtime)
    }
  },
}

async function collectScenarios(): Promise<HeadlessScenario[]> {
  const scenarios: HeadlessScenario[] = []
  for (const entry of await readdir(snapshotsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const dir = join(snapshotsRoot, entry.name)
    const manifestPath = join(dir, 'snapshot.yml')
    if (!existsSync(manifestPath)) continue
    const manifest = parseSnapshotManifest(await readFile(manifestPath, 'utf8'), manifestPath)
    if (manifest.profile !== 'headless' || manifest.composition === undefined) continue
    if (manifest.recording === undefined || manifest.header === undefined) {
      throw new Error(`${entry.name}: a headless corpus manifest needs recording and header metadata`)
    }
    scenarios.push({
      name: entry.name,
      dir,
      manifest: { ...manifest, composition: manifest.composition, recording: manifest.recording, header: manifest.header },
    })
  }
  return scenarios.sort((left, right) => left.name.localeCompare(right.name))
}

const scenarios = await collectScenarios()
const hasPwsh = spawnSync(
  resolvePwshPath(),
  ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', '$true'],
  { encoding: 'utf8' },
).status === 0
const scenarioByName = new Map(scenarios.map(scenario => [scenario.name, scenario]))
const compositionOwners = new Map<string, HeadlessScenario>()
const headerPins = new Map<string, HeadlessScenario>()
for (const scenario of scenarios) {
  const { composition, header } = scenario.manifest
  if (existsSync(join(scenario.dir, 'cordis.yml'))) {
    if (compositionOwners.has(composition)) throw new Error(`headless composition ${composition} has multiple patch owners`)
    compositionOwners.set(composition, scenario)
  }
  if (header.pin === true) {
    const key = `${composition}/${header.class}`
    if (headerPins.has(key)) throw new Error(`headless header class ${key} has multiple pins`)
    headerPins.set(key, scenario)
  }
}

function ownerOf(scenario: HeadlessScenario): HeadlessScenario {
  const owner = compositionOwners.get(scenario.manifest.composition)
  if (owner === undefined) throw new Error(`${scenario.name}: composition has no cordis.yml owner`)
  return owner
}

function pinOf(scenario: HeadlessScenario): HeadlessScenario {
  const { composition, header } = scenario.manifest
  const pin = headerPins.get(`${composition}/${header.class}`)
  if (pin === undefined) throw new Error(`${scenario.name}: composition/header class has no pin`)
  return pin
}

function supportedHeaderPinFormat(retained: SnapshotManifest['sessionFormat']): boolean {
  return retained === undefined || (retained.coverage.length === 1 && retained.coverage[0] === 'retired-tools'
    && Number.isSafeInteger(retained.version) && retained.version >= 0 && retained.version <= SESSION_FORMAT_VERSION)
}

function spillReferenceSource(events: readonly JsonObject[], label: string): JsonObject {
  const messages = events.filter((event) => {
    const source = (event.data as JsonObject | undefined)?.source as JsonObject | undefined
    return event.type === 'user/message' && source?.kind === 'session-reference'
  })
  expect(messages, `${label}: reference message count`).toHaveLength(1)
  const source = (messages[0]!.data as JsonObject).source as JsonObject
  expect(source).toMatchObject({ kind: 'session-reference', form: 'recall', version: 1 })
  const references = source.references as JsonObject[]
  expect(references, `${label}: referenced Session count`).toHaveLength(1)
  expect(references[0]?.sessionId, `${label}: referenced Session id`).toBe('reference-source')
  return references[0]!
}

function sessionReferenceSpillExpected(actual: readonly JsonObject[], expectedLog: string, recordedVersion: number): JsonObject[] {
  const expected = records(expectedLog)
  const actualReference = spillReferenceSource(actual, 'actual session-reference-spill')
  const expectedReference = spillReferenceSource(expected, 'expected session-reference-spill')
  // source-session.ts creates reference-source anew with Session.create() for each run.
  expect(actualReference.capturedFormatVersion, 'fresh reference-source generation').toBe(SESSION_FORMAT_VERSION)
  expect(expectedReference.capturedFormatVersion, 'recorded reference-source generation').toBe(recordedVersion)
  expectedReference.capturedFormatVersion = SESSION_FORMAT_VERSION
  return expected
}

const videoObservationOwners = new Set(['muse-video-observation', 'muse-video-review-lifecycle', 'muse-source-character-observation'])

// These owners derive exact request and compaction-span prices from expected inputs at the replay cwd.
const workspaceSensitiveBudgetScenarios = new Set([
  'compaction-summary-failure-recovery',
  'muse-creation-parse-recovery',
  'muse-creation-ptc',
  'muse-creation-review-guidance',
  'muse-creation-source-id-recovery',
  'muse-creation-stage-diagnostics',
  'muse-creation-tool-argument-recovery',
  'muse-editing-tool-catalog',
  'muse-resident-view',
  'muse-script-refinement',
  'muse-session-product',
  'muse-short-drama-draft-ending',
  'muse-small-window-compaction',
  'muse-skill-market-bounded-catalog-ptc',
  'muse-skill-market-creation-binding-ptc',
  'muse-time-context',
  'muse-video-screenplay-entry-creation',
  'muse-visualize',
  'muse-working-budget-stop',
])

function assertSubtitleReviewSkill(log: string, source: string, baseDirectory: string): void {
  const events = parseSessionLog(log)
  const calls = events.flatMap(event => event.type === 'tool/call' && event.data.name === 'skill' ? [event.data] : [])
  expect(calls).toHaveLength(1)
  expect(JSON.parse(calls[0]!.arguments)).toEqual({ name: 'tweet-drama-draft-build' })
  const results = events.flatMap(event => event.type === 'tool/result'
    && event.data.message.toolCallId === calls[0]!.callId ? [event.data.message] : [])
  expect(results).toHaveLength(1)
  expect(results[0]!.isError).toBe(false)
  expect(results[0]!.content, 'current packaged draft skill body').toEqual([{ type: 'text', text: renderSkillContent({
    name: 'tweet-drama-draft-build', provider: 'filesystem', resourceBase: { kind: 'directory', path: baseDirectory },
    content: source.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim(),
  }) }])
}

function verifyResidentUiReplay(events: ReturnType<typeof parseSessionLog>, tool: 'ask_user' | 'show_view'): void {
  const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
  expect(calls, 'resident UI replay tool calls remain intact').toEqual([tool])
  const hostOnlyCatalog = events.some(event => event.type === 'user/message'
    && event.data.source.kind === 'skill-catalog'
    && event.data.source.entries.some(entry => entry.name === 'diagnose-windows-sandbox-acl'))
  expect(hostOnlyCatalog, 'resident UI replay keeps a platform-neutral skill catalog').toBe(false)
}

interface VisualizationBudgetPaths { readonly cwd: string; readonly sessionId: string }
interface VisualizationRuntimePaths extends VisualizationBudgetPaths { readonly assets: string }

function visualizationAssetDirectory(entry: string): string {
  return join(dirname(dirname(entry)), 'assets')
}

function visualizationReceiptOutside(receipt: string, cwd: string, paths = { relative, isAbsolute, sep }): boolean {
  const path = paths.relative(cwd, receipt)
  return paths.isAbsolute(receipt) && (paths.isAbsolute(path) || path === '..' || path.startsWith('..' + paths.sep))
}

/** Read the fixture's pre-mount selection, independently of Session events and measured budgets. */
async function readVisualizationAssets(receipt: string, cwd: string): Promise<string> {
  if (!visualizationReceiptOutside(receipt, cwd)) {
    throw new Error('Visualization layout receipt must stay outside the model workspace')
  }
  const value: unknown = JSON.parse(await readFile(receipt, 'utf8'))
  if (value === null || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'assets,entry'
    || !('entry' in value) || typeof value.entry !== 'string'
    || !('assets' in value) || typeof value.assets !== 'string') {
    throw new Error('Visualization layout receipt must contain only entry and assets paths')
  }
  const roots = [join(cwd, '.dsh', 'plugins', 'dsh-visualize'),
    join(cwd, '.dsh', 'profiles', 'headless', 'node_modules', '@nagi-ovo', 'dsh-visualize')]
  const entries = [join(roots[0]!, 'src', 'index.ts'), join(roots[0]!, 'lib', 'index.js'),
    join(roots[1]!, 'lib', 'index.js')]
  if (!entries.includes(value.entry) || value.assets !== visualizationAssetDirectory(value.entry)) {
    throw new Error('Visualization layout receipt does not identify a supported fixture entry and its assets')
  }
  if (await realpath(value.entry) !== value.entry || await realpath(value.assets) !== value.assets) {
    throw new Error('Visualization layout receipt paths must identify the selected physical files')
  }
  for (const path of [value.entry, join(value.assets, 'visualize-skill.md'), join(value.assets, 'styles', 'whale.md')]) {
    if ((await readFile(path)).length === 0) throw new Error('Visualization selected entry and assets must not be empty')
  }
  return value.assets
}

function normalizedVisualizationAssets(assets: string, cwd: string): string {
  const path = relative(cwd, assets)
  if (path === '' || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) {
    throw new Error('Visualization assets must belong to the fixture workspace')
  }
  return '{{cwd}}/' + path.split(sep).join('/')
}

function visualizationStyleDescription(description: string): string {
  return description
    .replaceAll('<DSH_HOME>/visualize/style.md', join('<DSH_HOME>', 'visualize', 'style.md'))
    .replaceAll('<workspace>/.dsh/visualize-style.md', join('<workspace>', '.dsh', 'visualize-style.md'))
}

function visualizationAssetDescription(description: string, assets: string, pathSeparator = sep): string {
  const prefix = '{{cwd}}/.dsh/plugins/dsh-visualize/assets/'
  const skill = `from ${prefix}visualize-skill.md`, relative = `(its relative paths resolve against ${prefix})`
  const style = `read it from ${prefix}styles/whale.md`
  if (description.split(prefix).length !== 4 || !description.includes(skill) || !description.includes(relative) || !description.includes(style)) {
    throw new Error('Visualization description must declare exactly its three expected asset references')
  }
  return visualizationStyleDescription(description)
    .replace(skill, `from ${assets}${pathSeparator}visualize-skill.md`)
    .replace(relative, `(its relative paths resolve against ${assets}${pathSeparator})`)
    .replace(style, `read it from ${assets}${pathSeparator}styles${pathSeparator}whale.md`)
}

function visualizationSkillLayout(log: string, assets: string, pathSeparator = sep): string {
  const prefix = '{{cwd}}/.dsh/plugins/dsh-visualize/assets/'
  const callId = 'call_visualize_skill', before = `Base directory for this skill: ${prefix}`
  let calls = 0, results = 0
  const lines = log.split('\n').map((line) => {
    if (line.trim() === '') return line
    const row = JSON.parse(line) as JsonObject, data = row.data as JsonObject | undefined
    if (row.type === 'tool/call' && data?.callId === callId) {
      if (data.name !== 'skill' || data.arguments !== '{"name":"visualize"}') throw new Error('Visualization asset path has another Skill call')
      calls++
    }
    if (row.type !== 'tool/result' || (data?.message as JsonObject | undefined)?.toolCallId !== callId) {
      if (line.includes(prefix)) throw new Error('Visualization asset path appeared outside its declared Skill result')
      return line
    }
    const message = data!.message as JsonObject, content = message.content
    if (message.isError !== false || !Array.isArray(content) || content.length !== 1) throw new Error('Visualization Skill result must be one successful text block')
    const block = content[0] as JsonObject
    if (block.type !== 'text' || typeof block.text !== 'string' || block.text.split(prefix).length !== 2
      || block.text.split('\n').filter(value => value === before).length !== 1) {
      throw new Error('Visualization Skill result must declare exactly its Base directory asset reference')
    }
    const original = JSON.stringify(block.text)
    if (line.split(original).length !== 2) throw new Error('Visualization Skill result text must have one canonical JSON spelling')
    results++
    return line.replace(original, JSON.stringify(block.text.replace(before, `Base directory for this skill: ${assets}${pathSeparator}`)))
  })
  if (calls !== 1 || results !== 1) throw new Error('Visualization asset layout requires its one declared Skill call and result')
  return lines.join('\n')
}

function transformVisualizationSchema(tool: unknown, rewrite: (description: string) => string): unknown {
  if (tool === null || typeof tool !== 'object' || Array.isArray(tool)) {
    throw new Error('Visualization tool schema must be a JSON object')
  }
  if (!('name' in tool) || tool.name !== 'visualize') return tool
  if (!('description' in tool) || typeof tool.description !== 'string') {
    throw new Error('Visualization tool description must be a string')
  }
  return { ...tool, description: rewrite(tool.description) }
}

/** Reverse only the owner-declared asset relocations, retaining the generated product text. */
function visualizationRefreshOutput(schemaText: string, log: string, assets: string): { schemas: string; writer: string } {
  const prefix = '{{cwd}}/.dsh/plugins/dsh-visualize/assets/'
  const schemas = parseToolSchemasSnapshot(schemaText)
  const rewrite = (tools: unknown[]) => tools.map(tool => transformVisualizationSchema(tool, (description) => {
    const canonical = description.replaceAll(assets + '/', prefix)
      .replaceAll(join('<DSH_HOME>', 'visualize', 'style.md'), '<DSH_HOME>/visualize/style.md')
      .replaceAll(join('<workspace>', '.dsh', 'visualize-style.md'), '<workspace>/.dsh/visualize-style.md')
    if (visualizationAssetDescription(canonical, assets, '/') !== description) {
      throw new Error('Visualization refresh description must round-trip its selected asset paths')
    }
    return canonical
  }))
  const initial = rewrite(schemas.initial), changes = schemas.changes.map(rewrite)
  const before = JSON.stringify(`Base directory for this skill: ${assets}/`).slice(1, -1)
  const after = JSON.stringify(`Base directory for this skill: ${prefix}`).slice(1, -1)
  const writer = log.replaceAll(before, after)
  if (visualizationSkillLayout(writer, assets, '/') !== log) {
    throw new Error('Visualization refresh Skill result must round-trip its selected asset path')
  }
  return { schemas: formatToolSchemasSnapshot(initial, changes), writer }
}

function visualizationBudgetText(value: string, paths: VisualizationBudgetPaths): string {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch (_error) { /* Plain tool text has no JSON quoting layer. */ }
  if (parsed !== null && typeof parsed === 'object') {
    return value.replace(/"(?:[^"\\]|\\.)*"/gu, literal => {
      const text: string = JSON.parse(literal)
      return JSON.stringify(visualizationBudgetText(text, paths))
    })
  }
  return value.replace(/\{\{cwd\}\}[\\/]+\.dsh[\\/]+visualize[\\/]+sessions[\\/]+\{\{session:1\}\}[\\/]+/gu,
    join(paths.cwd, '.dsh', 'visualize', 'sessions', paths.sessionId) + sep)
}

function visualizationBudgetValue(value: unknown, paths: VisualizationBudgetPaths): unknown {
  if (typeof value === 'string') return visualizationBudgetText(value, paths)
  if (Array.isArray(value)) return value.map(item => visualizationBudgetValue(item, paths))
  if (value !== null && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, visualizationBudgetValue(item, paths)]),
  )
  return value
}

async function workspaceBudgetInputs(scenario: HeadlessScenario, expectedLog: string, cwd: string, visualize?: VisualizationRuntimePaths, sessionId?: string, recordingIndex = 0) {
  const pin = pinOf(scenario)
  const promptOwner = scenarioByName.get(pin.manifest.header.systemPromptSource ?? pin.name)
  const schemaOwner = scenarioByName.get(pin.manifest.header.toolSchemasSource ?? pin.name)
  if (promptOwner === undefined || schemaOwner === undefined) throw new Error(`${scenario.name}: missing budget sidecar owner`)
  if (recordingIndex !== 0 && (scenario.name !== 'muse-skill-market-creation-binding-ptc'
    || !scenario.manifest.header.childSystemPrompts?.includes(recordingIndex)
    || !scenario.manifest.header.childToolSchemas?.includes(recordingIndex))) {
    throw new Error(`${scenario.name}: missing child budget sidecars`)
  }
  const suffix = recordingIndex === 0 ? '' : `.${recordingIndex}`
  const [prompt, schemaText] = await Promise.all([
    readFile(join(promptOwner.dir, `system-prompt${suffix}.expected.md`), 'utf8'),
    readFile(join(schemaOwner.dir, `tool-schemas${suffix}.expected.json`), 'utf8'),
  ])
  const schemas = parseToolSchemasSnapshot(schemaText)
  const headers = [schemas.initial, ...schemas.changes]
  if (scenario.name === 'muse-visualize' && visualize === undefined) {
    throw new Error('Visualization budget requires its independently selected assets, store directory and Session id')
  }
  // The committed schema uses canonical slashes, while this native plugin builds
  // its asset and style paths with node:path. Price the actual platform spelling.
  const expectedSchemas = scenario.name === 'muse-visualize'
    ? headers.map(tools => tools.map(tool => transformVisualizationSchema(tool, description =>
      visualizationAssetDescription(description, visualize!.assets))))
    : headers
  if (scenario.name === 'muse-visualize') {
    expectedLog = visualizationSkillLayout(expectedLog, visualize!.assets)
      .split('\n').filter(line => line.trim() !== '').map(line =>
        JSON.stringify(visualizationBudgetValue(JSON.parse(line), visualize!))).join('\n') + '\n'
  }
  const input = { log: expectedLog, prompt, schemas: expectedSchemas, cwd }
  return scenario.name === 'muse-creation-ptc' || scenario.name === 'muse-creation-review-guidance'
    || scenario.name === 'muse-creation-stage-diagnostics'
    || scenario.name === 'muse-skill-market-bounded-catalog-ptc' || scenario.name === 'muse-skill-market-creation-binding-ptc'
    || scenario.name === 'muse-video-screenplay-entry-creation'
    ? creationBudgetInput(scenario.name, input, { join }, sessionId, recordingIndex) : input
}

async function workspaceBudgetExpected(
  scenario: HeadlessScenario, actual: readonly JsonObject[], expected: JsonObject[], expectedLog: string, cwd: string, visualize?: VisualizationRuntimePaths, sessionId?: string, recordingIndex = 0,
): Promise<JsonObject[]> {
  if (actual.length !== expected.length) return expected
  const independentInput = await workspaceBudgetInputs(scenario, expectedLog, cwd, visualize, sessionId, recordingIndex)
  const input = scenario.name === 'muse-session-product' ? sessionProductBudgetInput(independentInput) : independentInput
  const counts = deriveWorkingBudgetExpectations(input)
  const shadowed = deriveShadowedBudgetExpectations(input)
  const measured = new Map<number, unknown>()
  for (const [index, row] of actual.entries()) {
    const data = row.data as JsonObject | undefined
    if (row.type === 'request/context' && data?.workingContextTokens !== undefined) measured.set(index, data.workingContextTokens)
  }
  assertWorkingBudgetExpectations(measured, counts)
  const measuredShadowed = new Map<number, unknown>()
  for (const [index, row] of actual.entries()) {
    if (row.type === 'compaction/summary' || row.type === 'compaction/prune') {
      measuredShadowed.set(index, (row.data as JsonObject).shadowedTokenCount)
    }
  }
  assertWorkingBudgetExpectations(measuredShadowed, shadowed)
  return expected.map((row, index) => {
    const derived = counts.get(index)
    const replaced = shadowed.get(index)
    if (derived === undefined && replaced === undefined) return row
    return { ...row, data: { ...row.data as JsonObject,
      ...derived === undefined ? {} : { workingContextTokens: derived },
      ...replaced === undefined ? {} : { shadowedTokenCount: replaced },
    } }
  })
}

/** Require successful verification and the complete canonical event before refresh can write a fixture. */
async function verifySessionQuerySpill(log: string, spillRoot: string, locatorRoot: string): Promise<void> {
  const events = parseSessionLog(log)
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  const readResult = results.find(result => result.toolCallId === 'call_session_query_spill')
  const verification = results.find(result => result.toolCallId === 'call_verify_session_query_spill')
  expect(readResult?.isError).toBe(false)
  expect(verification).toMatchObject({
    isError: false,
    content: [{ type: 'text', text: 'SPILL_CANONICAL_OK\n' }],
  })
  const preview = readResult?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  const locator = preview?.match(/Full formatted result stored at: (.+-session_event_read\.txt)\. Use read/)
  expect(locator).not.toBeNull()
  expect(locator?.[1]).toBeDefined()
  expect(locator![1]!.startsWith(locatorRoot + sep)).toBe(true)
  const full = await readFile(join(spillRoot, relative(locatorRoot, locator![1]!)), 'utf8')
  const json = full.match(/```json\n([\s\S]+)\n```/)
  expect(json).not.toBeNull()
  const header = events.find(event => event.type === 'request/header')
  expect(header).toBeDefined()
  expect(JSON.parse(json![1]!)).toEqual(header)
  expect(full).toContain('session_event_search')
}

/** Require cross-tree communication and target-only restoration with an offline creator. */
function verifyTeamTreeMessage(logs: readonly SessionLog[]): void {
  expect(logs).toHaveLength(3)
  const leaf = parseSessionLog(logs[2]!.content)
  const results = leaf.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(2)
  expect(results.every(result => result.isError === false)).toBe(true)
  const rootResults = parseSessionLog(logs[0]!.content).flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(rootResults.map(result => ({ id: result.toolCallId, error: result.isError, content: result.content })))
    .toEqual(expect.arrayContaining([expect.objectContaining({ id: 'root-resume-leaf', error: false })]))
  const branch = parseSessionLog(logs[1]!.content)
  expect(branch.filter(event => event.type === 'turn/start')).toHaveLength(1)
  expect(branch.some(event => event.type === 'session/end-seed')).toBe(false)
  expect(leaf.filter(event => event.type === 'turn/start')).toHaveLength(2)
  expect(leaf.some(event => event.type === 'assistant/message'
    && event.data.message.content.some(block => block.type === 'text' && block.text === 'LEAF_RESUMED'))).toBe(true)
  const deliveries = parseSessionLog(logs[0]!.content).flatMap(event => event.type === 'user/message'
    && event.data.source.kind === 'agent-message' ? [{
      sender: event.data.source.senderSessionId,
      text: event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join(''),
    }] : [])
  expect(deliveries).toEqual([{
    sender: logs[2]!.header.id,
    text: expect.stringContaining('The nested reviewer can see and contact the Lead.'),
  }])
}

/** Task commits leave inbox waits pending until timeout without inserting input. */
function verifyTeamTaskInbox(logs: readonly SessionLog[]): void {
  expect(logs).toHaveLength(2)
  const root = parseSessionLog(logs[0]!.content)
  const child = parseSessionLog(logs[1]!.content)
  const tasks = root.flatMap(event => event.type === 'team/task' ? [event.data.task] : [])
  expect(tasks).toMatchObject([
    { id: 'task-1', revision: 1, status: 'pending' },
    { id: 'task-1', revision: 2, status: 'in_progress', ownerId: logs[1]!.header.id },
    { id: 'task-1', revision: 3, status: 'completed', ownerId: logs[1]!.header.id },
  ])
  const sources = [...root, ...child].flatMap(event => event.type === 'user/message'
    ? [event.data.source.kind]
    : event.type === 'agent/inbox/spliced' ? event.data.inserted.map(message => message.source.kind) : [])
  expect(sources).not.toContain('team-task-change')
  for (const id of ['wait-past-change', 'wait-current-change']) {
    const start = root.findIndex(event => event.type === 'tool/call' && event.data.callId === id)
    const end = root.findIndex(event => event.type === 'tool/result' && event.data.message.toolCallId === id)
    expect(start).toBeGreaterThan(0)
    expect(end).toBeGreaterThan(start)
    expect(root.slice(start, end).some(event => event.type === 'user/message'
      || event.type === 'agent/inbox/spliced' && event.data.inserted.length > 0)).toBe(false)
  }
  const results = [...root, ...child].flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(7)
  expect(results.every(result => result.isError === false)).toBe(true)
  expect(results.find(result => result.toolCallId === 'wait-past-change')?.content)
    .toEqual([{ type: 'text', text: '{"timedOut":true}' }])
  expect(results.find(result => result.toolCallId === 'wait-current-change')?.content)
    .toEqual([{ type: 'text', text: '{"timedOut":true}' }])
}

/** Require the live headless credential store to remain inactive before accepting its recorded answer. */
function assertHeadlessCredentialsInactive(log: string): void {
  const events = parseSessionLog(log)
  const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
  expect(calls.map(call => ({ name: call.name, arguments: JSON.parse(call.arguments) }))).toEqual([{
    name: 'cordis_inspect_query',
    arguments: { platform: 'host', provider: 'Config', method: 'listConfigs', input: { name: '@deepseek-ai/dsh-credentials-local' } },
  }])
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(1)
  const result = results[0]!
  expect(result.toolCallId).toBe(calls[0]!.callId)
  expect(result.isError).toBe(false)
  const text = result.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  expect(JSON.parse(text), 'headless managed credentials remain inactive').toEqual({
    platform: 'host', provider: 'Config', method: 'listConfigs',
    data: {
      entries: [{ id: 'include:credentials', patchId: 'credentials', name: '@deepseek-ai/dsh-credentials-local', status: 'inactive' }],
      total: 1,
      nextOffset: null,
    },
  })
  expect(finalTextFromSession(log)).toBe('HEADLESS_CREDENTIALS_INACTIVE')
}

/** Preserve successful native, program, direct-child, and workflow execution in one flow. */
function verifyAdvancedToolchain(logs: readonly SessionLog[]): void {
  expect(logs).toHaveLength(3)
  const events = parseSessionLog(logs[0]!.content)
  const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
  expect(calls).toEqual(['cordis_inspect_list', 'run_code', 'subagent', 'workflow', 'cordis_inspect_list'])
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(5)
  expect(results.every(result => result.isError === false)).toBe(true)
  const dispatches = events.flatMap(event => event.type === 'tool/ptc-dispatch' ? [event.data] : [])
  expect(dispatches).toEqual([expect.objectContaining({ name: 'cordis_inspect_list', isError: false })])
  const textOf = (index: number) => results[index]!.content
    .flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  expect(JSON.parse(textOf(1))).toEqual(['Service', 'Event', 'Config', 'Tool'])
  expect(textOf(2)).toBe('started subagent agent-1')
  expect(events.filter(event => event.type === 'subagent/catalog').map(event => event.data))
    .toContainEqual(expect.objectContaining({ childId: logs[1]!.header.id, name: 'agent-1' }))
  const completions = events.flatMap(event => event.type === 'user/message'
    && event.data.source.kind === 'subagent-settled' ? [{
      sender: event.data.source.senderSessionId,
      text: event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n'),
    }] : [])
  expect(completions).toHaveLength(1)
  expect(completions[0]?.sender).toBe(logs[1]!.header.id)
  expect(completions[0]?.text).toContain('DIRECT_CHILD_OK')
  expect(textOf(3)).toContain('WORKFLOW_CHILD_OK')
  expect(finalTextFromSession(logs[1]!.content)).toBe('DIRECT_CHILD_OK')
  expect(finalTextFromSession(logs[2]!.content)).toBe('WORKFLOW_CHILD_OK')
  const headers = events.flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
  expect(headers).toHaveLength(3)
  expect(headers[1]!.tools?.map(tool => tool.name)).toEqual(['run_code'])
  for (const header of [headers[0]!, headers[2]!]) {
    const names = header.tools?.map(tool => tool.name) ?? []
    expect(names).toEqual(expect.arrayContaining(['cordis_inspect_list', 'subagent', 'workflow']))
    expect(names).not.toContain('run_code')
  }
}

/** Require depth rejection and direct-parent-only settlement delivery, independent of parent teardown timing. */
function verifyDepthTwoRejection(logs: readonly SessionLog[]): void {
  expect(logs).toHaveLength(3)
  const [root, parent, leaf] = logs as [SessionLog, SessionLog, SessionLog]
  const leafEvents = parseSessionLog(leaf.content)
  const results = leafEvents.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({ isError: true, content: [{ type: 'text', text: 'Error: subagent depth 3 exceeds maxDepth 2' }] })
  expect(leafEvents.filter(event => event.type === 'subagent/catalog')).toEqual([])
  expect(finalTextFromSession(leaf.content)).toBe('DEPTH_REJECTED')
  const leafNotices = (log: SessionLog) => parseSessionLog(log.content).filter(event => event.type === 'user/message'
    && event.data.source.kind === 'subagent-settled' && event.data.source.senderSessionId === leaf.header.id)
  expect(leafNotices(root)).toEqual([])
  // The direct parent receives completion only if it is still online when its child settles.
  const notices = leafNotices(parent)
  expect(notices.length).toBeLessThanOrEqual(1)
  for (const notice of notices) {
    expect(notice).toMatchObject({ data: { source: { stopReason: 'completed' },
      content: expect.arrayContaining([{ type: 'text', text: 'DEPTH_REJECTED' }]) } })
  }
}

/** Require real resource results and literal instructions before recording or replay succeeds. */
function verifyMcpResources(log: string, ptc: boolean): void {
  const events = parseSessionLog(log)
  const nativeResults = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  const dispatches = events.flatMap(event => event.type === 'tool/ptc-dispatch' ? [event.data] : [])
  const results = ptc ? dispatches : nativeResults
  expect(results.length).toBeGreaterThanOrEqual(5)
  expect(results.every(result => !result.isError)).toBe(true)
  const calls = ptc ? dispatches.map(dispatch => dispatch.name)
    : events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
  expect(calls).toEqual(expect.arrayContaining(['list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource']))
  const text = results.flatMap(result => result.content
    .flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n')
  expect(text).toContain('memo://text')
  expect(text).toContain('memo://greeting/{name}')
  expect(text).toContain('MCP resource text with {{braces}} intact.')
  expect(text).toContain('binary resource')
  expect(text).toContain('Hello, reader.')
  if (ptc) {
    const output = nativeResults.flatMap(result => result.content
      .flatMap(block => block.type === 'text' ? [block.text] : [])).join('\n')
    expect(output).toMatch(/"binaryAvailable"\s*:\s*true/)
  }
  expect(log).not.toContain('bWNwLXJlc291cmNlLWJpbmFyeQ==')
  expect(normalizedSystemPrompts(log, contextOf([log])).join('\n'))
    .toContain('MCP_RESOURCE_INSTRUCTION: keep {{braces}} literal.')
  expect(normalizedSystemPrompts(log, contextOf([log])).join('\n'))
    .toContain('server argument: ["catalog"]')
}

function verifyMcpTemplateError(log: string, secret: string): void {
  const events = parseSessionLog(log)
  const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
  expect(calls).toEqual(['mcp__protected__ping'])
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  expect(results).toHaveLength(1)
  expect(results[0]).toMatchObject({ isError: true })
  const diagnostic = results[0]!.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
  expect(diagnostic).toBe('Error: MCP fixture rejected Bearer [redacted]')
  expect(log).not.toContain(secret)
  const resultIndex = events.findIndex(event => event.type === 'tool/result')
  const nextRequest = events.findIndex((event, index) => index > resultIndex && event.type === 'assistant/message')
  expect(nextRequest).toBeGreaterThan(resultIndex)
  const prefix = events.slice(0, nextRequest)
  const surface = foldSurface(prefix)
  const messages = surface.nodes.map(seq => deriveEventMessage(prefix[seq]!, surface.projectedMessages))
  expect(messages).toContainEqual(results[0])
  expect(JSON.stringify(messages)).not.toContain(secret)
}

function verifyNoMcpServers(log: string, ptc: boolean): void {
  const events = parseSessionLog(log)
  const headers = events.flatMap(event => event.type === 'request/header' ? [event.data.header] : [])
  const prompts = events.flatMap(event => event.type === 'system/message'
    ? event.data.message.content.filter(block => block.type === 'text').map(block => block.text) : [])
  expect(headers.length).toBeGreaterThan(0)
  expect(prompts.length).toBeGreaterThan(0)
  for (const header of headers) {
    const names = header.tools?.map(tool => tool.name) ?? []
    expect(names.filter(name => name.includes('mcp'))).toEqual([])
    if (ptc) expect(names).toEqual(['run_code'])
    else expect(names).toContain('bash')
  }
  for (const prompt of prompts) {
    expect(prompt).not.toMatch(/\bMCP\b|mcp__/)
    expect(prompt).not.toMatch(/list_mcp_resources|list_mcp_resource_templates|read_mcp_resource/)
    if (ptc) expect(prompt).toContain('declare const tools:')
  }
}

/** Require an admitted failed job and zero process allocations before updating its recorded oracle. */
async function verifyBackgroundConfinementFailure(log: string, cwd: string): Promise<void> {
  const events = parseSessionLog(log)
  const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
  const started = results.find(result => result.toolCallId === 'async-confinement-start')
  const inspected = results.find(result => result.toolCallId === 'async-confinement-result')
  const registered = events.find(event => event.type === 'job/registered')
  if (registered?.type !== 'job/registered') throw new Error('missing registered job')
  expect(registered.data.jobId).toMatch(/^bash-[0-9a-f]{16}$/)
  expect(started).toMatchObject({
    isError: false, content: [{ type: 'text', text: `started background job ${registered.data.jobId}` }],
  })
  expect(inspected?.isError).toBe(false)
  const text = inspected?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('')
  expect(text).toContain('[status: failed,')
  expect(text).toContain('fixture asynchronous confinement refused')
  expect(JSON.parse(await readFile(join(cwd, 'confinement-audit.json'), 'utf8'))).toEqual({ confineCalls: 1, spawnCalls: 0 })
}

/** Directory changes remain user context while relative tools follow the committed directory. */
function verifyWorkingDirectory(log: string, cwd: string): void {
  const events = records(log)
  const directories = events.filter(event => event.type === 'working-directory/change')
    .map(event => (event.data as JsonObject).cwd)
  expect(directories).toEqual([join(cwd, 'selected'), join(cwd, 'second'), cwd])
  expect(events.filter(event => event.type === 'system/message')).toHaveLength(1)
  const users = events.filter(event => event.type === 'user/message').map(event => event.data as JsonObject)
  const contexts = users.flatMap(message => {
    const source = message.source as JsonObject
    if (source.kind !== 'runtime-context') return []
    return (source.sections as JsonObject[]).filter(section => section.name === 'working-directory:current')
      .map(section => section.text)
  })
  expect(contexts).toEqual([cwd, join(cwd, 'selected'), join(cwd, 'second'), cwd]
    .map(directory => `Current working directory: ${JSON.stringify(directory)}.`))
  const notices = users.filter(message => (message.source as JsonObject).kind === 'working-directory')
    .map(message => (message.content as JsonObject[]).map(block => block.text).join(''))
  expect(notices).toEqual([
    `The working directory changed from ${JSON.stringify(cwd)} to ${JSON.stringify(join(cwd, 'selected'))}.`,
    `The working directory changed from ${JSON.stringify(join(cwd, 'selected'))} to ${JSON.stringify(join(cwd, 'second'))}.`,
    `The working directory ${JSON.stringify(join(cwd, 'second'))} is unavailable. The working directory is now ${JSON.stringify(cwd)}.`,
  ])
}

/** Run fixture Git with deterministic commit identity and no user hooks or configuration. */
function snapshotGit(cwd: string, args: string[]): string {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', '-c', 'commit.gpgSign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: {
      ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
      GIT_AUTHOR_NAME: 'DSH Snapshot', GIT_COMMITTER_NAME: 'DSH Snapshot',
      GIT_AUTHOR_EMAIL: 'snapshot@example.invalid', GIT_COMMITTER_EMAIL: 'snapshot@example.invalid',
      GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z', GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
    },
  })
  if (result.status !== 0) throw new Error(`snapshot Git failed: ${result.stderr}`)
  return result.stdout.trim()
}

/** Verify Git-owned state independently of the Session and exclude only its volatile administration files from the file oracle. */
async function verifyWorktree(log: string, cwd: string): Promise<void> {
  const checkout = join(cwd, '.agents', 'worktrees', 'isolated')
  expect(await readFile(join(cwd, '.git', 'config'))).toEqual(await readFile(join(cwd, '.git', 'config.before-worktree')))
  expect(await readFile(join(cwd, '.git', 'info', 'attributes'), 'utf8')).toBe(WORKTREE_CHECKOUT_ATTRIBUTES)
  expect(snapshotGit(cwd, ['config', 'filter.dsh-snapshot-checkout.smudge'])).toBe(WORKTREE_CHECKOUT_FILTER)
  expect(await readFile(join(checkout, 'tracked.txt'), 'utf8')).toBe('COMMITTED CONTENT\n')
  expect(await readFile(join(checkout, 'result.txt'), 'utf8')).toBe('WORKTREE RESULT\n')
  expect(existsSync(join(checkout, 'local.txt'))).toBe(false)
  expect(await readFile(join(cwd, '.agents', 'worktrees', '.gitignore'), 'utf8')).toBe('*\n')
  expect(snapshotGit(cwd, ['branch', '--show-current'])).toBe('main')
  expect(snapshotGit(checkout, ['branch', '--show-current'])).toBe('isolated')
  expect(snapshotGit(checkout, ['rev-parse', 'HEAD'])).toBe(snapshotGit(cwd, ['rev-parse', 'HEAD']))
  expect(snapshotGit(cwd, ['worktree', 'list', '--porcelain'])).toContain(`worktree ${checkout}`)
  expect(snapshotGit(cwd, ['check-ignore', '.agents/worktrees/isolated/result.txt'])).toBe('.agents/worktrees/isolated/result.txt')
  const events = records(log)
  expect(events.filter(event => event.type === 'working-directory/change').map(event => (event.data as JsonObject).cwd))
    .toEqual([checkout, cwd])
  expect(events.filter(event => event.type === 'system/message')).toHaveLength(1)
}

/** Exercise provider-cwd adoption through the shipped launcher without normalizing away the observation. */
async function verifyProviderCwdResume(
  scenario: HeadlessScenario,
  cwd: string,
  initial: readonly SessionLog[],
  patches: readonly string[],
  model: { provider: string; model: string },
  fixture: string,
  task: string,
): Promise<void> {
  const providerCwd = scenario.manifest.environment?.DSH_SNAPSHOT_PROVIDER_CWD
  const primary = initial[0]
  expect(providerCwd).toBeDefined()
  expect(primary?.header.cwd).toBe(providerCwd)
  expect(primary?.header.cwd).not.toBe(cwd)
  const otherHostCwd = await mkdtemp(join(tmpdir(), 'dsh-provider-resume-'))
  const env = {
    ...REPLAY_CREDENTIAL_ENV,
    DSH_HOME: join(cwd, '.dsh'),
    DSH_SNAPSHOT: 'replay',
    DSH_SNAPSHOT_FILE: fixture,
    DSH_SNAPSHOT_PROVIDER: model.provider,
    DSH_SNAPSHOT_MODEL: model.model,
    DSH_PERMISSION_MODE: 'read-only',
    DSH_TELEMETRY_DISABLED: '1',
    NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
  }
  const launch = {
    cwd: otherHostCwd,
    binScript: dshBin,
    configPath: patches[0] as string,
    tsconfigPath,
    binArgs: [
      '--profile', 'headless',
      ...patches.flatMap(file => ['--patch', isAbsolute(file) ? file : join(cwd, file)]),
      '--session-id', String(primary?.header.id), task,
    ],
  }
  try {
    const refused = await runLoaderSmoke({
      ...launch, label: 'provider-cwd mismatched resume', expectedExitCode: 1,
      env: { ...env, DSH_SNAPSHOT_PROVIDER_CWD: `${providerCwd}/other` },
    })
    expect(refused.stdout).toBe('')
    expect(refused.stderr).toContain(`was recorded in "${providerCwd}", not "${providerCwd}/other"`)
    expect(await persistedSessions(cwd)).toEqual(initial)
    const resumed = await runLoaderSmoke({
      ...launch, label: 'provider-cwd matching resume',
      binArgs: [...launch.binArgs.slice(0, -1), '--json', task],
      env: { ...env, DSH_SNAPSHOT_PROVIDER_CWD: providerCwd },
    })
    const output = records(resumed.stdout)
    expect(output[0]).toEqual({ type: 'session', sessionId: primary?.header.id, cwd: providerCwd })
    expect(output.at(-1)).toEqual({
      type: 'final', sessionId: primary?.header.id,
      reason: { kind: 'completed' }, text: finalTextFromSession(primary!.content),
    })
    const continued = await persistedSessions(cwd)
    expect(continued).toHaveLength(1)
    expect(continued[0]?.header).toEqual(primary?.header)
    expect(continued[0]?.content.startsWith(primary!.content)).toBe(true)
    expect(records(continued[0]!.content).filter(event => event.type === 'turn/start')).toHaveLength(2)
  } finally {
    await rm(otherHostCwd, { recursive: true, force: true })
  }
}

async function verifyHeaders(scenario: HeadlessScenario, actualLogs: readonly SessionLog[], ctx: NormalizeContext, visualizationAssets?: string): Promise<void> {
  const pin = pinOf(scenario)
  const pinFile = pin.manifest.sessionFormat !== undefined || pin.manifest.writerOutput === true
    ? writerSnapshotName(0) : await primaryFixtureFile(pin.dir)
  const fixture = await readFile(join(pin.dir, pinFile), 'utf8')
  const pinned = normalizedHeaders(fixture, fixtureContext(fixture))
  const changes = pin.manifest.header.changes ?? 0
  expect(pinned, `${scenario.name}: pin header count`).toHaveLength(1 + changes)

  const promptOwner = scenarioByName.get(pin.manifest.header.systemPromptSource ?? pin.name)
  const schemaOwner = scenarioByName.get(pin.manifest.header.toolSchemasSource ?? pin.name)
  if (promptOwner === undefined || schemaOwner === undefined) {
    throw new Error(`${scenario.name}: header sidecar source is not a headless scenario`)
  }
  const prompt = await readFile(join(promptOwner.dir, 'system-prompt.expected.md'), 'utf8')
  const schemas = parseToolSchemasSnapshot(await readFile(join(schemaOwner.dir, 'tool-schemas.expected.json'), 'utf8'))
  if (scenario.name === 'muse-visualize' && visualizationAssets === undefined) throw new Error('Visualization header requires its selected assets')
  const schemaSets = [schemas.initial, ...schemas.changes].map(set => scenario.name === 'muse-visualize'
    ? set.map(tool => transformVisualizationSchema(tool, description => visualizationAssetDescription(description,
      normalizedVisualizationAssets(visualizationAssets!, ctx.cwd), '/')))
    : set)
  expect(schemaSets, `${scenario.name}: pin tool-schema count`).toHaveLength(pinned.length)
  const reconstructed = pinned.map((header, index) => restorePinnedToolSchemas(
    header,
    schemaSets[index] as unknown[],
  ))

  const childPrompts = new Map<number, string>()
  const childSchemas = new Map<number, unknown[][]>()
  const childHeaders = new Map<number, unknown[]>()
  for (const index of scenario.manifest.header.childSystemPrompts ?? []) {
    childPrompts.set(index, await readFile(join(scenario.dir, `system-prompt.${index}.expected.md`), 'utf8'))
  }
  for (const index of scenario.manifest.header.childToolSchemas ?? []) {
    const child = parseToolSchemasSnapshot(await readFile(join(scenario.dir, `tool-schemas.${index}.expected.json`), 'utf8'))
    const schemas = [child.initial, ...child.changes]
    childSchemas.set(index, schemas)
    const role = scenario.manifest.sessionFormat !== undefined || scenario.manifest.writerOutput === true
      ? writerSnapshotName(index) : sessionFixtureNames(await readdir(scenario.dir))[index]
    if (role === undefined) throw Error(`${scenario.name}: missing recorded child role ${index}`)
    const fixture = await readFile(join(scenario.dir, role), 'utf8')
    const headers = normalizedHeaders(fixture, fixtureContext(fixture))
    expect(schemas, `${scenario.name}: child ${index} pin tool-schema count`).toHaveLength(headers.length)
    childHeaders.set(index, headers)
  }

  for (const [logIndex, log] of actualLogs.entries()) {
    const headers = normalizedHeaders(log.content, ctx)
    const prompts = normalizedSystemPrompts(log.content, ctx)
    const recordedChild = childHeaders.get(logIndex)
    if (recordedChild !== undefined) expect(headers, `${scenario.name}: child ${logIndex} pin header count`)
      .toHaveLength(recordedChild.length)
    if (scenario.name === 'muse-editing-tool-catalog') {
      expect(prompts.join('\n'), 'editing prompt excludes the retired persona').not.toContain('PONYTAIL MODE')
      expect(log.content, 'editing skill catalog excludes retired Ponytail skills')
        .not.toMatch(/ponytail-(?:review|audit|debt|gain|help)/u)
    }
    if (headers.length > 0) {
      expect(systemPromptPrecedesRequests(log.content), `${scenario.name}: a system/message precedes the first request/header`).toBe(true)
      expect(prompts.length, `${scenario.name}: system/message count`)
        .toBe(1 + (logIndex === 0 ? pin.manifest.header.promptChanges ?? 0 : 0))
    }
    for (const [index, header] of headers.entries()) {
      const selectedSchemas = childSchemas.get(logIndex)?.[index]
      const base = recordedChild?.[index] ?? reconstructed[index] ?? reconstructed[0]
      const expected = selectedSchemas === undefined ? base : { ...base as JsonObject, tools: selectedSchemas }
      expect(header, `${scenario.name}: request header ${index + 1}`).toEqual(expected)
    }
    if (prompts.length > 0) {
      expect(
        formatSystemPromptSnapshot(prompts[0] as string, prompts.slice(1)),
        `${scenario.name}: system prompts`,
      ).toBe(childPrompts.get(logIndex) ?? prompt)
    }
  }
}

/** Reject a changed child output budget against that role's independently recorded Session. */
async function verifyChildOutputLimitRejection(scenario: HeadlessScenario, actualLogs: readonly SessionLog[],
  ctx: NormalizeContext): Promise<void> {
  const child = actualLogs[1]
  if (child === undefined) throw Error(`${scenario.name}: missing child output-limit control`)
  let changed = false
  const content = records(child.content).map(record => {
    if (record.type !== 'request/header') return record
    const data = record.data as JsonObject
    const header = data.header as JsonObject
    const config = header.config as JsonObject
    if (typeof config.maxTokens !== 'number') throw Error(`${scenario.name}: child has no explicit output limit`)
    changed = true
    return { ...record, data: { ...data, header: { ...header, config: { ...config, maxTokens: config.maxTokens + 1 } } } }
  }).map(record => JSON.stringify(record)).join('\n') + '\n'
  expect(changed).toBe(true)
  await expect(verifyHeaders(scenario, actualLogs.map((log, index) => index === 1 ? { ...log, content } : log), ctx))
    .rejects.toThrow(`${scenario.name}: request header 1`)
}

describe('headless recorded-session snapshots', () => {
  it('accepts direct-parent depth notices and rejects delivery to the grandparent', async () => {
    const logs: SessionLog[] = await Promise.all(['session.v4.jsonl', 'session.1.v4.jsonl', 'session.2.v4.jsonl']
      .map(async name => {
        const content = await readFile(join(snapshotsRoot, 'subagent-depth-two-rejection', name), 'utf8')
        return { content, header: records(content)[0]! }
      }))
    verifyDepthTwoRejection(logs)
    const notice = records(logs[0]!.content).find(event => event.type === 'user/message'
      && (event.data as { source?: { kind: string } }).source?.kind === 'subagent-settled')!
    const delivered = JSON.stringify({ ...notice, data: { ...notice.data as JsonObject,
      source: { kind: 'subagent-settled', form: 'notice', senderSessionId: logs[2]!.header.id, stopReason: 'completed' },
      content: [{ type: 'text', text: 'DEPTH_REJECTED' }] } }) + '\n'
    const withNotice = (index: number) => logs.map((log, position) => position === index
      ? { ...log, content: log.content + delivered } : log)
    verifyDepthTwoRejection(withNotice(1))
    expect(() => verifyDepthTwoRejection(withNotice(0))).toThrow()
    const accepted = logs.map((log, index) => index === 2 ? { ...log,
      content: log.content.replace('"isError":true', '"isError":false') } : log)
    expect(() => verifyDepthTwoRejection(accepted)).toThrow()
  })

  it('allocates distinct workspaces with a fixed quoted length for budget snapshots', async () => {
    const options = await fixedBudgetWorkspaceOptions()
    const first = await mkdtemp(join(options.tempDirParent, options.tempDirPrefix))
    const second = await mkdtemp(join(options.tempDirParent, options.tempDirPrefix))
    try {
      expect(first).not.toBe(second)
      expect(JSON.stringify(first)).toHaveLength(192)
      expect(JSON.stringify(second)).toHaveLength(192)
    } finally {
      await Promise.all([rm(first, { recursive: true, force: true }), rm(second, { recursive: true, force: true })])
    }
  })

  it('materializes the draft directory marker required by the strict replay initializer', async () => {
    const scenario = scenarioByName.get('muse-jianying-draft')
    if (scenario === undefined) throw new Error('Missing draft replay owner')
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-draft-seed-materializer-'))
    try {
      await seedWorkspace(scenario, cwd)
      expect(await readdir(join(cwd, 'drafts'))).toEqual(['.keep'])
      expect(await readFile(join(cwd, 'drafts', '.keep'), 'utf8')).toBe('')
      expect(await readFile(join(cwd, 'request.json'))).toEqual(await readFile(join(scenario.dir, 'workspace', 'request.json')))
      expect((await captureExpectedWorkspaceSnapshot(join(scenario.dir, 'workspace.expected'))).map(entry => entry.path))
        .toEqual(['drafts/candidate-95/draft_content.json', 'drafts/candidate-95/muse-review.json', 'request.json'])
    } finally { await rm(cwd, { recursive: true, force: true }) }
  })

  it('binds subtitle review skill output to the current packaged source and rejects stale font guidance', async () => {
    const [log, source] = await Promise.all([
      readFile(join(snapshotsRoot, 'muse-subtitle-text-review/writer.expected.jsonl'), 'utf8'),
      readFile(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-draft-build/SKILL.md'), 'utf8'),
    ])
    const base = '{{cwd}}/.dsh/skills/tweet-drama-draft-build'
    assertSubtitleReviewSkill(log, source, base)
    const stale = log.replaceAll('Resources/fonts', 'Resources/obsolete-fonts')
    expect(stale).not.toBe(log)
    expect(() => { assertSubtitleReviewSkill(stale, source, base) }).toThrow('current packaged draft skill body')
  })
  it('Lvpaopao expected workspace expands only saved media paths and keeps original keys', () => {
    const cwd = join(tmpdir(), 'lvpaopao-workspace-oracle')
    const prefix = '{{cwd}}/downloads/lvpaopao/lvpaopao-84817d56f3ed4113d52398c7/episodes/0001/episode-0001.mp4'
    const media = { localPath: prefix, receiptPath: `${prefix}.receipt.json`, sha256: 'a'.repeat(64) }
    const document = { schemaVersion: 1, selection: { title: 'Keep {{cwd}} as source text' }, episodes: [
      { episodeNo: 1, requestKey: '1'.repeat(64), media },
    ] }
    const expanded = JSON.parse(expandLvpaopaoExpectedMedia(JSON.stringify(document), cwd)) as JsonObject
    expect(expanded).toEqual({ ...document, episodes: [{ ...document.episodes[0], media: {
      ...media, localPath: join(cwd, prefix.slice('{{cwd}}/'.length)), receiptPath: join(cwd, `${prefix.slice('{{cwd}}/'.length)}.receipt.json`),
    } }] })
    const receipt = { kind: 'verified-episode-copy', idempotencyKey: '1'.repeat(64), media }
    expect(JSON.parse(expandLvpaopaoExpectedMedia(JSON.stringify(receipt), cwd)).idempotencyKey).toBe(receipt.idempotencyKey)
    for (const invalid of ['/unowned/episode.mp4', '{{cwd}}/downloads/lvpaopao/../outside.mp4', '{{cwd}}/downloads/lvpaopao/..\\outside.mp4']) {
      expect(() => expandLvpaopaoExpectedMedia(JSON.stringify({ ...receipt, media: { ...media, localPath: invalid } }), cwd)).toThrow()
    }
  })

  it('Douyin expected workspace expands only the two declared media receipt paths', () => {
    const cwd = join(tmpdir(), 'douyin-workspace-oracle')
    const path = '{{cwd}}/source/media/douyin/7100000000000000001.mp4'
    const document = { path, receipt: `${path}.source.json`, source: 'https://www.douyin.com/video/7100000000000000001', sha256: 'a'.repeat(64), title: '{{cwd}} is source data' }
    expect(JSON.parse(expandDouyinExpectedReceipt(JSON.stringify(document), cwd))).toEqual({
      ...document, path: join(cwd, 'source/media/douyin/7100000000000000001.mp4'), receipt: join(cwd, 'source/media/douyin/7100000000000000001.mp4.source.json'),
    })
    for (const invalid of ['/unowned/video.mp4', '{{cwd}}/source/media/douyin/../outside.mp4', '{{cwd}}/source/media/douyin/..\\outside.mp4']) {
      expect(() => expandDouyinExpectedReceipt(JSON.stringify({ ...document, path: invalid }), cwd)).toThrow()
    }
  })

  it('company media expected workspace expands only its declared local path', async () => {
    const template = await readFile(join(snapshotsRoot, 'muse-media-tools/workspace.expected/source/media/company/91000000-0000-4000-8000-000000000001-fixture.mp4.source.json'), 'utf8')
    const document = JSON.parse(template) as JsonObject
    const cwd = join(tmpdir(), 'company-media-workspace-oracle')
    expect(JSON.parse(expandCompanyMediaExpectedReceipt(template, cwd))).toEqual({
      ...document, path: join(cwd, 'source/media/company/91000000-0000-4000-8000-000000000001-fixture.mp4'),
    })
    for (const path of [undefined, '/outside/video.mp4', '{{cwd}}/source/media/company/../outside.mp4', '{{cwd}}/source/media/company/..\\outside.mp4']) {
      expect(() => expandCompanyMediaExpectedReceipt(JSON.stringify({ ...document, path }), cwd)).toThrow()
    }
  })

  it('company media expected workspace retains the exact selected manifest filename', async () => {
    const template = await readFile(join(snapshotsRoot,
      'muse-media-tools/workspace.expected/source/media/company/91000000-0000-4000-8000-000000000001-fixture.mp4.source.json'), 'utf8')
    const document = JSON.parse(template) as JsonObject
    const path = '{{cwd}}/source/media/company/91000000-0000-4000-8000-000000000001-video (1).mp4'
    const cwd = join(tmpdir(), 'company-media-named-workspace-oracle')
    expect(JSON.parse(expandCompanyMediaExpectedReceipt(JSON.stringify({ ...document, path }), cwd, 'video (1).mp4')))
      .toEqual({ ...document, path: join(cwd, 'source/media/company/91000000-0000-4000-8000-000000000001-video (1).mp4') })
    for (const invalid of [document.path, `${path}/../outside.mp4`, path.replace('video (1)', 'video_1'),
      '{{cwd}}/source/media/company/..\\outside.mp4']) {
      expect(() => expandCompanyMediaExpectedReceipt(JSON.stringify({ ...document, path: invalid }), cwd, 'video (1).mp4')).toThrow()
    }
  })

  it.each([
    ['muse-resident-question', 'ask_user'],
    ['muse-resident-view', 'show_view'],
  ] as const)('%s rejects dropped tool calls and an unexpected host-only catalog', async (owner, tool) => {
    const log = await readFile(join(snapshotsRoot, owner, 'writer.expected.jsonl'), 'utf8')
    const events = parseSessionLog(log)
    expect(() => verifyResidentUiReplay(events, tool)).not.toThrow()
    const droppedCall = events.filter(event => event.type !== 'tool/call')
    expect(() => verifyResidentUiReplay(droppedCall, tool)).toThrow('tool calls remain intact')
    const changedCall = log.replaceAll(`"name":"${tool}"`, '"name":"bash"')
    expect(() => verifyResidentUiReplay(parseSessionLog(changedCall), tool)).toThrow('tool calls remain intact')
    const unexpectedCatalog = {
      type: 'user/message',
      surfaceOp: 'append',
      data: {
        content: [{ type: 'text', text: 'Unexpected host-only skill' }],
        role: 'user',
        id: 'unexpected-catalog',
        source: { kind: 'skill-catalog', form: 'catalog', entries: [
          { name: 'diagnose-windows-sandbox-acl', description: 'Unexpected host-only skill' },
        ] },
      },
    }
    expect(() => verifyResidentUiReplay(parseSessionLog(log + JSON.stringify(unexpectedCatalog) + '\n'), tool))
      .toThrow('platform-neutral skill catalog')
  })

  it('expands visualization store paths without changing runtime-context paths or JSON spacing', () => {
    const paths = { cwd: join(tmpdir(), 'fixture "store"'), sessionId: 'session-11111111-2222-3333-4444-555555555555' }
    const target = join(paths.cwd, '.dsh', 'visualize', 'sessions', paths.sessionId, 'visualization-315b444e.whale.html')
    for (const path of ['{{cwd}}/.dsh/visualize/sessions/{{session:1}}/visualization-315b444e.whale.html',
      '{{cwd}}\\.dsh\\visualize\\sessions\\{{session:1}}\\visualization-315b444e.whale.html']) {
      expect(visualizationBudgetText(`Saved at ${path}.`, paths)).toBe(`Saved at ${target}.`)
      const args = `{ "path" : ${JSON.stringify(path)}, "title" : "Original" }`
      expect(visualizationBudgetText(args, paths)).toBe(`{ "path" : ${JSON.stringify(target)}, "title" : "Original" }`)
    }
    const runtime = 'Current working directory: "{{cwd}}".'
    expect(visualizationBudgetText(runtime, paths)).toBe(runtime)
  })

  it('rewrites visualization descriptions while preserving all other schema fields', () => {
    const tool = { name: 'visualize', description: 'Original style path', parameters: { type: 'object' }, metadata: { version: 2 } }
    const transformed = transformVisualizationSchema(tool, description => `${description} expanded`)
    expect(transformed).toEqual({ ...tool, description: 'Original style path expanded' })
    expect(tool.description).toBe('Original style path')
    const other = { name: 'read', description: 'Read a file', parameters: { type: 'object' } }
    expect(transformVisualizationSchema(other, () => { throw new Error('Unrelated descriptions must stay unchanged') })).toBe(other)
  })

  it('rejects malformed visualization schema objects and descriptions', () => {
    for (const tool of [null, [], 7, 'visualize']) {
      expect(() => transformVisualizationSchema(tool, description => description)).toThrow('must be a JSON object')
    }
    for (const tool of [{ name: 'visualize' }, { name: 'visualize', description: null }, { name: 'visualize', description: 7 }]) {
      expect(() => transformVisualizationSchema(tool, description => description)).toThrow('description must be a string')
    }
  })

  it('expands only declared visualization asset references for source and installed layouts', async () => {
    const owner = scenarioByName.get('muse-visualize')
    if (owner === undefined) throw new Error('Missing visualization owner')
    const log = await readFile(join(owner.dir, 'writer.expected.jsonl'), 'utf8')
    const schemas = parseToolSchemasSnapshot(await readFile(join(owner.dir, 'tool-schemas.expected.json'), 'utf8'))
    const tool = schemas.initial.find(value => (value as JsonObject).name === 'visualize') as JsonObject
    if (typeof tool.description !== 'string') throw new Error('Missing visualization description')
    const before = records(log)
    for (const entry of ['.dsh/plugins/dsh-visualize/src/index.ts', '.dsh/plugins/dsh-visualize/lib/index.js',
      '.dsh/profiles/headless/node_modules/@nagi-ovo/dsh-visualize/lib/index.js']) {
      const assets = visualizationAssetDirectory(join('{{cwd}}', entry)).replaceAll('\\', '/')
      const projected = visualizationSkillLayout(log, assets, '/')
      const rows = records(projected)
      expect(rows).toHaveLength(before.length)
      const changed = rows.flatMap((row, index) => JSON.stringify(row) === JSON.stringify(before[index]) ? [] : [index])
      const sourceAssets = entry.startsWith('.dsh/plugins/')
      expect(changed).toEqual(sourceAssets ? [] : [18])
      if (sourceAssets) expect(projected).toBe(log)
      const result = (rows[18]!.data as JsonObject).message as JsonObject
      const original = (before[18]!.data as JsonObject).message as JsonObject
      const content = result.content as JsonObject[], originalContent = original.content as JsonObject[]
      expect(String(content[0]!.text).replace(`Base directory for this skill: ${assets}/`,
        'Base directory for this skill: {{cwd}}/.dsh/plugins/dsh-visualize/assets/')).toBe(originalContent[0]!.text)
      expect({ ...result, content: original.content }).toEqual(original)
      const description = visualizationAssetDescription(tool.description, assets, '/')
      expect(description.split(assets).length).toBe(4)
      expect(description.split(`${assets}/`).join('{{cwd}}/.dsh/plugins/dsh-visualize/assets/'))
        .toBe(visualizationStyleDescription(tool.description))
    }
    expect(await readFile(join(owner.dir, 'writer.expected.jsonl'), 'utf8')).toBe(log)
  })

  it('accepts private Windows receipts across volumes while rejecting paths inside the workspace', () => {
    const cwd = 'C:\\work\\project'
    for (const [receipt, outside] of [
      ['D:\\spill\\layout.json', true],
      ['C:\\spill\\layout.json', true],
      ['C:\\work\\project-other\\layout.json', true],
      ['C:\\work\\project', false],
      ['C:\\work\\project\\layout.json', false],
      ['layout.json', false],
    ] as const) expect(visualizationReceiptOutside(receipt, cwd, win32), receipt).toBe(outside)
    expect(win32.isAbsolute(win32.relative(cwd, 'D:\\spill\\layout.json'))).toBe(true)
  })

  it('binds visualization budgets to independently selected real entry assets and rejects absent or altered receipts', async () => {
    const scenario = scenarioByName.get('muse-visualize')
    if (scenario === undefined) throw new Error('Missing visualization owner')
    const log = await readFile(join(scenario.dir, 'writer.expected.jsonl'), 'utf8')
    const directory = await mkdtemp(join(tmpdir(), 'dsh-visualize-layout-'))
    await mkdir(join(directory, 'workspace'))
    const cwd = await realpath(join(directory, 'workspace'))
    const receipt = join(directory, 'layout.json')
    const sourceRoot = join(repoRoot, 'third_party', 'plugins', 'dsh-visualize')
    try {
      await expect(readVisualizationAssets(receipt, cwd)).rejects.toMatchObject({ code: 'ENOENT' })
      for (const relativeEntry of ['.dsh/plugins/dsh-visualize/src/index.ts', '.dsh/plugins/dsh-visualize/lib/index.js',
        '.dsh/profiles/headless/node_modules/@nagi-ovo/dsh-visualize/lib/index.js']) {
        const entry = join(cwd, relativeEntry), assets = visualizationAssetDirectory(entry)
        const face = relativeEntry.endsWith('.ts') ? 'src' : 'lib'
        const sourceEntry = join(sourceRoot, face, face === 'src' ? 'index.ts' : 'index.js')
        await mkdir(dirname(entry), { recursive: true })
        await copyFile(sourceEntry, entry)
        await mkdir(join(assets, 'styles'), { recursive: true })
        for (const part of ['visualize-skill.md', 'styles/whale.md']) await copyFile(join(sourceRoot, 'assets', part), join(assets, part))
        await writeFile(receipt, JSON.stringify({ entry, assets }))
        expect(await readVisualizationAssets(receipt, cwd)).toBe(assets)
        expect(await readFile(entry)).toEqual(await readFile(sourceEntry))
        const paths = { cwd, sessionId: 'fixture-selected-layout', assets }
        const inputs = await workspaceBudgetInputs(scenario, log, cwd, paths)
        const working = deriveWorkingBudgetExpectations(inputs)
        const expected = records(visualizationSkillLayout(log, normalizedVisualizationAssets(assets, cwd), '/'))
          .map((row, index) => working.has(index)
            ? { ...row, data: { ...row.data as JsonObject, workingContextTokens: working.get(index) } } : row)
        expect(await workspaceBudgetExpected(scenario, expected, expected, log, cwd, paths)).toEqual(expected)
        const index = expected.findIndex(row => row.type === 'request/context'
          && typeof (row.data as JsonObject).workingContextTokens === 'number')
        const data = expected[index]!.data as JsonObject
        if (typeof data.workingContextTokens !== 'number') throw new Error('Missing selected-layout budget')
        const estimate = data.workingContextTokens
        await expect(workspaceBudgetExpected(scenario, expected.map((row, offset) => offset === index
          ? { ...row, data: { ...data, workingContextTokens: estimate + 1 } } : row), expected, log, cwd, paths))
          .rejects.toThrow('exact working context estimate')
        await writeFile(receipt, JSON.stringify({ entry, assets, workingContextTokens: estimate }))
        await expect(readVisualizationAssets(receipt, cwd)).rejects.toThrow('only entry and assets')
        await writeFile(receipt, JSON.stringify({ entry, assets: join(assets, 'styles') }))
        await expect(readVisualizationAssets(receipt, cwd)).rejects.toThrow('supported fixture entry and its assets')
        await writeFile(receipt, JSON.stringify({ entry: join(cwd, 'unexpected', 'lib', 'index.js'), assets }))
        await expect(readVisualizationAssets(receipt, cwd)).rejects.toThrow('supported fixture entry and its assets')
        await writeFile(receipt, JSON.stringify({ entry, assets }))
        await rm(join(assets, 'styles', 'whale.md'))
        await expect(readVisualizationAssets(receipt, cwd)).rejects.toMatchObject({ code: 'ENOENT' })
      }
      await expect(workspaceBudgetInputs(scenario, log, cwd)).rejects.toThrow('independently selected assets')
      expect(await readFile(join(scenario.dir, 'writer.expected.jsonl'), 'utf8')).toBe(log)
    } finally { await rm(directory, { recursive: true, force: true }) }
  })

  it('matches the retained real visualization description and rejects non-path description changes', async () => {
    const [{ Context }, { visualizeTool }] = await Promise.all([
      import('@deepseek-ai/cordis'), import('../../third_party/plugins/dsh-visualize/src/tool.ts'),
    ])
    const ctx = new Context()
    try {
      const schemaText = await readFile(join(snapshotsRoot, 'muse-visualize/tool-schemas.expected.json'), 'utf8')
      const schema = parseToolSchemasSnapshot(schemaText).initial.find(value => (value as JsonObject).name === 'visualize') as JsonObject
      if (typeof schema.description !== 'string') throw new Error('Missing visualization description')
      const description = schema.description
      const assets = fileURLToPath(new URL('../../third_party/plugins/dsh-visualize/assets/', import.meta.url)).slice(0, -1)
      const actual = visualizeTool(ctx, 65536).description
      expect(actual).toBe(visualizationAssetDescription(description, assets))
      expect(() => expect(actual).toBe(visualizationAssetDescription(description.replace('interactive HTML', 'unreviewed HTML'), assets)))
        .toThrow()
    } finally { await ctx.fiber.dispose() }
  })

  it('rejects visualization asset references outside the declared description and Skill result', async () => {
    const log = await readFile(join(snapshotsRoot, 'muse-visualize/writer.expected.jsonl'), 'utf8')
    const assets = visualizationAssetDirectory(join('{{cwd}}', '.dsh/profiles/headless/node_modules/@nagi-ovo/dsh-visualize/lib/index.js')).replaceAll('\\', '/')
    const prefix = '{{cwd}}/.dsh/plugins/dsh-visualize/assets/'
    const wrongCall = records(log).map(row => row.type === 'tool/call' && (row.data as JsonObject).callId === 'call_visualize_skill'
      ? { ...row, data: { ...row.data as JsonObject, name: 'another_skill' } } : row).map(row => JSON.stringify(row)).join('\n') + '\n'
    expect(() => visualizationSkillLayout(wrongCall, assets, '/')).toThrow('another Skill call')
    expect(() => visualizationSkillLayout(log.replace('Base directory for this skill:', 'A business path:'), assets, '/')).toThrow('Base directory')
    expect(() => visualizationSkillLayout(log.replace('预算方案 V1更新', `${prefix}business.html 预算方案 V1更新`), assets, '/'))
      .toThrow('outside its declared Skill result')
    expect(() => visualizationAssetDescription(`Changed description ${prefix}`, assets, '/')).toThrow('exactly its three')
    const changed = records(log).map((row) => {
      if (row.type !== 'tool/result' || ((row.data as JsonObject).message as JsonObject).toolCallId !== 'call_visualize_skill') return row
      const data = row.data as JsonObject, message = data.message as JsonObject, content = message.content as JsonObject[]
      return { ...row, data: { ...data, message: { ...message, content: content.map(block => ({ ...block, text: `${block.text}\nUnexpected Skill body.` })) } } }
    }).map(row => JSON.stringify(row)).join('\n') + '\n'
    expect(() => expect(visualizationSkillLayout(changed, assets, '/')).toBe(visualizationSkillLayout(log, assets, '/'))).toThrow()
  })

  it('writes visualization refresh outputs as reversible canonical paths without discarding generated fields', async () => {
    const directory = join(snapshotsRoot, 'muse-visualize')
    const [schemaText, log] = await Promise.all([
      readFile(join(directory, 'tool-schemas.expected.json'), 'utf8'),
      readFile(join(directory, 'writer.expected.jsonl'), 'utf8'),
    ])
    const schemas = parseToolSchemasSnapshot(schemaText)
    const assets = '{{cwd}}/.dsh/profiles/headless/node_modules/@nagi-ovo/dsh-visualize/assets'
    const generatedSchema = formatToolSchemasSnapshot(schemas.initial.map(tool =>
      transformVisualizationSchema(tool, description => visualizationAssetDescription(description, assets, '/'))))
    const generatedWriter = visualizationSkillLayout(log, assets, '/')
    // This is the real refresh failure: strict replay consumes canonical paths, not runtime layout.
    expect(() => visualizationSkillLayout(generatedWriter, assets, '/')).toThrow('Base directory')
    const restored = visualizationRefreshOutput(generatedSchema, generatedWriter, assets)
    expect(restored.schemas).toBe(schemaText)
    expect(restored.writer).toBe(log)
    const changed = visualizationRefreshOutput(
      generatedSchema.replace('interactive HTML', 'new product HTML'),
      generatedWriter.replace('预算方案 V1更新', '真实新正文'), assets)
    expect(changed.schemas).toContain('new product HTML')
    expect(changed.writer).toContain('真实新正文')
    expect(changed.writer).not.toBe(log)
    expect(() => visualizationRefreshOutput(generatedSchema, generatedWriter, assets + '/wrong')).toThrow()
    expect(() => visualizationRefreshOutput(generatedSchema.replace('visualize-skill.md', 'wrong.md'), generatedWriter, assets))
      .toThrow('exactly its three')
    expect(() => visualizationRefreshOutput(generatedSchema,
      generatedWriter.replace('预算方案 V1更新', `Base directory for this skill: ${assets}/`), assets))
      .toThrow('outside its declared Skill result')
    expect(() => visualizationRefreshOutput(generatedSchema,
      generatedWriter.replace('Base directory for this skill:', 'Wrong Base directory:'), assets)).toThrow('Base directory')
  })

  it('preserves exact expected-input working estimates and all other context fields', async () => {
    const scenario = scenarioByName.get('muse-creation-source-id-recovery')
    if (scenario === undefined) throw new Error('Missing recorded budget owner')
    const log = await readFile(join(scenario.dir, 'writer.expected.jsonl'), 'utf8')
    const cwd = '/' + 'x'.repeat(75)
    const inputs = await workspaceBudgetInputs(scenario, log, cwd)
    const working = deriveWorkingBudgetExpectations(inputs)
    const shadowed = deriveShadowedBudgetExpectations(inputs)
    // Materialize this unit fixture for its cwd and current sidecars. The replay
    // path independently checks the runtime's measured values against these inputs.
    const expected = records(log).map((row, index) => {
      const count = working.get(index) ?? shadowed.get(index)
      if (count === undefined) return row
      const field = working.has(index) ? 'workingContextTokens' : 'shadowedTokenCount'
      return { ...row, data: { ...row.data as JsonObject, [field]: count } }
    })
    const retained = structuredClone(expected)
    const index = expected.findIndex(row => row.type === 'request/context'
      && typeof (row.data as JsonObject).workingContextTokens === 'number')
    const data = expected[index]?.data as JsonObject
    const estimate = data.workingContextTokens
    const limit = data.workingTokenLimit
    if (typeof estimate !== 'number' || typeof limit !== 'number') throw new Error('Missing recorded working estimate')
    const changed = (value: unknown) => expected.map((row, offset) => offset === index ? { ...row, data: value } : row)
    const compare = (actual: JsonObject[]) => workspaceBudgetExpected(scenario, actual, expected, log, cwd)
    await expect(compare(changed({ ...data, workingContextTokens: estimate + 1 }))).rejects.toThrow(/exact working context estimate/)
    await expect(compare(changed({ ...data, workingContextTokens: estimate + 5 }))).rejects.toThrow(/exact working context estimate/)
    expect(await compare(expected)).toEqual(expected)
    expect(expected).toEqual(retained)
    expect(await readFile(join(scenario.dir, 'writer.expected.jsonl'), 'utf8')).toBe(log)
    await expect(compare(changed({ ...data, workingContextTokens: limit }))).rejects.toThrow(/exact working context estimate/)
    await expect(compare(changed({ ...data, workingContextTokens: limit + 1 }))).rejects.toThrow(/exact working context estimate/)
    expect(await compare([])).toEqual(expected)
    await expect(compare(changed({}))).rejects.toThrow(/must report/)
    const changedLimit = changed({ ...data, workingTokenLimit: limit + 1 })
    expect(changedLimit).not.toEqual(await compare(changedLimit))
  })

  it('subtitle overlay workspace expected expands only declared path fields', async () => {
    const template = await readFile(join(snapshotsRoot, 'drama-subtitle-overlay/workspace.expected/editing/review-overlay.srt.decision-report.json'), 'utf8')
    const report = JSON.parse(template) as JsonObject
    report.reason = '{{cwd}}/this-is-business-text'
    report.text = 'Keep the literal {{cwd}} token in ordinary text'
    const cwd = join(tmpdir(), 'declared-overlay-fixture-root')
    const expanded = JSON.parse(expandSubtitleOverlayExpectedReport(JSON.stringify(report), cwd)) as JsonObject
    expect(expanded.plan_path).toBe(join(cwd, 'subtitle-plan.json'))
    expect(expanded.original_srt).toBe(join(cwd, 'original.srt'))
    expect(expanded.resolved_srt).toBe(join(cwd, 'editing', 'review-overlay.srt'))
    expect(expanded.decision_report).toBe(join(cwd, 'editing', 'review-overlay.srt.decision-report.json'))
    expect(expanded.sources).toEqual([
      { shot: 1, path: join(cwd, 'video', '01', 'shot_001.mp4'),
        sha256: '8a084d4e322d0a3217d1e953d27a6a9e7ffb8aca374e69f84f9c46e3234c6ab5' },
      { shot: 2, path: join(cwd, 'video', '01', 'shot_002.mp4'),
        sha256: '14ad6e103e046d598b197655f9be00ff780789867cd43cd6ee54569ca0473ed7' },
    ])
    expect(expanded.reason).toBe(report.reason)
    expect(expanded.text).toBe(report.text)
    expect(() => expandSubtitleOverlayExpectedReport(JSON.stringify({ ...report, plan_path: '/unowned/path' }), cwd))
      .toThrow('expected paths must start with {{cwd}}/')
  })

  it('manuscript delivery oracle expands only owned paths and the independently recorded parent identity', () => {
    const cwd = join(tmpdir(), 'declared-manuscript-fixture-root')
    const baseline = { path: '{{cwd}}/final.md', sha256: 'a'.repeat(64), text: 'Keep literal {{cwd}} and {{session:1}} in manuscript text.', session: '{{session:1}}' }
    const ledger = { version: 1, baselines: [baseline], reviews: {} }
    expect(JSON.parse(expandManuscriptDeliveryLedger(JSON.stringify(ledger), cwd, 'actual-parent'))).toEqual({
      ...ledger, baselines: [{ ...baseline, path: join(cwd, 'final.md'), session: 'actual-parent' }],
    })
    expect(() => expandManuscriptDeliveryLedger(JSON.stringify({ ...ledger, baselines: [{ ...baseline, path: '{{cwd}}/other.md' }] }), cwd, 'actual-parent'))
      .toThrow('filename is not owned')
    expect(() => expandManuscriptDeliveryLedger(JSON.stringify({ ...ledger, baselines: [{ ...baseline, session: '{{session:2}}' }] }), cwd, 'actual-parent'))
      .toThrow('owner must be {{session:1}}')
    expect(() => expandManuscriptDeliveryLedger(JSON.stringify(ledger), cwd, 'actual-parent', 'ptc'))
      .toThrow('filename is not owned')
    const changedHash = { ...ledger, baselines: [{ ...baseline, sha256: 'b'.repeat(64) }] }
    const actual = JSON.parse(expandManuscriptDeliveryLedger(JSON.stringify(ledger), cwd, 'actual-parent'))
    const changedExpected = JSON.parse(expandManuscriptDeliveryLedger(JSON.stringify(changedHash), cwd, 'actual-parent'))
    expect(() => expect(actual).toEqual(changedExpected)).toThrow()
  })

  it('subtitle overlay workspace expected preserves the source oracle and detects changed business fields and extra files', async () => {
    const ownerDir = join(snapshotsRoot, 'drama-subtitle-overlay')
    const original = await captureExpectedWorkspaceSnapshot(join(ownerDir, 'workspace.expected'))
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-overlay-oracle-'))
    try {
      const expectedRoot = await prepareSubtitleOverlayExpectedWorkspace(cwd, ownerDir)
      const expected = await captureExpectedWorkspaceSnapshot(expectedRoot)
      const actualRoot = join(cwd, 'actual')
      await cp(expectedRoot, actualRoot, { recursive: true, verbatimSymlinks: true })
      expect(await captureExpectedWorkspaceSnapshot(actualRoot)).toEqual(expected)
      await writeFile(join(actualRoot, 'unexpected.txt'), 'This extra user-visible file must fail comparison.\n')
      expect(await captureExpectedWorkspaceSnapshot(actualRoot)).not.toEqual(expected)
      await rm(join(actualRoot, 'unexpected.txt'))
      const reportPath = join(actualRoot, 'editing', 'review-overlay.srt.decision-report.json')
      const report = JSON.parse(await readFile(reportPath, 'utf8')) as { decisions: JsonObject[] }
      report.decisions[0]!.reason = 'Changed business evidence must not be normalized away.'
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`)
      expect(await captureExpectedWorkspaceSnapshot(actualRoot)).not.toEqual(expected)
      expect(await captureExpectedWorkspaceSnapshot(join(ownerDir, 'workspace.expected'))).toEqual(original)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('expands subtitle overlay evidence paths through the actual workspace directory', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-overlay-workspace-alias-'))
    try {
      const workspace = join(directory, 'workspace'), alias = join(directory, 'alias')
      await mkdir(workspace)
      await symlink(workspace, alias, process.platform === 'win32' ? 'junction' : 'dir')
      const expectedRoot = await prepareSubtitleOverlayExpectedWorkspace(alias, join(snapshotsRoot, 'drama-subtitle-overlay'))
      const report = JSON.parse(await readFile(join(expectedRoot, 'editing', 'review-overlay.srt.decision-report.json'), 'utf8')) as JsonObject
      expect(report.plan_path).toBe(join(await realpath(workspace), 'subtitle-plan.json'))
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('seeds resumed ASR receipts with a canonical workspace through a directory alias', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-asr-workspace-alias-'))
    try {
      const workspace = join(directory, 'workspace')
      const alias = join(directory, 'alias')
      await mkdir(workspace)
      await symlink(workspace, alias, process.platform === 'win32' ? 'junction' : 'dir')
      await workspaceSetups['muse-asr-purpose']!(alias)
      const receipt = JSON.parse(await readFile(join(alias, 'transcript/jobs/fixture-v1.json'), 'utf8')) as { source: string; mp3: string }
      const canonical = await realpath(workspace)
      expect(receipt.source).toBe(join(canonical, 'source/fixture.mp4'))
      expect(receipt.mp3).toBe(join(canonical, 'transcript/jobs/.71000000-0000-4000-8000-000000000001.wav'))
      expect(receipt.source).not.toBe(join(alias, 'source/fixture.mp4'))
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('writes a separate output oracle without changing the canonical replay input', async () => {
    const owner = scenarios.find(scenario => scenario.name === 'muse-media-download-tool-catalog')
    if (owner === undefined) throw new Error('Missing current-writer media tool fixture')
    const [fixture] = await fixtureSessions(owner)
    if (fixture === undefined) throw new Error('Missing canonical replay input')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-writer-output-'))
    try {
      const canonical = join(dir, sessionFixtureName(0, sessionHeaderVersion(fixture, owner.name)))
      await writeFile(canonical, fixture)
      const header: JsonObject = JSON.parse(fixture.split('\n')[0] ?? '')
      await writeSessionFixtures({ ...owner, dir, manifest: { ...owner.manifest, writerOutput: true } },
        [{ content: fixture, header }], [fixture], contextOf([fixture]))
      expect(await readFile(canonical, 'utf8')).toBe(fixture)
      expect(sessionHeaderVersion(await readFile(join(dir, writerSnapshotName(0)), 'utf8'), 'writer output'))
        .toBe(sessionHeaderVersion(fixture, 'replay input'))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps a refreshed job identity shared across persisted events and rendered results', async () => {
    const owner = scenarios.find(scenario => scenario.name === 'background-confinement-failure')
    if (owner === undefined) throw new Error('Missing background confinement fixture')
    const [fixture] = await fixtureSessions(owner)
    if (fixture === undefined) throw new Error('Missing canonical replay input')
    const jobId = 'bash-0011223344556677'
    const content = fixture.replaceAll('{{id:1}}', jobId)
    const header = headerOf(content)
    const dir = await mkdtemp(join(tmpdir(), 'dsh-writer-job-identity-'))
    try {
      const canonical = join(dir, sessionFixtureName(0, sessionHeaderVersion(fixture, owner.name)))
      await writeFile(canonical, fixture)
      const output = await writeSessionFixtures({ ...owner, dir },
        [{ content, header }], [fixture], contextOf([content]), 'refresh')
      expect(output[0]).toContain('started background job {{id:1}}')
      expect(normalizeSessionSnapshots(output, contextOf(output), { nativeWriterOutput: true }))
        .toEqual(normalizeSessionSnapshots([content], contextOf([content]), { nativeWriterOutput: true }))
      expect(await readFile(canonical, 'utf8')).toBe(fixture)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps retained V3 and latest V4 replay inputs independent of writer output', async () => {
    const owner = scenarios.find(scenario => scenario.name === 'tool-call-turn')
    if (owner === undefined) throw new Error('Missing retained tool-call replay fixture')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-retained-writer-output-'))
    try {
      for (const file of ['session.v3.jsonl', 'session.v4.jsonl']) {
        await copyFile(join(owner.dir, file), join(dir, file))
      }
      const scenario: HeadlessScenario = { ...owner, dir, manifest: { ...owner.manifest, writerOutput: true } }
      const canonicalBefore = await fixtureSessions(scenario)
      const retained = { file: 'session.v3.jsonl', content: await readFile(join(dir, 'session.v3.jsonl'), 'utf8') }
      const current = canonicalBefore[0]
      if (current === undefined) throw new Error('Missing current tool-call replay fixture')
      expect(retained.content).not.toBe(current)
      const header: JsonObject = JSON.parse(current.split('\n')[0] ?? '')
      await writeSessionFixtures(scenario, [{ content: current, header }], [retained.content], contextOf([current]))
      expect(existsSync(join(dir, writerSnapshotName(0)))).toBe(true)
      await assertReplayInputsUnchanged(scenario, canonicalBefore, retained)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('compares the confinement writer and raw log with complete identities across repeated refreshes', async () => {
    const owner = scenarios.find(scenario => scenario.name === 'background-confinement-failure')
    if (owner === undefined) throw new Error('Missing background confinement fixture')
    const [fixture] = await fixtureSessions(owner)
    if (fixture === undefined) throw new Error('Missing canonical confinement input')
    const job = 'bash-aaaaaaaaaaaaaaaa'
    const schemaOwner = scenarioByName.get(owner.manifest.header.toolSchemasSource ?? owner.name)
    if (schemaOwner === undefined) throw new Error('Missing confinement tool-schema sidecar owner')
    const schemas = parseToolSchemasSnapshot(await readFile(join(schemaOwner.dir, 'tool-schemas.expected.json'), 'utf8'))
    const firstTool = schemas.initial[0]
    if (firstTool === null || typeof firstTool !== 'object' || Array.isArray(firstTool)
      || !('description' in firstTool) || typeof firstTool.description !== 'string') throw new Error('Missing confinement tool definition')
    const tools = [{ ...firstTool, description: `${firstTool.description}\nAnonymous user: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa` }, ...schemas.initial.slice(1)]
    const actual = fixture.replaceAll('{{id:1}}', job)
      .replace('"text":"{{system}}"', '"text":"Anonymous user: 99999999-9999-4999-8999-999999999999"')
      .replace('"tools":"{{tools}}"', `"tools":${JSON.stringify(tools)}`)
    expect(actual).not.toContain('{{system}}')
    expect(actual).toContain('Anonymous user: aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-confinement-writer-order-'))
    try {
      const file = sessionFixtureName(0, sessionHeaderVersion(fixture, owner.name))
      const canonical = join(dir, file)
      await writeFile(canonical, fixture)
      const scenario = { ...owner, dir }
      const context = contextOf([actual])
      const header: JsonObject = JSON.parse(actual.split('\n')[0] ?? '')
      const logs = [{ content: actual, header }]
      const output = await writeSessionFixtures(scenario, logs, [fixture], context, 'refresh')
      expect(await readFile(canonical, 'utf8')).toBe(fixture)
      expect(await readFile(join(dir, writerSnapshotName(0)), 'utf8')).toBe(output[0])
      expect(output[0]).toContain('background job {{id:3}}')
      expect(output[0]).toContain('fixture asynchronous confinement refused')
      expect(normalizeSessionSnapshots([actual], context, { nativeWriterOutput: true }))
        .toEqual(normalizeSessionSnapshots(output, contextOf(output), { nativeWriterOutput: true }))
      const refreshed = await writeSessionFixtures(scenario, logs, output, context, 'refresh')
      expect(refreshed).toEqual(output)
      expect(normalizeSessionSnapshots(refreshed, contextOf(refreshed), { nativeWriterOutput: true }))
        .toEqual(normalizeSessionSnapshots([actual], context, { nativeWriterOutput: true }))
      expect(await readFile(canonical, 'utf8')).toBe(fixture)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each(['session.v3.jsonl', 'session.v4.jsonl'])('rejects changed %s replay input beside a writer oracle', async (file) => {
    const owner = scenarios.find(scenario => scenario.name === 'tool-call-turn')
    if (owner === undefined) throw new Error('Missing retained tool-call replay fixture')
    const dir = await mkdtemp(join(tmpdir(), 'dsh-retained-writer-integrity-'))
    try {
      for (const input of ['session.v3.jsonl', 'session.v4.jsonl']) {
        await copyFile(join(owner.dir, input), join(dir, input))
      }
      const scenario: HeadlessScenario = { ...owner, dir, manifest: { ...owner.manifest, writerOutput: true } }
      const canonicalBefore = await fixtureSessions(scenario)
      const retained = { file: 'session.v3.jsonl', content: await readFile(join(dir, 'session.v3.jsonl'), 'utf8') }
      const current = canonicalBefore[0]
      if (current === undefined) throw new Error('Missing current tool-call replay fixture')
      await writeFile(join(dir, writerSnapshotName(0)), current)
      await writeFile(join(dir, file), `${await readFile(join(dir, file), 'utf8')}\n`)
      await expect(assertReplayInputsUnchanged(scenario, canonicalBefore, retained)).rejects.toThrow(
        file === retained.file ? 'retained replay input bytes' : 'historical replay input remains unchanged',
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it.each(['product-subagent-result-diagnostic', 'subagent-acp-diagnostic'])('checks terminal diagnostics before %s completion', async (name) => {
    const content = await readFile(join(snapshotsRoot, name, 'session.v4.jsonl'), 'utf8')
    const assertDiagnostics = name === 'product-subagent-result-diagnostic' ? assertProductSubagentDiagnostics : assertAcpSubagentDiagnostics
    assertDiagnostics(content)
    const events = records(content)
    const settled = (event: JsonObject): boolean => event.type === 'user/message'
      && (event.data as { source?: { kind: string } } | undefined)?.source?.kind === 'subagent-settled'
    const notices = events.filter(settled)
    const reordered = events.filter(event => !settled(event))
    reordered.splice(reordered.findLastIndex(event => event.type === 'assistant/message'), 0, ...[...notices].reverse())
    const reorderedSeqs = new Map(reordered.map((event, index) => [event, index]))
    const reorderedContent = reordered.map((event) => {
      const ranges = event.sourceEventSeqs as (number | [number, number])[] | undefined
      if (ranges === undefined) return JSON.stringify(event)
      const sources = ranges.flatMap(range => typeof range === 'number'
        ? [range] : Array.from({ length: range[1] - range[0] + 1 }, (_, index) => range[0] + index))
      const sourceEventSeqs = sources.map((source) => {
        const original = events[source]
        const seq = original === undefined ? undefined : reorderedSeqs.get(original)
        if (seq === undefined) throw new Error('Missing reordered diagnostic source event')
        return seq
      })
      return JSON.stringify({ ...event, sourceEventSeqs })
    }).join('\n')
    assertDiagnostics(reorderedContent)
    const finalIndex = events.findLastIndex(event => event.type === 'assistant/message')
    const noticeIndex = events.findLastIndex(settled)
    const premature = [...events]
    const [completed] = premature.splice(finalIndex, 1)
    if (completed === undefined) throw new Error('Missing parent diagnostic completion event')
    premature.splice(noticeIndex, 0, completed)
    expect(() => assertDiagnostics(premature.map(event => JSON.stringify(event)).join('\n')))
      .toThrow('child terminal notice precedes parent completion')
    expect(() => assertDiagnostics(events.filter((_, index) => index !== noticeIndex).map(event => JSON.stringify(event)).join('\n')))
      .toThrow('delivered child terminal notices')
    const mismatched = structuredClone(events)
    const firstNotice = notices[0]
    const lastNotice = mismatched[noticeIndex]
    if (firstNotice === undefined || lastNotice === undefined) throw new Error('Missing diagnostic notice fixture')
    const firstSource = firstNotice.data as { source: { senderSessionId: string } }
    const lastSource = lastNotice.data as { source: { senderSessionId: string } }
    lastSource.source.senderSessionId = firstSource.source.senderSessionId
    expect(() => assertDiagnostics(mismatched.map(event => JSON.stringify(event)).join('\n')))
      .toThrow('Missing terminal notice for acknowledged child')
  })

  it.each([
    ['category: limit', 'category: transport'],
    ['ANSWER_SURVIVES_CLEANUP_FAILURE', 'ANSWER_WAS_LOST'],
  ])('rejects changed product diagnostic evidence %s', async (before, after) => {
    const content = await readFile(join(snapshotsRoot, 'product-subagent-result-diagnostic/session.v4.jsonl'), 'utf8')
    expect(() => assertProductSubagentDiagnostics(content.replaceAll(before, after))).toThrow()
  })

  it('rejects an active managed credential store even when the recorded answer claims inactivity', async () => {
    const content = await readFile(join(snapshotsRoot, 'headless-credentials/session.v4.jsonl'), 'utf8')
    assertHeadlessCredentialsInactive(content)
    const changed = content.replace(String.raw`\"status\": \"inactive\"`, String.raw`\"status\": \"schema\"`)
    expect(changed).not.toBe(content)
    expect(() => assertHeadlessCredentialsInactive(changed)).toThrow('headless managed credentials remain inactive')
  })

  it.each(['subagent-agent-preset', 'subagent-no-message-tool'])('rejects premature parent completion in retained %s input', async (name) => {
    const logs = await Promise.all(['session.v4.jsonl', 'session.1.v4.jsonl'].map(async (file) => {
      let content = await readFile(join(snapshotsRoot, name, file), 'utf8')
      if (file === 'session.v4.jsonl') {
        for (const event of records(content)) {
          if (event.type !== 'tool/call') continue
          const data = event.data as { arguments: string }
          const args: JsonObject = JSON.parse(data.arguments)
          delete args.run_in_background
          content = content.replaceAll(JSON.stringify(data.arguments), JSON.stringify(JSON.stringify(args)))
        }
      }
      const header: JsonObject = JSON.parse(content.split('\n')[0] ?? '')
      return { content, header }
    }))
    const assertChild = name === 'subagent-agent-preset' ? assertAsyncChildPreset : assertAsyncChildWithoutMessageTool
    expect(() => assertChild(logs)).toThrow('parent waits for child terminal notice before completion')
  })

  it('tokenizes a refreshed skill path after the session header retained cwd', () => {
    const cwd = String.raw`C:\Users\runner\AppData\Local\Temp\dsh-log-snap-test`
    const log = [
      JSON.stringify({ type: 'session', id: 'test', cwd: '{{cwd}}' }),
      JSON.stringify({ type: 'tool/result', data: { text: `Base directory: ${cwd}\\.dsh\\skills\\muse-script-editing` } }),
      '',
    ].join('\n')

    const output = tokenizeRefreshedFixtureCwd(log, cwd)
    const result = records(output)[1]?.data as { text: string }
    expect(result.text).toContain('{{cwd}}')
    expect(result.text).not.toContain(cwd)
  })

  it('tokenizes a refreshed child role in a primary subdirectory against the primary cwd', () => {
    const cwd = '/private/var/folders/xy/T/dsh-log-snap-child'
    const child = (headerCwd: string) => [
      JSON.stringify({ type: 'session', id: 'child', cwd: headerCwd, parentSession: 'parent' }),
      JSON.stringify({ type: 'user/message', data: { text: `Current working directory: "${cwd}/selected-project".` } }),
      JSON.stringify({ type: 'tool/result', data: { text: `parent ${cwd}/cwd-retarget-proof.json` } }),
      '',
    ].join('\n')

    for (const headerCwd of ['{{cwd}}/selected-project', `${cwd}/selected-project`]) {
      const [header, message, result] = records(tokenizeRefreshedFixtureCwd(child(headerCwd), cwd))
      expect(header?.cwd).toBe('{{cwd}}/selected-project')
      expect((message?.data as { text: string }).text).toBe('Current working directory: "{{cwd}}/selected-project".')
      expect((result?.data as { text: string }).text).toBe('parent {{cwd}}/cwd-retarget-proof.json')
    }
    expect(records(tokenizeRefreshedFixtureCwd(child(`${cwd}-sibling`), cwd))[0]?.cwd).toBe('{{cwd}}')
  })

  it('bootstraps only live recordings with no Session files', () => {
    expect(recordingFixtureNames(['snapshot.yml'], 'record')).toEqual([])
    expect(() => recordingFixtureNames(['snapshot.yml'], 'replay')).toThrow('missing parent')
    expect(() => recordingFixtureNames(['snapshot.yml'], 'refresh')).toThrow('missing parent')
    expect(() => recordingFixtureNames(['session.1.v3.jsonl'], 'record')).toThrow('missing parent')
    expect(() => recordingFixtureNames(['session.bad.jsonl'], 'record')).toThrow('invalid session')
    expect(recordingFixtureNames(['session.v3.jsonl', 'session.v4.jsonl'], 'record'))
      .toEqual(['session.v4.jsonl'])
  })

  it('gives every composition and header class exactly one current-writer pin', () => {
    for (const scenario of scenarios) {
      expect(ownerOf(scenario), `${scenario.name}: composition owner`).toBeDefined()
      expect(supportedHeaderPinFormat(pinOf(scenario).manifest.sessionFormat), `${scenario.name}: current-writer header pin`).toBe(true)
    }
  })

  it('allows retained header pins only for explicit retired-tool recordings within supported formats', () => {
    expect(supportedHeaderPinFormat(undefined)).toBe(true)
    for (const version of [0, SESSION_FORMAT_VERSION]) {
      expect(supportedHeaderPinFormat({ version, coverage: ['retired-tools'] })).toBe(true)
    }
    for (const retained of [
      { version: SESSION_FORMAT_VERSION - 1, coverage: ['adjacent-migration'] },
      { version: SESSION_FORMAT_VERSION, coverage: ['retired-tools', 'adjacent-migration'] },
      { version: SESSION_FORMAT_VERSION + 1, coverage: ['retired-tools'] },
    ] satisfies NonNullable<SnapshotManifest['sessionFormat']>[]) {
      expect(supportedHeaderPinFormat(retained)).toBe(false)
    }
  })

  it('recognizes the supported OS-assigned listener forms', () => {
    expect(listenerPortViolations('accepted.mjs', [
      "server.listen(0, '127.0.0.1')",
      "server.listen({ port: 0, host: '127.0.0.1' })",
      'server.listen({ ...options, port: 0 })',
      'server.listen({ path: socketPath })',
    ].join('\n'))).toEqual([])
    expect(listenerPortViolations('fixed.mjs', 'server.listen(43118)')).toEqual([
      'fixed.mjs:1: listener port 43118 must use listen(0, ...) or listen({ port: 0, ... })',
    ])
    expect(listenerPortViolations('dynamic.mjs', 'server.listen({ port, ...options })')).toEqual([
      'dynamic.mjs:1: listener port { port, ...options } must use listen(0, ...) or listen({ port: 0, ... })',
    ])
    expect(listenerPortViolations('mixed.mjs', 'server.listen({ path, port: 43118 })')).toEqual([
      'mixed.mjs:1: listener port { path, port: 43118 } must use listen(0, ...) or listen({ port: 0, ... })',
    ])
  })

  it('binds scenario HTTP fixtures only to OS-assigned ports', async () => {
    const fixtureNames = (await readdir(snapshotsRoot, { recursive: true })).filter(name => name.endsWith('.mjs'))
    const violations = (await Promise.all(fixtureNames.map(async (fixtureName) => listenerPortViolations(
      fixtureName,
      await readFile(join(snapshotsRoot, fixtureName), 'utf8'),
    )))).flat()
    expect(violations).toEqual([])
  })

  it('stores session-owned inputs with typed redaction and no ACP transcript', async () => {
    for (const scenario of scenarios) {
      const fixtures = await fixtureSessions(scenario)
      expect(redactSessionSnapshotIds(fixtures), `${scenario.name}: identity redaction fixed point`).toEqual(fixtures)
      for (const fixture of fixtures) {
        expect(scrubSystemPrompts(fixture), `${scenario.name}: system prompt stays in a sidecar`).toBe(fixture)
        expect(scrubToolSchemas(fixture), `${scenario.name}: tool schemas stay in a sidecar`).toBe(fixture)
      }
      expect(existsSync(join(scenario.dir, 'input.json')), `${scenario.name}: task comes from session JSONL`).toBe(false)
      expect(existsSync(join(scenario.dir, 'stdout.expected.jsonl')), `${scenario.name}: no ACP transcript`).toBe(false)
    }
  })

  it('keeps packed chunk rows logically equal to their unpacked recording', async () => {
    const packedDir = join(snapshotsRoot, 'packed-chunks')
    const packed = await readFile(join(packedDir, await primaryFixtureFile(packedDir)), 'utf8')
    const [header, ...rows] = records(packed)
    const packedTypes = new Set(['text-chunks', 'reasoning-chunks', 'tool-call-chunks'])
    expect([...new Set(rows.filter(row => packedTypes.has(String(row.type))).map(row => row.type))].sort())
      .toStrictEqual(['reasoning-chunks', 'text-chunks', 'tool-call-chunks'])
    const decoder = releasedV0SessionFormatCodec.createDecoder({ ...header, cwd: '/snapshot' }, 'strict')
    const expanded: SessionFormatEvent[] = []
    const output: SessionFormatMigrationContext = {
      emitEvent: event => { expanded.push(event) },
      emitRun: run => { expanded.push(...run.expand()) },
    }
    let seq = 0
    for (const row of rows) {
      if (packedTypes.has(String(row.type))) {
        const data = row.data as JsonObject
        const values = (row.type === 'tool-call-chunks' ? data.args : data.texts) as unknown[]
        decoder.decodeRow({ ...row, seq0: seq, time0: 0 }, output)
        seq += values.length
      } else {
        decoder.decodeRow({ ...row, seq: seq++, time: 0 }, output)
      }
    }
    decoder.finish(output)
    const unpacked = [header, ...expanded.map(({ seq: _seq, time: _time, ...event }) => event)]
      .map(row => JSON.stringify(row)).join('\n') + '\n'
    const context = contextOf([packed])
    expect(normalizeSessionSnapshots([packed], context)).toEqual(normalizeSessionSnapshots([unpacked], context))
  })

  it('replays original inbox mentions before normalized user messages', () => {
    const message = (text: string) => ({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
    const original = 'Use @[Research](dsh-session:InJlZmVyZW5jZS1zb3VyY2Ui)'
    const log = [
      { type: 'agent/inbox/spliced', data: { inserted: [message(original)] } },
      { type: 'user/message', data: message('Use @Research') },
    ].map(record => JSON.stringify(record)).join('\n')
    expect(taskFromSession(log)).toBe(original)
    expect(taskFromSession(JSON.stringify({ type: 'user/message', data: message('legacy task') }))).toBe('legacy task')
  })

  it('reconstructs reasoning stderr across packed output boundaries', () => {
    const log = [
      { type: 'turn/start', data: { turn: 1 } },
      { type: 'reasoning-chunks', data: { texts: ['first', ''] } },
      { type: 'text-chunks', data: { texts: ['text'] } },
      { type: 'reasoning-chunks', data: { texts: ['second'] } },
      { type: 'tool-call-chunks', data: { args: ['{}'] } },
      { type: 'reasoning-chunks', data: { texts: ['third\n'] } },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ].map(record => JSON.stringify(record)).join('\n')

    expect(stderrFromSession(log)).toBe([
      'dsh: reasoning:',
      'first',
      'dsh: reasoning:',
      'second',
      'dsh: reasoning:',
      'third',
      '',
    ].join('\n'))
  })

  it.each(['assistant/message', 'assistant/attempt'] as const)(
    'reconstructs reasoning stderr from embedded current %s streams',
    (eventType) => {
      const log = [
        { type: 'turn/start', data: { turn: 1 } },
        {
          type: eventType,
          data: {
            stream: [
              { type: 'chunk', chunk: { type: 'block-start', index: 0, blockType: 'reasoning' } },
              { type: 'reasoning-chunks', texts: ['first', ' thought'] },
              { type: 'chunk', chunk: { type: 'block-start', index: 1, blockType: 'text' } },
            ],
          },
        },
        { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
      ].map(record => JSON.stringify(record)).join('\n')

      expect(stderrFromSession(log)).toBe('dsh: reasoning:\nfirst thought\n')
    },
  )

  it('closes reasoning between embedded Assistant settlements', () => {
    const log = [
      { type: 'turn/start', data: { turn: 1 } },
      {
        type: 'assistant/attempt',
        data: { stream: [{ type: 'reasoning-chunks', texts: ['first', ' thought'] }] },
      },
      {
        type: 'assistant/message',
        data: {
          stream: [
            { type: 'chunk', chunk: { type: 'reasoning-delta', index: 0, text: 'second' } },
            { type: 'chunk', chunk: { type: 'finish', reason: { kind: 'stop' } } },
          ],
        },
      },
      { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    ].map(record => JSON.stringify(record)).join('\n')

    expect(stderrFromSession(log)).toBe('dsh: reasoning:\nfirst thought\ndsh: reasoning:\nsecond\n')
  })

  it.each([10, 20])('assigns sibling roles by catalog order when the first child timestamp is %i', async (firstCreatedAt) => {
    const cwd = await mkdtemp(join(tmpdir(), 'dsh-headless-catalog-order-'))
    try {
      const logs = [
        [
          { type: 'session', version: SESSION_FORMAT_VERSION, id: 'parent', createdAt: 1 },
          { type: 'subagent/catalog', data: { childId: 'child-z' } },
          { type: 'subagent/catalog', data: { childId: 'child-a' } },
        ],
        [{ type: 'session', version: SESSION_FORMAT_VERSION, id: 'child-z', createdAt: firstCreatedAt, parentSession: 'parent' }],
        [{ type: 'session', version: SESSION_FORMAT_VERSION, id: 'child-a', createdAt: 10, parentSession: 'parent' }],
      ].map(rows => rows.map(row => JSON.stringify(row)).join('\n') + '\n')
      for (const content of logs) {
        const directory = join(cwd, '.dsh', 'sessions', String(headerOf(content).id))
        await mkdir(directory, { recursive: true })
        await writeFile(join(directory, `session.v${SESSION_FORMAT_VERSION}.jsonl`), content)
      }
      const actual = await persistedSessions(cwd)
      expect(actual.map(log => log.header.id)).toEqual(['parent', 'child-z', 'child-a'])
      expect(actual.map(log => log.content)).toEqual(logs)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })

  it('writes header sidecars without replacing a retained Session generation', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'dsh-headless-sidecars-'))
    try {
      const scenario: HeadlessScenario = {
        name: 'retained-pin',
        dir: directory,
        manifest: {
          version: 1,
          scenario: 'retained-pin',
          profile: 'headless',
          composition: 'default',
          recording: 'live',
          header: { class: 'default', pin: true },
          sessionFormat: { version: 1, coverage: ['adjacent-migration'] },
        },
      }
      const header = {
        type: 'session', version: SESSION_FORMAT_VERSION, id: 'sidecar-session', createdAt: 1,
        cwd: '/tmp/sidecar-session', isSeeded: false, delegationDepth: 0,
      }
      const content = [
        header,
        { type: 'turn/start', seq: 0, time: 2, data: { turn: 1 } },
        { type: 'step/start', seq: 1, time: 2, data: { turn: 1, step: 1 } },
        { type: 'system/message', seq: 2, time: 3, data: {
          turn: 1, step: 1,
          message: { role: 'system', content: [{ type: 'text', text: 'fresh system prompt' }],
            source: { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt' }, id: 'fresh-msg' },
        }, surfaceOp: 'append' },
        {
          type: 'request/header',
          seq: 3,
          time: 4,
          data: {
            header: {
              config: { provider: 'test', model: 'test' },
              tools: [{ name: 'fresh_tool', description: 'fresh schema', parameters: {} }],
            },
            reason: 'initial',
          },
        },
      ].map(record => JSON.stringify(record)).join('\n')
      const retained = '{"type":"session","version":1}\n'
      await writeFile(join(directory, 'session.v1.jsonl'), retained)

      await writeHeaderSidecars(
        scenario,
        [{ content, header }],
        { sessionIds: ['sidecar-session'], cwd: '/tmp/sidecar-session' },
      )

      expect(await readFile(join(directory, 'system-prompt.expected.md'), 'utf8'))
        .toBe('fresh system prompt\n')
      expect(await readFile(join(directory, 'tool-schemas.expected.json'), 'utf8'))
        .toContain('"name": "fresh_tool"')
      expect(await readFile(join(directory, 'session.v1.jsonl'), 'utf8')).toBe(retained)
      expect(sessionFixtureNames(await readdir(directory))).toEqual(['session.v1.jsonl'])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it('session-reference-spill validates captured generations before adapting its fresh source expectation', async () => {
    const fixture = await readFile(join(snapshotsRoot, 'session-reference-spill/session.v3.jsonl'), 'utf8')
    const recordedVersion = sessionHeaderVersion(fixture, 'session-reference-spill fixture')
    expect(recordedVersion).toBe(3)
    const normalized = normalizeSessionSnapshots([fixture], contextOf([fixture]))[0]!
    const actual = records(normalized)
    spillReferenceSource(actual, 'fresh source').capturedFormatVersion = SESSION_FORMAT_VERSION

    expect(sessionReferenceSpillExpected(actual, normalized, recordedVersion)).toEqual(actual)
    expect(() => sessionReferenceSpillExpected(records(normalized), normalized, recordedVersion))
      .toThrow('fresh reference-source generation')
    expect(() => sessionReferenceSpillExpected(actual, normalized, SESSION_FORMAT_VERSION))
      .toThrow('recorded reference-source generation')
    expect(spillReferenceSource(records(normalized), 'unchanged fixture').capturedFormatVersion).toBe(3)
    expect(await readFile(join(snapshotsRoot, 'session-reference-spill/session.v3.jsonl'), 'utf8')).toBe(fixture)
  })

  it('rejects a native writer that still emits the recorded tool-result wrapper', async () => {
    const fixture = await readFile(join(snapshotsRoot, 'tool-call-turn/session.v3.jsonl'), 'utf8')
    const unconverted = records(fixture)
    unconverted[0]!.version = SESSION_FORMAT_VERSION
    expect(() => verifyToolResultWriterParity(fixture, unconverted.map(row => JSON.stringify(row)).join('\n')))
      .toThrow('native tool-result messages match migration output')
  })

  // Record header owners before their dependents so a new composition has a readable pin.
  const ordered = mode === 'record'
    ? [...scenarios].sort((left, right) => Number(right.manifest.header.pin === true) - Number(left.manifest.header.pin === true))
    : scenarios
  const runs = ordered.flatMap((scenario): { scenario: HeadlessScenario; retainedToolInput?: string }[] => [
    { scenario },
    // This comparison retains its own V3 input even after the ordinary scenario records a newer generation.
    ...mode === 'replay' && scenario.name === 'tool-call-turn'
      ? [{ scenario, retainedToolInput: 'session.v3.jsonl' }] : [],
  ])
  for (const { scenario, retainedToolInput } of runs) {
    const skipped = scenario.manifest.platform === 'posix' && process.platform === 'win32'
      || scenario.manifest.platform === 'pwsh' && !hasPwsh
      // A read-only directory does not deny root, so the recorded refusal cannot replay.
      || scenario.manifest.workspace?.setup === 'readonly-patch-directory' && process.getuid?.() === 0
      || mode === 'record' && scenario.manifest.recording === 'authored'
      || mode === 'record' && scenario.manifest.sessionFormat !== undefined
      || mode === 'record' && scenario.manifest.writerOutput === true
    const scenarioTest = skipped ? it.skip : mode === 'replay' ? it.concurrent : it
    const inputLabel = retainedToolInput === undefined ? '' : ' from retained V3 input'
    scenarioTest(`${mode}s ${scenario.name}${inputLabel} through dsh --profile headless`, async ({ task: testTask }) => {
      let fixtureFiles = retainedToolInput === undefined
        ? recordingFixtureNames(await readdir(scenario.dir), mode) : [retainedToolInput]
      let fixtures = await fixtureSessions(scenario, fixtureFiles)
      const canonicalBefore = await fixtureSessions(scenario)
      const primaryFixture = fixtures[0]
      const task = (primaryFixture === undefined ? undefined : taskFromSession(primaryFixture))
        ?? scenario.manifest.input?.task
      if (task === undefined) throw new Error(`${scenario.name}: no accepted or exceptional task input`)
      const pin = pinOf(scenario)
      const ignoredWorkspaceEntries = scenario.manifest.workspace?.setup === 'git-worktree'
        ? [...RUNTIME_WORKSPACE_ENTRIES.filter(entry => entry !== '.agents'), '.git'] : RUNTIME_WORKSPACE_ENTRIES
      let model: { provider: string; model: string } | undefined
      if (primaryFixture !== undefined) {
        try {
          model = modelFromSession(primaryFixture)
        } catch {
          model = modelFromSession(await readFile(join(pin.dir, await primaryFixtureFile(pin.dir)), 'utf8'))
        }
      }
      const composition = ownerOf(scenario)
      const baseComposition = compositionOwners.get('default')
      if (baseComposition === undefined) throw new Error('headless corpus has no default composition')
      const replaying = mode !== 'record'
      const compositionPatch = join(composition.dir, replaying ? 'cordis.snapshot.yml' : 'cordis.yml')
      const patchSources = [
        join(baseComposition.dir, 'cordis.yml'),
        ...composition === baseComposition && !replaying ? [] : [compositionPatch],
        ...model === undefined ? [] : [join(baseComposition.dir, 'model.cordis.yml')],
        ...existsSync(join(scenario.dir, 'runtime.cordis.yml')) ? [join(scenario.dir, 'runtime.cordis.yml')] : [],
      ]
      const patchRoot = '.snapshot-patches'
      const patches = patchSources.map((source, index) => join(patchRoot, `${String(index)}-${basename(source)}`))
      // `test:snapshot:built` prepares this directory; MUSE_MAIN_DEEP_VIEW_PACKAGE names another unpacked artifact.
      const preparedDeepView = join(repoRoot, '.artifacts/snapshot-deep-view/package')
      const deepViewPackage = scenario.name !== 'muse-session-views' ? undefined
        : process.env.MUSE_MAIN_DEEP_VIEW_PACKAGE || (existsSync(join(preparedDeepView, 'package.json')) ? preparedDeepView : undefined)
      if (scenario.name === 'muse-session-views' && !deepViewPackage) {
        throw new Error('muse-session-views requires the reviewed unpacked Deep View artifact from scripts/prepare-deep-view-snapshot.mjs or MUSE_MAIN_DEEP_VIEW_PACKAGE; see its README.md')
      }
      const deepViewPatch = deepViewPackage === undefined ? undefined : join(patchRoot, 'deep-view.package.yml')
      if (deepViewPatch !== undefined) patches.push(deepViewPatch)

      let actualLogs: SessionLog[] = []
      let initialWorkspace: WorkspaceSnapshotEntry[] | undefined
      let finalWorkspace: WorkspaceSnapshotEntry[] | undefined
      let expectedWorkspaceRoot: string | undefined
      let preparedExpectedWorkspace: WorkspaceSnapshotEntry[] | undefined
      let visualSpeechHash: string | undefined
      let capabilityOcrHash: string | undefined
      let generatedCwd: string | undefined
      let allocatedCwd: string | undefined
      let visualizationAssets: string | undefined
      const spillRoot = await mkdtemp(join(tmpdir(), 'acp-snap-spill-'))
      const visualizationLayoutReceipt = join(spillRoot, 'visualization-layout.json')
      const fixturePath = join(scenario.dir, fixtureFiles[0] ?? sessionFixtureName(0, SESSION_FORMAT_VERSION))
      const locatorRoot = snapshotSpillRoot(fixturePath)
      const mcpDemo = scenario.name === 'plugin-manager-mcp' || scenario.name === 'mcp-template-error'
        ? await startHttpMcpFixture({ rejectToolCalls: scenario.name === 'mcp-template-error' }) : undefined
      let result: Awaited<ReturnType<typeof runLoaderSmoke>>
      try {
        result = await runLoaderSmoke({
          label: `${scenario.name} headless snapshot`,
          ...(scenario.name === 'provider-cwd' ? {} : { processTimeoutMs: loaderSmokeProcessTimeout(testTask.timeout) }),
          tempDirPrefix: 'dsh-log-snap-',
          ...(fixedBudgetWorkspaceScenarios.has(scenario.name) ? await fixedBudgetWorkspaceOptions() : {}),
          ...(scenario.manifest.workspace?.parent === 'outside-temp' ? { tempDirParent: outsideTempWorkspaceParent() } : {}),
          binScript: dshBin,
          sourceImport: 'tsx/esm',
          configPath: join(baseComposition.dir, 'cordis.yml'),
          binArgs: [
            '--profile', 'headless',
            ...patches.flatMap(file => ['--patch', file]),
            task,
          ],
          tsconfigPath,
          expectedExitCode: primaryFixture === undefined
            || turnReasonFromSession(primaryFixture)?.kind === 'completed'
            || turnReasonFromSession(primaryFixture) === undefined && scenario.manifest.input?.task !== undefined
            ? 0
            : 1,
          env: {
            ...(replaying ? REPLAY_CREDENTIAL_ENV : {}),
            DSH_SNAPSHOT: replaying ? 'replay' : 'record',
            ...(model === undefined ? {} : {
              DSH_SNAPSHOT_PROVIDER: model.provider,
              DSH_SNAPSHOT_MODEL: model.model,
            }),
            DSH_SNAPSHOT_SPILL_ROOT: spillRoot,
            DSH_SNAPSHOT_SPILL_LOCATOR_ROOT: locatorRoot,
            DSH_SNAPSHOT_FILE: fixturePath,
            ...(replaying && fixtureFiles.length > 1
              ? { DSH_SNAPSHOT_CHILD_FILES: fixtureFiles.slice(1).map(file => join(scenario.dir, file)).join(delimiter) }
              : {}),
            ...(replaying && scenario.manifest.replay?.override === true
              ? { DSH_SNAPSHOT_OVERRIDE: join(scenario.dir, 'replay.override.json') }
              : {}),
            ...(scenario.manifest.permission === undefined
              ? {}
              : { DSH_PERMISSION_MODE: scenario.manifest.permission }),
            ...scenario.manifest.environment,
            ...scenario.name === 'muse-visualize' ? { DSH_VISUALIZE_FIXTURE_LAYOUT: visualizationLayoutReceipt } : {},
            ...(scenario.name === 'subagent-acp-diagnostic' ? {
              DSH_ACP_DIAGNOSTIC_SERVER: join(repoRoot, 'packages/subagent/subagent-acp/tests/mock-acp-server.ts'),
            } : {}),
            ...(scenario.name === 'mcp-resources' || scenario.name === 'mcp-resources-ptc' ? {
              DSH_MCP_RESOURCES_FIXTURE: join(repoRoot, 'packages/mcp/mcp-client/tests/fixtures/resources-server.ts'),
            } : {}),
            NODE_OPTIONS: [process.env.NODE_OPTIONS, '--disable-warning=ExperimentalWarning'].filter(Boolean).join(' '),
            DSH_TELEMETRY_DISABLED: '1',
            ...(mcpDemo === undefined ? {} : { DSH_MCP_DEMO_URL: mcpDemo.url }),
          },
          prepare: async (cwd) => {
            allocatedCwd = cwd
            generatedCwd = await realpath(cwd)
            if (scenario.manifest.workspace?.parent === 'outside-temp') assertWorkspaceOutsideTemp(cwd)
            await mkdir(join(cwd, patchRoot), { recursive: true })
            patchSources.forEach((source, index) => {
              materializeProfilePatch(source, cwd, 'headless', join(cwd, patchRoot), index)
            })
            if (deepViewPackage !== undefined && deepViewPatch !== undefined) {
              const profileModules = join(cwd, '.dsh/profiles/headless/node_modules')
              await mkdir(profileModules, { recursive: true })
              await symlink(await realpath(deepViewPackage), join(profileModules, 'deep-view'), process.platform === 'win32' ? 'junction' : 'dir')
              await writeFile(join(cwd, deepViewPatch), JSON.stringify([{ insert: [{ id: 'snapshot-deep-view', name: 'deep-view' }] }]))
            }
            if (scenario.name === 'plugin-manager-mcp') {
              const profileDir = join(cwd, '.dsh/profiles/headless')
              await mkdir(profileDir, { recursive: true })
              await copyFile(join(scenario.dir, 'profile.patch.yml'), join(profileDir, 'cordis.patch.yml'))
            }
            expectedWorkspaceRoot = (await seedWorkspace(scenario, cwd)).expectedRoot
            initialWorkspace = await captureWorkspaceSnapshot(cwd, {
              ignoredRootEntries: ignoredWorkspaceEntries,
            })
          },
          inspect: async (cwd) => {
            if (scenario.name === 'muse-visualize') {
              visualizationAssets = await readVisualizationAssets(visualizationLayoutReceipt, await realpath(cwd))
            }
            actualLogs = await persistedSessions(cwd)
            if (scenario.name === 'muse-shot-huanchang-video') {
              const report = JSON.parse(await readFile(join(cwd, 'shot_reviews', '01', 'review.json'), 'utf8')) as JsonObject
              expect(report).toMatchObject({ method: 'compile', review_mode: 'advisory', ok: true,
                duration_budget: { source: 'session', max_submit_seconds: 30,
                  selection: { model_id: 'doubao-seedance-2.5', platform_id: 'FZ_HUAN_CHANG', standard_id: 93,
                    resolution: '480p', max_duration_seconds: 30, revision: 1 } },
                summary: { packages: 1, content_seconds: 20, failures: 0 },
                packages: [{ content_seconds: 20, submit_seconds: 21, natural_hold_seconds: 1 }],
              })
              expect(await readFile(join(cwd, 'shot_reviews', '01', 'shot_script.txt')))
                .toEqual(await readFile(join(scenario.dir, 'workspace', 'shots.txt')))
              const events = parseSessionLog(actualLogs[0]!.content)
              expect(events.filter(event => event.type === 'jubian/video-selection')).toHaveLength(1)
              const toolResults = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(toolResults).toHaveLength(1)
              expect(toolResults[0]?.isError).toBe(false)
              expectedWorkspaceRoot = await prepareHuanchangExpectedWorkspace(await realpath(cwd), scenario.dir)
            }
            if (scenario.name === 'headless-credentials') assertHeadlessCredentialsInactive(actualLogs[0]!.content)
            if (scenario.name === 'subagent-child-question-rejection') assertAsyncChildQuestion(actualLogs)
            if (scenario.name === 'subagent-agent-preset') assertAsyncChildPreset(actualLogs)
            if (scenario.name === 'subagent-no-message-tool') {
              assertAsyncChildWithoutMessageTool(actualLogs)
              expect(existsSync(join(cwd, 'filtered-write.txt'))).toBe(false)
            }
            if (scenario.name === 'product-subagent-result-diagnostic') assertProductSubagentDiagnostics(actualLogs[0]!.content)
            if (scenario.name === 'subagent-acp-diagnostic') assertAcpSubagentDiagnostics(actualLogs[0]!.content)
            if (scenario.name === 'subagent-max-tokens-partial' || scenario.name === 'subagent-tool-filter') {
              assertAsyncChildOutcome(actualLogs, scenario.name === 'subagent-max-tokens-partial' ? 'partial' : 'filtered')
              if (scenario.name === 'subagent-tool-filter') expect(existsSync(join(cwd, 'filtered-write.txt'))).toBe(false)
            }
            if (scenario.name === 'muse-subtitle-text-review') {
              const source = await readFile(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-draft-build/SKILL.md'), 'utf8')
              assertSubtitleReviewSkill(actualLogs[0]!.content, source, join(await realpath(cwd), '.dsh/skills/tweet-drama-draft-build'))
            }
            if (scenario.name === 'muse-core-display-source-lines') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual(['skill', 'bash'])
              expect(JSON.parse(calls[0]!.arguments)).toEqual({ name: 'tweet-drama-core' })
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results.map(message => message.toolCallId)).toEqual(calls.map(call => call.callId))
              expect(results.every(message => message.isError === false)).toBe(true)
              const skill = results[0]?.content.find(block => block.type === 'text')
              const output = results[1]?.content.find(block => block.type === 'text')
              if (skill?.type !== 'text' || output?.type !== 'text') throw new Error('Missing real Core Skill or CLI result')
              const core = join(await realpath(cwd), '.dsh/skills/tweet-drama-core')
              expect(skill.text).toContain(`Base directory for this skill: ${core}`)
              const packagedSkill = await readFile(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-core/SKILL.md'), 'utf8')
              expect(skill.text).toContain(packagedSkill.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim())
              const bash = JSON.parse(calls[1]!.arguments) as { command: string }
              expect(bash.command).toContain(`core = Path('${core}')`)
              expect(await readFile(join(core, 'scripts/episode_coverage.py')))
                .toEqual(await readFile(join(repoRoot, 'packages/drama/skills/skills/tweet-drama-core/scripts/episode_coverage.py')))
              expect(output.text.startsWith('DISPLAY_SOURCE_EVIDENCE '), output.text).toBe(true)
              const evidenceText = output.text.trim().slice('DISPLAY_SOURCE_EVIDENCE '.length)
              const evidence = JSON.parse(evidenceText)
              expect(evidence).toMatchObject({ check: 'display_source_lines', projects: {
                positive: { exit_codes: [0, 0, 0, 0], audit: 'passed', accept: 'passed', gate: 'passed',
                  pending_lines: [], changed_os_to_vo_gate: 'blocked', receipt_binds_source_map_shot_manifest: true },
                negative: { exit_codes: [1, 1, 1, 1], audit: 'pending', accept: 'blocked', gate: 'blocked',
                  pending_lines: [6, 7, 8, 9, 11, 12], acceptance_absent: true },
              } })
              expect(evidence.projects.positive.source_lines.map((row: JsonObject) => row.kind))
                .toEqual(['scene', 'scene', 'action', 'state', 'action', 'scene', 'action', 'state', 'os', 'vo', 'action'])
              expect(evidence.projects.negative.source_lines[4]).toMatchObject({ source_line: 5, kind: 'scene' })
              expect(evidence.projects.negative.source_lines[5]).toMatchObject({ source_line: 6, kind: null, reason: expect.any(String) })
              for (const name of ['positive', 'negative']) {
                for (const file of ['episodes/03.txt', 'episodes/manifest.json', 'shots/EP03-9x16.md']) {
                  expect(await readFile(join(cwd, name, file))).toEqual(await readFile(join(scenario.dir, 'workspace', name, file)))
                }
                expect(existsSync(join(cwd, name, 'shots_and_matches/ep03-coverage-acceptance.json'))).toBe(false)
              }
              const final = events.findLast(event => event.type === 'assistant/message')
              if (final?.type !== 'assistant/message') throw new Error('Missing model observation of complete CLI evidence')
              expect(final.data.message.content).toEqual([{ type: 'text', text: `OBSERVED ${evidenceText}` }])
              expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
            }
            if (videoObservationOwners.has(scenario.name)) await assertVideoObservationReportArtifacts(actualLogs.map(log => log.content))
            if (scenario.name === 'muse-video-novel-ocr-capability') {
              const expectedHash = await expectedCapabilityOcrHash(cwd)
              capabilityOcrHash = expectedHash
              capabilityOcrRecords(actualLogs[0]!.content, expectedHash, true)
              const tampered = capabilityOcrRecords(actualLogs[0]!.content, '0'.repeat(64), false)
                .map(row => JSON.stringify(row)).join('\n')
              expect(() => capabilityOcrRecords(tampered, expectedHash, true))
                .toThrow('OCR digest differs from independently constructed report bytes')
              const original = actualLogs[0]!.content
              for (const target of ['report', 'metadata', 'body-metadata']) {
                const changed = original.split('\n').filter(Boolean).map(line => {
                  const row = JSON.parse(line)
                  if (row.type !== 'tool/result' || row.data?.message?.toolCallId !== 'call_ocr') return line
                  if (target === 'report') {
                    const block = row.data.message.content[0]
                    const report = JSON.parse(block.text)
                    report.raw_json_sha256 = '0'.repeat(64)
                    block.text = JSON.stringify(report)
                  } else if (target === 'metadata') row.data.meta.rawJsonSha256 = '0'.repeat(64)
                  else row.data.meta.__dsh_tool_body_meta_v1.rawJsonSha256 = '0'.repeat(64)
                  return JSON.stringify(row)
                }).join('\n')
                expect(() => capabilityOcrRecords(changed, expectedHash, true))
                  .toThrow('OCR result and metadata identity or digest mismatch')
              }
            }
            if (scenario.name === 'drama-subtitle-visual-review') {
              const expectedHash = await expectedVisualSpeechHash(cwd, scenario.dir)
              visualSpeechHash = expectedHash
              visualSpeechRecords(actualLogs[0]!.content, expectedHash, true)
              const tampered = visualSpeechRecords(actualLogs[0]!.content, '0'.repeat(64), false)
                .map(row => JSON.stringify(row)).join('\n')
              expect(() => visualSpeechRecords(tampered, expectedHash, true))
                .toThrow('Speech evidence digest differs from independently derived inputs')
            }
            if (scenario.name === 'empty-response-retry-current') {
              const events = parseSessionLog(actualLogs[0]!.content)
              expect(events.filter(event => event.type === 'assistant/attempt' || event.type === 'llm/retry'
                || event.type === 'llm/retry-started' || event.type === 'assistant/message')
                .map(event => event.type)).toEqual([
                'assistant/attempt', 'llm/retry', 'llm/retry-started', 'assistant/message',
              ])
            }
            if (retainedToolInput !== undefined && primaryFixture !== undefined) {
              verifyToolResultWriterParity(primaryFixture, actualLogs[0]!.content)
            }
            if (scenario.name === 'plugin-manager-mcp' && mcpDemo !== undefined) {
              const log = actualLogs[0]!.content
              expect(log).toContain('mcp__demo__ping')
              expect(log).toContain('pong')
              expect(mcpDemo.calls).toEqual(['ping'])
              const saved = await readFile(join(cwd, '.dsh/profiles/headless/cordis.patch.yml'), 'utf8')
              expect(saved).toContain('id: demo')
              expect(saved).toContain('disabled: false')
            }
            if (scenario.name === 'muse-resident-question' || scenario.name === 'muse-resident-view') {
              verifyResidentUiReplay(parseSessionLog(actualLogs[0]!.content), scenario.name === 'muse-resident-question' ? 'ask_user' : 'show_view')
            }
            if (scenario.name === 'muse-resident-question') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const initial = events.find(event => event.type === 'request/header')
              if (initial?.type !== 'request/header') throw Error('Missing initial tool definitions')
              const names = initial.data.header.tools?.map(tool => tool.name) ?? []
              expect(names.filter(name => name === 'ask_user')).toHaveLength(1)
              expect(names).not.toContain('ask_user_question')
              expect(names).not.toContain('video_inspect')
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
              expect(calls).toEqual(['ask_user'])
              const result = events.find(event => event.type === 'tool/result')
              expect(result?.data.message.isError).toBe(false)
              expect(JSON.stringify(result?.data.message.content)).toContain('The card is on screen')
            }
            if (scenario.name === 'muse-media-tools' || scenario.name === 'muse-media-import-safe-filename') {
              expectedWorkspaceRoot = await prepareCompanyMediaExpectedWorkspace(cwd, scenario.dir,
                scenario.name === 'muse-media-tools' ? 'fixture.mp4' : 'video (1).mp4')
            }
            if (scenario.name === 'muse-video-review-lifecycle') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results).toHaveLength(9)
              expect(results.every(result => !result.isError)).toBe(true)
              const reports = results.map(result => {
                const text = result.content.find(block => block.type === 'text')
                if (text?.type !== 'text') throw Error('Missing lifecycle result')
                return text.text
              })
              const closed = JSON.parse(reports[2]!) as {
                follow_up: { status: string }; complete: boolean; pending: number; recorded: number; next: string
              }
              expect(closed).toMatchObject({ follow_up: { status: 'closed' }, complete: false, pending: 3, recorded: 2, next: 'closed' })
              expect(JSON.parse(reports[4]!)).toMatchObject({ follow_up: { status: 'closed' }, pending: 3, recorded: 2 })
              for (const index of [6, 7, 8]) {
                expect(JSON.parse(reports[index]!)).toMatchObject({ follow_up: { status: 'active' }, pending: 3, recorded: 2 })
              }
              const continued = JSON.parse(reports[8]!) as { frames: { id: string }[] }
              expect(continued.frames.map(frame => frame.id)).toEqual(['F00003', 'F00004'])
              const changes = events.flatMap(event => event.type === 'video/review' && event.data.kind === 'update'
                && event.data.follow_up !== undefined ? [event.data.follow_up.status] : [])
              expect(changes.filter((status, index) => status !== changes[index - 1])).toEqual(['closed', 'active'])
              expect(events.some(event => event.type === 'deliverables/presented')).toBe(true)
            }
            if (scenario.name === 'muse-source-character-observation') {
              expectedWorkspaceRoot = await prepareCharacterObservationWorkspace(cwd, scenario.dir, actualLogs[0]!.content)
            }
            if (scenario.name === 'muse-video-observation') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results.map(result => result.isError)).toEqual([false, false, false, false, false, false, false, false, false, false, false, false])
              const firstDelivery = events.findIndex(event => event.type === 'deliverables/presented')
              const observationsBeforeDelivery = events.slice(0, firstDelivery)
                .flatMap(event => event.type !== 'video/review' ? []
                  : event.data.kind === 'start' ? event.data.review.frames : event.data.frames)
                .filter(frame => frame.observation !== undefined)
              expect(firstDelivery).toBeGreaterThan(0)
              expect(observationsBeforeDelivery).toHaveLength(0)
              expect(results.flatMap(result => result.content).filter(block => block.type === 'image')).toHaveLength(7)
              expect(events.some(event => event.type === 'deliverables/presented')).toBe(true)
              const started = events.find(event => event.type === 'video/review' && event.data.kind === 'start')
              if (started?.type !== 'video/review' || started.data.kind !== 'start') throw Error('Missing video observation start')
              const template = await readFile(join(scenario.dir, 'report.expected.json'), 'utf8')
              const expected = JSON.parse(template.replaceAll('{{id:1}}', started.data.review.id)) as { path: string }
              expected.path = await realpath(join(cwd, 'fixture.mp4'))
              const finalText = results[6]?.content.find(block => block.type === 'text')
              if (finalText?.type !== 'text') throw Error('Missing completed observation report')
              const report = JSON.parse(finalText.text) as { observation_report: string }
              const saved = await readFile(report.observation_report, 'utf8')
              expect(JSON.parse(saved)).toEqual(expected)
              const timelineText = results[8]?.content.find(block => block.type === 'text')
              if (timelineText?.type !== 'text') throw Error('Missing source timeline')
              const { source_timeline: timeline } = JSON.parse(timelineText.text) as { source_timeline: {
                semantic_assessment: string; scope: { full_episode: boolean }; windows: { frames: object[]; event_notes: object[];
                  speech_segment_ids: string[] }[]; speech: { segments: object[]; continuous_speech_candidates: object[] }
              } }
              expect(timeline.semantic_assessment).toBe('not_performed')
              expect(timeline.scope.full_episode).toBe(true)
              expect(timeline.windows.flatMap(window => window.frames)).toHaveLength(5)
              expect(timeline.windows[0]?.event_notes).toHaveLength(1)
              expect(timeline.windows[0]?.speech_segment_ids).toEqual(['S00001', 'S00002'])
              expect(timeline.speech.continuous_speech_candidates).toHaveLength(1)
              const comparisonText = results[9]?.content.find(block => block.type === 'text')
              if (comparisonText?.type !== 'text') throw Error('Missing saved-draft comparison')
              const { comparison } = JSON.parse(comparisonText.text) as { comparison: {
                advisory: boolean; semantic_assessment: string; observations: object[]; draft: { numbered_text: string };
                event_groups: { evidence_current: boolean; speech_segment_ids: string[];
                  evidence: { frame_id: string; visible: string }[] }[];
                speech: { segments: object[]; continuous_speech_candidates: object[] }
              } }
              expect(comparison.advisory).toBe(true)
              expect(comparison.semantic_assessment).toBe('not_performed')
              expect(comparison.observations).toHaveLength(5)
              expect(comparison.event_groups).toHaveLength(1)
              expect(comparison.event_groups[0]?.evidence_current).toBe(true)
              expect(comparison.event_groups[0]?.speech_segment_ids).toEqual(['S00001', 'S00002'])
              expect(comparison.event_groups[0]?.evidence.map(frame => frame.frame_id)).toEqual(['F00001', 'F00003'])
              expect(comparison.event_groups[0]?.evidence[0]?.visible).toContain('没有人物')
              expect(comparison.speech.segments).toHaveLength(2)
              expect(comparison.speech.continuous_speech_candidates).toHaveLength(1)
              expect(comparison.draft.numbered_text).toContain('2: ▲合成画面从黑色切换为白色。')
              const revisitText = results[10]?.content.find(block => block.type === 'text')
              if (revisitText?.type !== 'text') throw Error('Missing cached-frame revisit')
              const revisit = JSON.parse(revisitText.text) as {
                complete: boolean; pending: number; frames: { id: string; revisited: boolean; observation: object }[]
              }
              expect(revisit.complete).toBe(true)
              expect(revisit.pending).toBe(0)
              expect(revisit.frames.map(frame => frame.id)).toEqual(['F00001', 'F00003'])
              expect(revisit.frames.every(frame => frame.revisited && frame.observation)).toBe(true)
              const eventText = results[7]?.content.find(block => block.type === 'text')
              if (eventText?.type !== 'text') throw Error('Missing grouped-event report')
              const eventReport = JSON.parse(eventText.text) as { observation_report: string }
              const eventTemplate = await readFile(join(scenario.dir, 'events-report.expected.json'), 'utf8')
              const eventExpected = JSON.parse(eventTemplate.replaceAll('{{id:1}}', started.data.review.id)) as {
                path: string; transcript_reference: { path: string }
              }
              eventExpected.path = expected.path
              eventExpected.transcript_reference.path = await realpath(join(cwd, 'transcript.json'))
              const eventSaved = await readFile(eventReport.observation_report, 'utf8')
              expect(JSON.parse(eventSaved)).toEqual(eventExpected)
              expect(eventReport.observation_report).not.toBe(report.observation_report)
              const expectedEvents = join(expectedWorkspaceRoot!, '.muse', 'video-observations', basename(eventReport.observation_report))
              await mkdir(dirname(expectedEvents), { recursive: true })
              await writeFile(expectedEvents, eventSaved)
              const expectedReport = join(expectedWorkspaceRoot!, '.muse', 'video-observations', basename(report.observation_report))
              await mkdir(dirname(expectedReport), { recursive: true })
              await writeFile(expectedReport, saved)
            }
            if (scenario.name === 'muse-character-image-continuity') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual([
                'skill', 'jubian_video', 'jubian_storyboard', 'jubian_storyboard', 'jubian_storyboard',
              ])
              const resultText = (callId: string, isError = false): string => {
                const event = events.find(item => item.type === 'tool/result' && item.data.message.toolCallId === callId)
                if (event?.type !== 'tool/result') throw new Error(`Missing continuity result: ${callId}`)
                expect(event.data.message.isError).toBe(isError)
                const block = event.data.message.content.find(item => item.type === 'text')
                if (block?.type !== 'text') throw new Error(`Missing continuity text: ${callId}`)
                return block.text
              }
              const guidance = resultText('call_continuity_skill')
              expect(guidance).toContain('显式把已认可的人脸图 URL 放进')
              expect(guidance).toContain('不自动确认出演或改绑后续分镜')
              expect(guidance).toContain('`IMAGE_REFERENCE_CONFLICT`')
              expect(guidance).toContain('`select_assets` 明确重选并回读两份一致')
              const approvedUrl = 'https://jubian-aigc.tos-cn-beijing.volces.com/fixture/approved.png'
              expect(JSON.parse(resultText('call_character_regenerate'))).toMatchObject({
                total: 1, returned: 1, errors: 0,
                results: [{ status: 'returned', outcome: 'accepted', generation_status: 'submitted_pending',
                  parent_asset_id: 11, material_id: null,
                  identity_reference: { status: 'inherited', asset_id: 11, material_id: 111, url: approvedUrl } }],
              })
              const conflict = resultText('call_conflicting_prepare', true)
              expect(conflict).toContain('IMAGE_REFERENCE_CONFLICT:')
              expect(conflict).toContain('modelConfig.materialList')
              expect(conflict).toContain('storyboardMaterialList')
              expect(conflict).not.toContain('https://')
              expect(JSON.parse(resultText('call_explicit_selection'))).toMatchObject({
                status: 'applied', applied: true, paid_requests: 0,
                verification: { matches: true, source_matches: {
                  storyboardMaterialList: true, 'modelConfig.materialList': true,
                } },
              })
              const prepared = JSON.parse(resultText('call_consistent_prepare'))
              expect(prepared).toMatchObject({ status: 'prepared', estimatedSubmissions: 1,
                assetSummary: { count: 1, orderedAssets: [{ materialAssetId: 11, materialKey: 'lead', imageUrl: approvedUrl }] } })
              const receipt = JSON.parse(await readFile(join(cwd, 'provider-receipt.json'), 'utf8'))
              expect(receipt).toEqual(JSON.parse(await readFile(join(scenario.dir, 'workspace.expected/provider-receipt.json'), 'utf8')))
              expect(receipt).toMatchObject({ confirmation_requests: 0, storyboard_writes: 1,
                image_generation: { ratio: '9:16', resolution: '2K', video_standard_id: 93 } })
              expect(receipt.selected_model_references).toEqual(receipt.selected_storyboard_references)
              const preview = JSON.parse(await readFile(prepared.preview_path, 'utf8'))
              expect(JSON.parse(preview.payload.modelConfig).materialList).toEqual(preview.payload.storyboardMaterialList)
              expect(preview.payload.storyboardMaterialList).toEqual([{ ...receipt.selected_storyboard_references[0],
                official: true, asset_status: 'confirmed' }])
            }
            if (scenario.name === 'muse-shot-advisory') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const result = events.find(event => event.type === 'tool/result')
              if (result?.type !== 'tool/result') throw new Error('Expected advisory shot preview')
              const content = result.data.message.content[0]
              if (content?.type !== 'text') throw new Error('Expected advisory shot report')
              const report = JSON.parse(content.text) as { warnings: { code: string; shot: number }[] }
              expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'action_stages_missing', shot: 2 }))
              expect(report.warnings).toContainEqual(expect.objectContaining({ code: 'performance_budget_missing', shot: 2 }))
            }
            if (scenario.name === 'muse-shot-director-format') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual(['skill', 'skill', 'skill', 'read', 'drama_shot'])
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              // Keep the historical calls as rejection coverage for the removed creative skills.
              expect(results.map(message => message.isError)).toEqual([true, true, true, false, false])
              for (const index of [0, 1, 2]) {
                const block = results[index]!.content[0]
                if (block?.type !== 'text') throw new Error('Expected unavailable skill diagnostic')
                expect(block.text).toContain('unknown or no longer available')
              }
              const resourceBlock = results[3]!.content[0]
              if (resourceBlock?.type !== 'text') throw new Error('Expected packaged format resource text')
              expect(resourceBlock.text).toContain('调用没有 `duration` 参数')
              expect(resourceBlock.text).toContain('不跨镜继承')
              expect(resourceBlock.text).toContain('场景按本镜实际内外与动作选择')
              expect(resourceBlock.text).toContain('一个动作跨过室内与室外时拆成各自的镜头')
              expect(resourceBlock.text).toContain('机器的 `vo` 只归类发声，不替代原文的 OS、心声、记忆音或当前画外对白语义')
              expect(resourceBlock.text).toContain('画面人物不对这句发声、不按该句对口型，表情动作仍按原文，不强制闭嘴')
              expect(resourceBlock.text).toContain('不强迫声源入画')
              const previewBlock = results[4]!.content[0]
              if (previewBlock?.type !== 'text') throw new Error('Expected format preview text')
              const preview = JSON.parse(previewBlock.text)
              expect(preview).toMatchObject({ ok: true, failures: [], written: [] })
              expect(preview.shots.map((shot: JsonObject) => shot.voice_type)).toEqual(['dialogue', 'action', 'vo'])
              expect(preview.shots[2]).toMatchObject({ speaker: '周明', offscreen: true })
              expect(preview.shots.map((shot: JsonObject) => shot.bindings)).toMatchObject([
                [{ name: '温雨身份母版', asset_id: '71001' }, { name: '后厨', asset_id: '71004' }],
                [{ name: '温雨雨衣版', asset_id: '71002' }, { name: '后厨', asset_id: '71004' }],
                [{ name: '温雪身份母版', asset_id: '71003' }, { name: '后厨', asset_id: '71004' }],
              ])
              expect(preview.packages.every((pack: JsonObject) => typeof pack.prompt === 'string' && !pack.prompt.includes('时长：'))).toBe(true)
            }
            if (scenario.name === 'model-switch-compaction') {
              const log = actualLogs[0]!.content
              const events = parseSessionLog(log)
              expect(events.filter(event => event.type === 'compaction/start' || event.type === 'compaction/summary'
                || event.type === 'compaction/end').map(event => event.type)).toEqual([
                'compaction/start', 'compaction/summary', 'compaction/end',
              ])
              const summary = events.find(event => event.type === 'compaction/summary')
              expect(summary?.data).toMatchObject({ llmStreamCall: true, maxTokens: 32 })
              const compacted = events.findIndex(event => event.type === 'compaction/end')
              const switched = events.findIndex(event => event.type === 'request/header'
                && event.data.header.config.model === 'deepseek-v4-pro')
              expect(switched).toBeGreaterThan(compacted)
              expect(finalTextFromSession(log)).toBe('PROACTIVE COMPACTION COMPLETE')
            }
            if (scenario.name === 'goal-wait-yields') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const waits = events.filter(event => event.type === 'goal/wait')
              expect(waits).toHaveLength(1)
              expect(waits[0]?.data).toMatchObject({ roundsStarted: 0, wait: { reason: 'input', message: 'Waiting for new work' } })
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results.map(result => result.isError)).toEqual([false, true, false])
              expect(events.filter(event => event.type === 'goal/change').map(event => event.data.operation)).toEqual(['create'])
            }
            if (scenario.name === 'muse-shot-scene-context') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual(['drama_shot', 'drama_shot'])
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results.every(message => message.isError === false), JSON.stringify(results)).toBe(true)
              const positive = results[0]!.content[0]
              const metadataOnly = results[1]!.content[0]
              if (positive?.type !== 'text' || metadataOnly?.type !== 'text') throw new Error('Expected source-scene previews')
              const preview = JSON.parse(positive.text)
              expect(preview).toMatchObject({ ok: true, failures: [], written: [] })
              expect(preview.shots.map((shot: JsonObject) => shot.text)).toEqual(['别走', '等等', '外面有人', '他回来了', '回家吧'])
              expect(preview.packages.map((pack: JsonObject) => pack.shots)).toEqual([[1], [2], [3], [4], [5]])
              expect(preview.packages[0].prompt).toContain('来源场次（原文段落）：场次1-1：后厨 夜 内；')
              expect(preview.packages[1].prompt).toContain('场次1-1：后厨 夜 内；')
              expect(preview.packages[1].prompt).not.toContain('场次1-2')
              expect(preview.packages[2].prompt).toContain('场次1-2：办公室 次日清晨 内；本镜可为内外插镜')
              expect(preview.shots[2].scene).toBe('办公室窗下外墙')
              expect(preview.packages[3].prompt).not.toContain('场次1-3')
              expect(preview.packages[4].prompt).toContain('场次1-3：门口 次日清晨 外；')
              expect(preview.packages.every((pack: PackageReport) => !pack.prompt.includes('场次对照') && !pack.prompt.includes('原文出场人物') && !pack.prompt.includes('时长：'))).toBe(true)
              expect(preview.shots.every((shot: ShotReport) => !shot.bindings.some(asset => asset.name === '陆沉'))).toBe(true)
              const refusedInference = JSON.parse(metadataOnly.text)
              expect(refusedInference).toMatchObject({ ok: true, failures: [], written: [], shots: [{ bindings: [] }] })
              expect(refusedInference.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'no_scene_bound' })]))
              expect(refusedInference.packages[0].material_bindings).toEqual([])
              expect(refusedInference.packages[0].prompt).toContain('来源场次（原文段落）：场次1-1：陆沉家 夜 内 奶瓶；')
            }
            if (scenario.name === 'muse-shot-derived-visual') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual(['drama_shot', 'drama_shot'])
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results.every(message => message.isError === false)).toBe(true)
              const positive = results[0]!.content[0]
              const negative = results[1]!.content[0]
              if (positive?.type !== 'text' || negative?.type !== 'text') throw new Error('Expected derived visual previews')
              const preview = JSON.parse(positive.text)
              expect(preview).toMatchObject({ method: 'preview', ok: true, failures: [], written: [] })
              expect(preview.shots[1]).toMatchObject({ duration_seconds: 4, duration_source: 'declared' })
              expect(preview.packages.every((pack: PackageReport) => !/(?:动作预算|发声预算|反应预算|表演顺序|身体状态)：/.test(pack.prompt))).toBe(true)
              expect(preview.shots.map((shot: JsonObject) => shot.text)).toEqual(['', '慢一点。', '别让孩子摔倒。', ''])
              expect(preview.shots.map((shot: ShotReport) => shot.bindings.filter(asset => asset.type === '角色')
                .map(asset => asset.asset_id))).toEqual([[], ['72001', '72002'], ['72001'], ['72003']])
              expect(preview.shots[2]).toMatchObject({ speaker: '谭伯', voice_type: 'vo', offscreen: true })
              expect(preview.packages).toHaveLength(1)
              const pack = preview.packages[0]
              expect(pack.material_bindings.map((binding: JsonObject) => binding.asset_id)).toEqual([
                '72004', '72005', '72001', '72002', '72003', '72006',
              ])
              expect(pack.material_bindings.find((binding: JsonObject) => binding.material_key === 'he')).toMatchObject({
                name: '小禾身份母版', asset_id: '72001', material_id: '82001', reference_scope: 'identity',
              })
              expect(pack.prompt).not.toContain('he-repeat')
              expect(pack.prompt).not.toContain('身体状态：【非孕期；7岁；黄色雨衣】')
              expect(pack.prompt).toContain('动作状态：【蹲下扶住板凳】')
              expect(pack.prompt).not.toContain('身体状态：【非孕期；68岁；灰色夹袄；草帽】')
              expect(pack.prompt).toContain('谭伯OS，内心独白，不对口型；声源画外')
              expect(pack.prompt).toContain('木枪保持已有木制外形，不改成机械枪')
              expect(pack.prompt).not.toContain('时长：')
              const visualScopes = pack.prompt.match(/本镜人物范围：[^\n]+/g)
              expect(visualScopes).toEqual([
                '本镜人物范围：0人，无人物入画；画外发声与来源场次的人物表不增加出镜人物。',
                '本镜人物范围：最多2人，仅限小禾身份母版、小竹身份母版；可按本镜景别局部入画或遮挡，不强求全员同框；画外发声、来源场次人物表和其他镜头的人物不增加本镜人数。',
                '本镜人物范围：最多1人，仅限小禾身份母版；可按本镜景别局部入画或遮挡，不强求全员同框；画外发声、来源场次人物表和其他镜头的人物不增加本镜人数。',
                '本镜人物范围：最多1人，仅限谭伯身份母版；可按本镜景别局部入画或遮挡，不强求全员同框；画外发声、来源场次人物表和其他镜头的人物不增加本镜人数。',
              ])
              expect(pack.prompt.match(/同一素材中的脸部、服装和多视角属于同一人，同一key在本镜仅一个人物实例，跨镜复用不新增人物/g)).toHaveLength(4)
              expect(pack.prompt.match(/保留区分本人的脸型、年龄感与面部特征/g)).toHaveLength(4)
              expect(pack.prompt.match(/正文明确的年龄或妆造变化按本镜正文及对应正式版本/g)).toHaveLength(4)
              expect(pack.prompt.match(/外形、结构、材质和颜色沿用本镜正式参考图/g)).toHaveLength(2)
              expect(pack.prompt).toContain('不凭道具泛名替换外观，不发明图中未确认的材质或结构')
              const refused = JSON.parse(negative.text)
              expect(refused).toMatchObject({ method: 'preview', ok: false, packages: [], written: [] })
              expect(refused.failures).toEqual(expect.arrayContaining([
                expect.objectContaining({ code: 'material_reference_mismatch', shot: 1 }),
              ]))
              expect(refused.failures[0].message).toContain('@[小竹](asset_72001)')
            }
            if (scenario.name === 'muse-shot-material-identities') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual(['skill', 'drama_shot', 'drama_shot'])
              expect(JSON.parse(calls[0]!.arguments)).toEqual({ name: 'tweet-drama-shot-asset-match' })
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results.map(message => message.toolCallId)).toEqual(calls.map(call => call.callId))
              expect(results.every(message => message.isError === false)).toBe(true)
              expect(results[0]!.content).toEqual(expect.arrayContaining([expect.objectContaining({
                type: 'text', text: expect.stringContaining('select_assets'),
              })]))
              const skillBlock = results[0]!.content[0]
              if (skillBlock?.type !== 'text') throw new Error('Expected asset matching skill text')
              expect(skillBlock.text).toContain('专用妆造图核对对应服装')
              expect(skillBlock.text).toContain('身份母版仅参考本人身份，妆造与动作仍按本镜正文')
              expect(skillBlock.text).toContain('不得为通过检查删改原文')
              expect(skillBlock.text).toContain('场景按本镜实际内外、动作与正式图片布局匹配，不靠同名资产认定')
              expect(skillBlock.text).toContain('`vo` 不替代原文 OS/心声与记忆音语义')
              expect(skillBlock.text).toContain('最终提示词写清内心独白、不对口型或回忆中的声音，不强迫声源入画')
              const previewBlock = results[1]!.content[0]
              const refusedBlock = results[2]!.content[0]
              if (previewBlock?.type !== 'text' || refusedBlock?.type !== 'text') {
                throw new Error('Expected shot preview result text')
              }
              const preview = JSON.parse(previewBlock.text)
              expect(preview).toMatchObject({ method: 'preview', ok: true, failures: [], written: [] })
              expect(preview.shots.map((shot: JsonObject) => shot.bindings)).toMatchObject([
                [{ name: '温雨身份母版', asset_id: '71001' }, { name: '温雪身份母版', asset_id: '71003' }, { name: '后厨', asset_id: '71004' }],
                [{ name: '温雨雨衣版', asset_id: '71002' }, { name: '后厨', asset_id: '71004' }],
                [{ name: '李军家', asset_id: '71007' }, { name: '李军的碗', asset_id: '71008' }],
                [{ name: '李军', asset_id: '71006' }, { name: '李军家', asset_id: '71007' }, { name: '李军的碗', asset_id: '71008' }],
              ])
              expect(preview.shots[2]).toMatchObject({ characters_field: '', voice_type: 'action' })
              expect(preview.shots[2].bindings.some((asset: JsonObject) => asset.type === '角色')).toBe(false)
              expect(preview.shots[3].bindings.filter((asset: JsonObject) => asset.type === '角色')).toEqual([
                { name: '李军', type: '角色', official: true, asset_id: '71006', material_id: '81006', url: 'https://example.invalid/71006.png' },
              ])
              expect(preview.packages).toHaveLength(3)
              const identityPackage = preview.packages[0]
              expect(identityPackage.material_keys).toEqual(['rain', 'snow', 'background'])
              expect(identityPackage.material_bindings).toEqual([
                { material_key: 'rain', name: '温雨身份母版', type: '角色', official: true, asset_id: '71001', material_id: '81001', url: 'https://example.invalid/rain.png', reference_scope: 'identity' },
                { material_key: 'snow', name: '温雪身份母版', type: '角色', official: true, asset_id: '71003', material_id: '81003', url: 'https://example.invalid/snow.png', reference_scope: 'identity' },
                { material_key: 'background', name: '后厨', type: '场景', official: true, asset_id: '71004', material_id: '81004', url: 'https://example.invalid/kitchen.png', reference_scope: 'appearance' },
              ])
              expect(identityPackage.prompt).not.toContain('rain-repeat')
              expect(identityPackage.prompt.match(/仅参考本人面孔与身份/g)).toHaveLength(2)
              expect(identityPackage.prompt).not.toContain('身体状态：【非孕期；青年；砖红卫衣】')
              expect(identityPackage.prompt).not.toContain('身体状态：【非孕期；青年；墨绿夹克】')
              expect(preview.packages[1].material_bindings).toEqual([
                { material_key: 'background', name: '后厨', type: '场景', official: true, asset_id: '71004', material_id: '81004', url: 'https://example.invalid/kitchen.png', reference_scope: 'appearance' },
                { material_key: 'asset_71002', name: '温雨雨衣版', type: '角色', official: true, asset_id: '71002', material_id: '81002', url: 'https://example.invalid/rain-yellow.png', reference_scope: 'appearance' },
              ])
              expect(preview.packages[1].prompt).not.toContain('身体状态：【非孕期；青年；黄色雨衣】')
              expect(preview.packages[1].prompt).toContain('保留本镜正式参考人物的脸型、年龄感和可见妆造差异')
              expect(preview.packages[1].prompt).toContain('动作和表情以本镜正文为准，不复制参考图的姿态')
              expect(preview.packages[1].prompt).toContain('同一素材中的脸部、服装和多视角属于同一人，同一key在本镜仅一个人物实例，跨镜复用不新增人物')
              const refused = JSON.parse(refusedBlock.text)
              expect(refused).toMatchObject({ method: 'preview', ok: false, packages: [], written: [],
                failures: [{ code: 'material_reference_mismatch', shot: 1 }] })
              expect(refused.failures[0].message).toContain('@[温雪](asset_71001)')
            }
            if (scenario.name === 'muse-production-delivery') {
              assertProductionDelivery(actualLogs[0]!.content, cwd)
              expectedWorkspaceRoot = await prepareProductionDeliveryExpectedWorkspace(await realpath(cwd), scenario.dir)
            }
            if (scenario.name === 'muse-audio-asset-usage') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call_usage_preview')
              if (result?.type !== 'tool/result') throw new Error('Missing persisted asset usage result')
              const block = result.data.message.content.find(item => item.type === 'text')
              if (block?.type !== 'text') throw new Error('Missing usage output')
              expect(JSON.parse(block.text)).toMatchObject({ method: 'usage_preview', total: 2, read_only: true, paid_requests: 0,
                usage_rows: [{ asset_id: 13, status: 'project_voice_reference' }, { asset_id: 11, episode: 54, status: 'local_package_reference' }],
                voice_states: [{ character_id: 'lu', status: 'current_reference_needs_verification' }] })
            }
            if (scenario.name === 'muse-shared-asset-usage') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call_shared_usage_preview')
              if (result?.type !== 'tool/result') throw new Error('Missing shared usage query result')
              expect(result.data.message.isError, JSON.stringify(result.data.message.content)).toBe(false)
              const block = result.data.message.content.find(item => item.type === 'text')
              if (block?.type !== 'text') throw new Error('Missing shared usage output')
              expect(JSON.parse(block.text)).toMatchObject({ method: 'shared_usage_preview', complete: true, query_complete: true, stable_inventory: true,
                paid_requests: 0, remote_writes: 0, local_writes: 0,
                assets: [{ asset_id: 13, package_count: 2, voice_period_id: 'child' },
                  { asset_id: 14, package_count: 1, voice_period_id: 'child' }, { asset_id: 15, package_count: 0, voice_period_id: 'adult' }],
                uses: [{ storyboard_id: 901, episode_number: 54 }, { storyboard_id: 902, episode_number: 83 },
                  { storyboard_id: 903, episode_number: 83 }],
                duplicate_audio_groups: [{ asset_ids: [13, 14], preferred_asset_id: 13, delete_allowed: false }],
                coverage: { historical_generation_tasks: false, other_computers_local_plans: false, atomic_remote_snapshot: false } })
            }
            if (scenario.name === 'muse-existing-video-reuse' || scenario.name === 'muse-existing-video-inconsistent-history') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual(['jubian_video'])
              expect(JSON.parse(calls[0]!.arguments)).toEqual({ method: 'sources', script_id: 5542, storyboard_id: 2165139 })
              const notices = events.filter(event => event.type === 'user/message'
                && event.data.source?.kind === 'jubian-video-reuse')
              expect(notices).toHaveLength(0)
              const result = events.find(event => event.type === 'tool/result'
                && event.data.message.toolCallId === 'call_existing_video_sources')
              if (result?.type !== 'tool/result') throw new Error('Missing existing video source result')
              expect(result.data.message.isError).toBe(false)
              const block = result.data.message.content.find(item => item.type === 'text')
              if (block?.type !== 'text') throw new Error('Missing existing video source output')
              expect(JSON.parse(block.text)).toMatchObject({ sources: { script_id: 5542, storyboard_id: 2165139,
                status: 'available', complete: scenario.name === 'muse-existing-video-reuse', sources: [{ task_id: 681001, subtask_id: 1200001,
                  model_id: 'older-video-model', resolution: '720p',
                  video_url: 'https://jubian-aigc.tos-cn-beijing.volces.com/fixture/existing-ep07.mp4' }] } })
              if (scenario.name === 'muse-existing-video-inconsistent-history') {
                expect(JSON.parse(block.text)).toMatchObject({ sources: { issues: ['HISTORY_TASK_MISMATCH'],
                  coverage: { history: 'project', tasks_checked: 1, results_found: 1 } } })
              }
              expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
            }
            if (scenario.name === 'muse-shared-voice-pending') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual(['jubian_asset'])
              const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call_shared_voice_pending')
              if (result?.type !== 'tool/result') throw new Error('Missing shared voice pending result')
              expect(result.data.message.isError).toBe(false)
              const block = result.data.message.content.find(item => item.type === 'text')
              if (block?.type !== 'text') throw new Error('Missing shared voice pending output')
              const pending = JSON.parse(block.text)
              expect(Array.isArray(pending)).toBe(false)
              expect(pending).toMatchObject({ status: 'coordination_busy', reason_code: 'busy', blocking_state: 'submitted',
                work_can_continue: true, failure_scope: 'voice_registration', submission_attempted: false,
                retry_registration: false, original_idempotency_key: 'offline-original-voice-key', paid_requests: 0 })
              expect(pending.next).toContain('继续无此参考音频的已授权初始视频或其他独立工作')
              expect(pending).not.toHaveProperty('lease_id')
              expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
            }
            if (scenario.name === 'muse-bgm-project-feedback') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual(['skill', 'skill', 'bgm_match', 'drama_bgm'])
              expect(JSON.parse(calls[0]!.arguments)).toEqual({ name: 'tweet-drama-project-bible' })
              expect(JSON.parse(calls[1]!.arguments)).toEqual({ name: 'tweet-drama-background-render' })
              expect(JSON.parse(calls[2]!.arguments)).toEqual({ method: 'match', project: '.',
                context_tags: ['family-conflict', 'dense-dialogue'], valence: 5, arousal: 5, limit: 5, intended_use: 'non_commercial' })
              expect(JSON.parse(calls[3]!.arguments)).toEqual({ method: 'compose', project: '.', episode: 24,
                timeline: 'editing/24-timeline.json', plan: 'episodes/segments/24.json' })
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results.map(message => message.toolCallId)).toEqual(calls.map(call => call.callId))
              expect(results.every(message => message.isError === false), JSON.stringify(results.filter(message => message.isError))).toBe(true)
              const bibleBlock = results[0]?.content.find(block => block.type === 'text')
              const renderBlock = results[1]?.content.find(block => block.type === 'text')
              if (bibleBlock?.type !== 'text' || renderBlock?.type !== 'text') throw new Error('Missing real project/render Skill content')
              for (const text of ['project_bible.bgm_feedback', '先 `drama_project action=read`', '时间来自该次明确用户反馈']) {
                expect(bibleBlock.text).toContain(text)
              }
              for (const text of ['可以只用一首，也可以不额外添加 BGM', '实际可播放 A/B 试听', '集中一次请求反馈',
                'audio_preview', 'bgm_match.story', 'references/story-bgm-selection.md', 'previous_track_id', '对白真实含义', '−10 dB']) {
                expect(renderBlock.text).toContain(text)
              }
              const matchBlock = results[2]?.content.find(block => block.type === 'text')
              const composeBlock = results[3]?.content.find(block => block.type === 'text')
              if (matchBlock?.type !== 'text' || composeBlock?.type !== 'text') throw new Error('Missing real BGM feedback tool results')
              const matched: unknown = JSON.parse(matchBlock.text)
              expect(matched).toMatchObject({ evaluated_tracks: 1, candidates: [], withheld_count: 1, music_optional: true,
                project_preferences: { status: 'ready', feedback_count: 1, context_tags: ['family-conflict', 'dense-dialogue'] },
                withheld_candidates: [{ track_id: `sha256:${'a'.repeat(64)}`, url: 'https://bgm-snapshot.example/bgm/tracks/1',
                  valence: 5, arousal: 5, distance: 0,
                  audio_profile: { source_sha256: `sha256:${'a'.repeat(64)}`, human_reviewed: false,
                    sampled_seconds: 20, sample_count: 2, tags: [{ tag: 'family', similarity: 0.4 }, { tag: 'gentle', similarity: 0.35 }] },
                  project_preference: { decision: 'reject', feedback_id: 'explicit-user-24-1',
                    reason: 'The user rejected the instrumentation under this dense family dialogue.',
                    recorded_at: '2026-10-22T06:00:00Z', history_count: 1, history_truncated: false,
                    history: [{ feedback_id: 'explicit-user-24-1', applicable: true }] } }],
                recommendation: 'No unrejected candidate in this scene; deliver without added BGM or ask once for an explicit user change.' })
              const composed: unknown = JSON.parse(composeBlock.text)
              expect(composed).toMatchObject({ method: 'compose', episode: '24', music_decision: 'none', status: 'no_added_music',
                decision_reason: 'Respect explicit user feedback in this dialogue scene; preserve the original audio.',
                segments: [], output: '', report: '', license_records: [], policy_findings: [], media: { size_bytes: 0, sha256: '' } })
              expect(existsSync(join(cwd, 'audio'))).toBe(false)
              expect(existsSync(join(cwd, 'music'))).toBe(false)
              expect(events.at(-1)).toMatchObject({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
            }
            if (['muse-storyboard-voice-identity', 'muse-storyboard-voiceover-cards'].includes(scenario.name)) {
              const events = parseSessionLog(actualLogs[0]!.content)
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              const preparesCards = scenario.name === 'muse-storyboard-voiceover-cards' || scenario.name === 'muse-storyboard-voice-identity'
              expect(results).toHaveLength(preparesCards ? 4 : 2)
              for (const [index, message] of results.slice(0, 2).entries()) {
                expect(message.isError).toBe(true)
                const block = message.content[0]
                if (block?.type !== 'text') throw new Error('Missing voice identity refusal')
                expect(block.text).toContain(index === 0 ? 'Project voice configuration project_bible' : 'Shared character voice requires')
                expect(block.text).not.toContain('expected envelope')
              }
              if (preparesCards) {
                const statuses = results.slice(2).map(message => {
                  expect(message.isError, JSON.stringify(message.content)).toBe(false)
                  const block = message.content.find(item => item.type === 'text')
                  if (block?.type !== 'text') throw new Error('Missing voiceover preparation result')
                  const result = JSON.parse(block.text)
                  expect(result).toMatchObject({ status: 'prepared', content_duration_ms: 25000 })
                  return result.voice_continuity_review.status
                })
                expect(statuses).toEqual(['voice_reference_present_unverified', 'dialogue_without_voice_reference'])
              }
              const evidence = JSON.parse(await readFile(join(cwd, '_probe/voice-identity-fixture.json'), 'utf8'))
              expect(evidence).toMatchObject({ simulated: true, writes: 0 })
              expect(evidence.requests.slice(0, 3)).toEqual([
                { method: 'GET', path: '/prod-api/aigc/storyboard/901' },
                { method: 'GET', path: '/prod-api/aigc/storyboard/901' },
                { method: 'GET', path: '/prod-api/aigc/asset/77' },
              ])
              if (!preparesCards) expect(evidence.requests).toHaveLength(3)
              expect(evidence.requests.every((row: JsonObject) => row.method === 'GET')).toBe(true)
            }
            if (scenario.name === 'muse-voice-periods') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const result = events.find(event => event.type === 'tool/result' && event.data.message.toolCallId === 'call_usage_preview')
              if (result?.type !== 'tool/result') throw new Error('Missing persisted period voice usage result')
              const block = result.data.message.content.find(item => item.type === 'text')
              if (block?.type !== 'text') throw new Error('Missing period voice output')
              expect(JSON.parse(block.text)).toMatchObject({ method: 'usage_preview', total: 2, read_only: true, paid_requests: 0,
                usage_rows: [{ asset_id: 13, voice_period_id: 'child', status: 'project_voice_reference' },
                  { asset_id: 11, episode: 54, status: 'local_package_reference' }],
                voice_states: [{ character_id: 'lu', voice_period_id: 'child', status: 'current_reference_needs_verification' },
                  { character_id: 'lu', voice_period_id: 'adult', status: 'missing', candidate_count: 0 }] })
            }
            if (['muse-entity-match-preview', 'muse-entity-reuse-preview', 'muse-entity-existing-binding'].includes(scenario.name)) {
              const events = parseSessionLog(actualLogs[0]!.content)
              const calls = events.flatMap(event => event.type === 'tool/call' ? [event.data] : [])
              expect(calls.map(call => call.name)).toEqual(scenario.name === 'muse-entity-existing-binding'
                ? ['skill', 'drama_assets', 'jubian_storyboard', 'jubian_storyboard'] : ['skill', 'drama_assets'])
              expect(JSON.parse(calls[0]!.arguments)).toEqual({ name: 'tweet-drama-shot-asset-match' })
              expect(JSON.parse(calls[1]!.arguments)).toMatchObject({
                method: scenario.name === 'muse-entity-match-preview' ? 'match_preview' : 'reuse_preview', requirements_path: 'requirements.json',
              })
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results.map(message => message.toolCallId)).toEqual(calls.map(call => call.callId))
              expect(results.every(message => message.isError === false)).toBe(true)
              expect(results[0]!.content).toEqual(expect.arrayContaining([expect.objectContaining({ type: 'text', text: expect.stringContaining('skill_content name="tweet-drama-shot-asset-match"') })]))
              const block = results[1]!.content[0]
              if (block?.type !== 'text') throw new Error('Expected matching result text')
              const preview = JSON.parse(block.text)
              if (scenario.name !== 'muse-entity-match-preview') {
                expect(preview).toMatchObject({ status: 'reuse_ready', apply_allowed: false,
                  shots: [{ storyboard_id: 901, status: 'awaiting_confirmation' }, { storyboard_id: 902, status: 'awaiting_confirmation' }] })
                expect(preview.groups).toHaveLength(3)
                expect(preview.groups[0].requirement_ids).toEqual(['character', 'character-repeat'])
              } else {
                expect(preview.counts, JSON.stringify({ preview, call: calls[1] })).toEqual({ reuse_ready: 1, needs_review: 1, missing: 1, blocked: 1 })
              }
              expect(preview).toMatchObject({ read_only: true, paid_requests: 0, local_writes: 0, remote_writes: 0 })
              if (scenario.name === 'muse-entity-existing-binding') {
                for (const [index, id] of [901, 902].entries()) {
                  expect(JSON.parse(calls[index + 2]!.arguments)).toEqual({ method: 'select_assets', storyboard_id: id,
                    selections: [{ material_key: 'lead', asset_id: 11 }, { material_key: 'bg', asset_id: 12 }],
                    idempotency_key: 'approved-selection-' + id })
                }
                const evidence = JSON.parse(await readFile(join(cwd, '_probe/handoff-fixture.json'), 'utf8'))
                expect(evidence).toMatchObject({ simulated: true, paid_requests: 0 })
                expect(evidence.writes.map((row: JsonObject) => row.storyboard_id)).toEqual([901, 902])
                expect(evidence.boards.every((row: JsonObject) => row.scriptId === 2708 && row.isGenerate === 0)).toBe(true)
                expect(evidence.boards[0].privateProviderField).toEqual({ retained: true })
                expect(evidence.boards[0].storyboardMaterialList[2]).toMatchObject({ materialType: 'audio', materialUrl: 'https://example.invalid/lu.wav' })
              }
            }
            if (scenario.name.startsWith('skill-preparation-')) {
              const events = parseSessionLog(actualLogs[0]!.content)
              const prepared = scenario.name === 'skill-preparation-catalog'
              expect(events.filter(event => event.type === 'step/start')).toHaveLength(prepared ? 1 : 0)
              expect(events.filter(event => event.type === 'request/header')).toHaveLength(prepared ? 1 : 0)
              expect(events.filter(event => event.type === 'assistant/message')).toHaveLength(prepared ? 1 : 0)
              const catalog = events.filter(event => event.type === 'user/message'
                && event.data.source.kind === 'skill-catalog')
              expect(catalog).toHaveLength(prepared ? 1 : 0)
              if (scenario.name === 'skill-preparation-cancel') {
                expect(turnReasonFromSession(actualLogs[0]!.content)).toEqual({ kind: 'aborted', reason: { kind: 'user' } })
              }
            }
            if (scenario.name === 'mcp-template-error' && mcpDemo !== undefined) {
              const secret = scenario.manifest.environment?.DSH_MCP_TEMPLATE_TOKEN
              expect(secret).toBeDefined()
              verifyMcpTemplateError(actualLogs[0]!.content, secret!)
              expect(mcpDemo.calls).toEqual(['ping'])
              expect(mcpDemo.authorization.length).toBeGreaterThan(1)
              expect(mcpDemo.authorization.every(value => value === `Bearer ${secret!}`)).toBe(true)
            }
            if (scenario.name === 'toolcall-unused-args') {
              const events = parseSessionLog(actualLogs[0]!.content)
              const results = events.flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              expect(results).toHaveLength(6)
              expect(results.every(result => !result.isError)).toBe(true)
              for (const extension of ['ts', 'md']) {
                const grep = results.find(result => result.toolCallId === `call_grep_${extension}`)
                const text = grep?.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
                expect(text).toContain('Found 1 match')
                expect(text).toContain(`seed/example.${extension}`)
                expect(text).toContain('marker')
              }
              const changes = records(actualLogs[0]!.content)
                .filter(event => event.type === 'goal/change').map(event => event.data as JsonObject)
              expect(changes.map(change => change.operation)).toEqual(['create', 'complete'])
              const original = changes[0]!.goal as JsonObject
              expect(original).toMatchObject({ objective: 'Find marker in both seed files.', maxGoalRounds: 4 })
              expect(changes[1]!.goal).toEqual({ ...original, revision: 2, phase: 'complete' })
            }
            if (scenario.name.startsWith('office-progressive-')) {
              const log = actualLogs[0]!.content
              const results = parseSessionLog(log).flatMap(event => event.type === 'tool/result' ? [event.data.message] : [])
              if (scenario.name === 'office-progressive-native') {
                // office_render refuses a render for a model route without image input.
                const render = results.pop()
                expect(render?.isError).toBe(true)
                expect(render?.content).toEqual([{
                  type: 'text', text: expect.stringMatching(/^Error: cannot render ".+[\\/]report\.docx": model "deepseek-v4-flash" does not accept images$/u),
                }])
              }
              expect(results).toHaveLength(2)
              expect(results.every(result => result.isError === false)).toBe(true)
              expect(log).toContain('# Office task routing')
            }
            if (scenario.name === 'advanced-toolchain') verifyAdvancedToolchain(actualLogs)
            if (scenario.name === 'subagent-depth-two-rejection') {
              verifyDepthTwoRejection(actualLogs)
            }
            if (scenario.name === 'team-tree-messages') verifyTeamTreeMessage(actualLogs)
            if (scenario.name === 'team-task-inbox') verifyTeamTaskInbox(actualLogs)
            if (scenario.name === 'session-query-spill') {
              await verifySessionQuerySpill(actualLogs[0]!.content, spillRoot, locatorRoot)
            }
            if (scenario.name === 'mcp-resources' || scenario.name === 'mcp-resources-ptc') {
              verifyMcpResources(actualLogs[0]!.content, scenario.name === 'mcp-resources-ptc')
            }
            if (scenario.name === 'mcp-empty' || scenario.name === 'mcp-empty-ptc') {
              verifyNoMcpServers(actualLogs[0]!.content, scenario.name === 'mcp-empty-ptc')
            }
            if (scenario.name === 'provider-cwd') {
              if (model === undefined) throw new Error('provider-cwd resume requires a recorded model')
              await verifyProviderCwdResume(
                scenario, cwd, actualLogs, patches, model, join(scenario.dir, fixtureFiles[0] as string), task,
              )
            }
            if (scenario.name === 'background-confinement-failure') {
              await verifyBackgroundConfinementFailure(actualLogs[0]!.content, cwd)
            }
            if (scenario.name === 'working-directory') {
              verifyWorkingDirectory(actualLogs[0]!.content, await realpath(cwd))
            }
            if (scenario.name === 'worktree') {
              await verifyWorktree(actualLogs[0]!.content, await realpath(cwd))
            }
            if (scenario.name === 'muse-manuscript-versions') {
              const parentId = actualLogs[0]?.header.id
              if (typeof parentId !== 'string') throw Error('manuscript versions require the actual parent identity')
              expectedWorkspaceRoot = await prepareManuscriptVersionsExpectedWorkspace(await realpath(cwd), scenario.dir, parentId)
            }
            if (scenario.name === 'muse-manuscript-notes') {
              const parentId = actualLogs[0]?.header.id
              if (typeof parentId !== 'string') throw Error('manuscript notes require the actual parent identity')
              const humans = parseSessionLog(actualLogs[0]!.content).flatMap(event => event.type === 'user/message' && event.data.source.kind === 'user'
                ? [{ id: event.data.id, text: event.data.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n') }] : [])
              expectedWorkspaceRoot = await prepareManuscriptNotesExpectedWorkspace(await realpath(cwd), scenario.dir, parentId, humans)
            }
            if (['muse-manuscript-final-delivery', 'muse-manuscript-ptc-delivery', 'muse-manuscript-no-receipt',
              'muse-manuscript-revision-basis', 'muse-manuscript-ordinary-revision', 'muse-manuscript-edit-receipt',
              'muse-manuscript-video-source-binding'].includes(scenario.name)) {
              const parentId = actualLogs[0]?.header.id
              if (typeof parentId !== 'string') throw new Error('manuscript delivery requires the independent actual parent identity')
              expectedWorkspaceRoot = await prepareManuscriptDeliveryExpectedWorkspace(cwd, scenario.dir, parentId,
                scenario.name === 'muse-manuscript-ptc-delivery' ? 'ptc'
                  : ['muse-manuscript-no-receipt', 'muse-manuscript-revision-basis',
                    'muse-manuscript-ordinary-revision', 'muse-manuscript-edit-receipt',
                    'muse-manuscript-video-source-binding'].includes(scenario.name) ? 'no-receipt' : 'native')
            }
            finalWorkspace = await captureWorkspaceSnapshot(cwd, {
              ignoredRootEntries: ignoredWorkspaceEntries,
            })
            if (expectedWorkspaceRoot !== undefined) {
              preparedExpectedWorkspace = await captureExpectedWorkspaceSnapshot(expectedWorkspaceRoot)
            }
            if (scenario.name === 'worktree') {
              // The linked checkout's .git pointer contains the temporary source path; Git assertions verify it separately.
              finalWorkspace = finalWorkspace.filter(entry => entry.path !== '.agents/worktrees/isolated/.git')
            }
          },
        })
      } finally {
        await mcpDemo?.close()
        await rm(spillRoot, { recursive: true, force: true })
      }

      const actualContext = contextOf(actualLogs.map(log => log.content))
      if (scenario.name === 'muse-visualize') {
        if (generatedCwd === undefined || allocatedCwd === undefined) throw new Error('Visualization replay has no allocated workspace')
        actualContext.cwd = generatedCwd
        actualContext.cwdAliases = [...actualContext.cwdAliases ?? [], generatedCwd.replaceAll('\\', '/'),
          JSON.stringify(generatedCwd).slice(1, -1), allocatedCwd, allocatedCwd.replaceAll('\\', '/'),
          JSON.stringify(allocatedCwd).slice(1, -1), JSON.stringify(JSON.stringify(allocatedCwd).slice(1, -1)).slice(1, -1)]
      }

      if (writesCurrentSessionFixtures(scenario.manifest, mode)) {
        fixtures = await writeSessionFixtures(
          scenario,
          actualLogs,
          fixtures,
          actualContext,
        )
        fixtureFiles = actualLogs.map((log, index) => sessionFixtureName(
          index,
          sessionHeaderVersion(log.content, `harvested Session ${index}`),
        ))
      }
      if (mode !== 'replay') await writeHeaderSidecars(scenario, actualLogs, actualContext)

      expect(actualLogs, `${scenario.name}: persisted session count`).toHaveLength(fixtures.length)
      const writerFiles = (await readdir(scenario.dir)).filter(name => /^writer(?:\.[1-9]\d*)?\.expected\.jsonl$/u.test(name)).sort()
      if (mode === 'replay') {
        expect(writerFiles, 'native writer oracle inventory').toEqual(scenario.manifest.sessionFormat === undefined && scenario.manifest.writerOutput !== true
          ? [] : fixtures.map((_, index) => writerSnapshotName(index)).sort())
      }
      let expected = retainedToolInput === undefined ? fixtures : canonicalBefore
      if (scenario.manifest.sessionFormat !== undefined || scenario.manifest.writerOutput === true) {
        if (mode === 'refresh') {
          await writeSessionFixtures(scenario, actualLogs, fixtures, actualContext)
          if (scenario.name === 'muse-visualize') {
            if (visualizationAssets === undefined) throw new Error('Visualization refresh has no independently selected assets')
            const schemaPath = join(scenario.dir, 'tool-schemas.expected.json'), writerPath = join(scenario.dir, writerSnapshotName(0))
            const [schemaText, writer] = await Promise.all([readFile(schemaPath, 'utf8'), readFile(writerPath, 'utf8')])
            const canonical = visualizationRefreshOutput(schemaText, writer,
              normalizedVisualizationAssets(visualizationAssets, actualContext.cwd))
            await writeFile(schemaPath, canonical.schemas)
            await writeFile(writerPath, canonical.writer)
          }
        }
        expected = await Promise.all(fixtures.map((_, index) => readFile(join(scenario.dir, writerSnapshotName(index)), 'utf8')))
        for (const [index, content] of expected.entries()) {
          expect(sessionHeaderVersion(content, writerSnapshotName(index))).toBeLessThanOrEqual(SESSION_FORMAT_VERSION)
        }
      }
      if (scenario.manifest.sessionFormat !== undefined || scenario.manifest.writerOutput === true || retainedToolInput !== undefined) {
        if (retainedToolInput !== undefined && primaryFixture === undefined) throw new Error('Missing retained replay input')
        const retained = retainedToolInput !== undefined && primaryFixture !== undefined
          ? { file: retainedToolInput, content: primaryFixture } : undefined
        await assertReplayInputsUnchanged(scenario, canonicalBefore, retained)
      }
      const outputLog = expected[0]
      if (outputLog === undefined) throw new Error(`${scenario.name}: CLI projection has no primary session`)
      expect(result.stdout).toBe(`${finalTextFromSession(outputLog)}\n`)
      expect(result.stderr).toBe(stderrFromSession(outputLog))
      const normalizeOutput = (logs: string[]) => scenario.name === 'muse-production-delivery' ? normalizeProductionDeliveryPaths(logs)
        : videoObservationOwners.has(scenario.name) ? normalizeVideoObservationReportHashes(logs) : logs
      const actualSnapshots = normalizeOutput(normalizeSessionSnapshots(actualLogs.map(log => log.content), actualContext, { nativeWriterOutput: true }))
      const expectedSnapshots = normalizeOutput(normalizeSessionSnapshots(expected, contextOf(expected), { nativeWriterOutput: true }))
      for (const [index, actual] of actualSnapshots.entries()) {
        const actualRecords = records(actual)
        let expectedRecords: object[] = scenario.name === 'session-reference-spill' && index === 0
          ? sessionReferenceSpillExpected(
            actualRecords,
            expectedSnapshots[index] as string,
            sessionHeaderVersion(expected[index] as string, 'session-reference-spill fixture'),
          )
          : records(scenario.name === 'muse-visualize'
            ? visualizationSkillLayout(expectedSnapshots[index] as string,
              normalizedVisualizationAssets(visualizationAssets!, actualContext.cwd), '/') : expectedSnapshots[index] as string)
        if (scenario.name === 'drama-subtitle-visual-review' && index === 0) {
          if (visualSpeechHash === undefined) throw new Error('Visual speech inputs were not checked')
          expectedRecords = visualSpeechRecords(expectedSnapshots[index] as string, visualSpeechHash, false)
        }
        if (scenario.name === 'muse-video-novel-ocr-capability' && index === 0) {
          if (capabilityOcrHash === undefined) throw new Error('OCR capability report bytes were not checked')
          expectedRecords = capabilityOcrRecords(expectedSnapshots[index] as string, capabilityOcrHash, false)
        }
        if (scenario.name === 'drama-project-migration' && index === 0) {
          const fingerprint = await expectedMigrationFingerprint(actualContext.cwd, scenario.dir)
          const actualMigration = migrationSnapshot(actual, fingerprint)
          expect(() => migrationSnapshot(actualMigration, fingerprint))
            .toThrow('Migration fingerprint differs from independently derived project files')
          expectedRecords = records(migrationSnapshot(expectedSnapshots[index] as string))
          expect(records(actualMigration), `${scenario.name}: session ${index}`).toEqual(expectedRecords)
          continue
        }
        if ((index === 0 || scenario.name === 'muse-skill-market-creation-binding-ptc') && workspaceSensitiveBudgetScenarios.has(scenario.name)) {
          const sessionId = actualContext.sessionIds[index]
          if (scenario.name === 'muse-visualize' && (allocatedCwd === undefined || sessionId === undefined || visualizationAssets === undefined)) throw new Error('Visualization budget has no store identity or selected assets')
          expectedRecords = await workspaceBudgetExpected(scenario, actualRecords, expectedRecords as JsonObject[], expected[index] as string, actualContext.cwd,
            scenario.name === 'muse-visualize' ? { cwd: allocatedCwd!, sessionId: sessionId!, assets: visualizationAssets! } : undefined, sessionId, index)
        }
        expect(actualRecords, `${scenario.name}: session ${index}`).toEqual(expectedRecords)
      }
      await verifyHeaders(scenario, actualLogs, actualContext, visualizationAssets)
      if (mode === 'replay' && scenario.name === 'muse-manuscript-continuity') {
        await verifyChildOutputLimitRejection(scenario, actualLogs, actualContext)
      }

      if (initialWorkspace === undefined || finalWorkspace === undefined) {
        throw new Error(`${scenario.name}: workspace was not captured around the profile run`)
      }
      if (scenario.manifest.workspace?.final === true) {
        const expectedWorkspace = preparedExpectedWorkspace
          ?? await captureExpectedWorkspaceSnapshot(join(scenario.dir, 'workspace.expected'))
        expect(finalWorkspace, `${scenario.name}: complete final workspace`).toEqual(expectedWorkspace)
      } else {
        expect(finalWorkspace, `${scenario.name}: a changed workspace requires workspace.final`).toEqual(initialWorkspace)
      }
    }, scenario.name === 'provider-cwd' ? 3 * LOADER_SMOKE_TEST_TIMEOUT_MS : undefined)
  }
})
