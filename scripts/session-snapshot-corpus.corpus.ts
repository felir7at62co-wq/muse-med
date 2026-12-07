/** Repository-wide ownership and storage invariants for the recorded-session corpus. */

import { existsSync, type Dirent } from 'node:fs'
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join, relative, resolve } from 'node:path'
import { expect, it } from 'vitest'
import {
  assertSessionFixtureVersion,
  captureExpectedWorkspaceSnapshot,
  EMPTY_WORKSPACE_MARKER,
  parseSnapshotManifest,
  parseSessionFixtureName,
  redactSessionSnapshotIds,
  scrubSystemPrompts,
  scrubToolSchemas,
  sessionFixtureFiles,
  sessionFixtureNames,
  type SnapshotManifest,
} from '@deepseek-ai/dsh-session-snapshot'
import { assertSnapshotCorpusPolicy } from './session-snapshot-corpus-policy.ts'

const repoRoot = resolve(import.meta.dirname, '..')
const corpusRoot = join(repoRoot, 'snapshots')
const profiles = ['acp', 'sdk', 'session', 'web'] as const
const snapshotAdapters = [
  'apps/web/tests/code-language.snapshot.ts',
  'apps/web/tests/message-feedback-protocol.snapshot.ts',
  'apps/web/tests/minimal-preset.snapshot.ts',
  'apps/web/tests/preset-migration.snapshot.ts',
  'apps/web/tests/session-video-inline.snapshot.ts',
  'apps/web/tests/subagent-fork-schedule.snapshot.ts',
  'apps/web/tests/workspace-file-drop.snapshot.ts',
  'snapshots/acp/acp.snapshot.ts',
  'snapshots/sdk/factory-shutdown.snapshot.ts',
  'snapshots/sdk/sdk.snapshot.ts',
  'snapshots/session/headless.snapshot.ts',
] as const

interface Scenario {
  readonly key: string
  readonly profile: string
  readonly name: string
  readonly dir: string
  readonly manifest: SnapshotManifest & {
    composition: string
    recording: 'live' | 'authored'
    header: NonNullable<SnapshotManifest['header']>
  }
}

async function scenarios(): Promise<Scenario[]> {
  const result: Scenario[] = []
  for (const profile of profiles) {
    const root = join(corpusRoot, profile)
    for (const entry of await readdir(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const dir = join(root, entry.name)
      const path = join(dir, 'snapshot.yml')
      expect(existsSync(path), `${profile}/${entry.name}/snapshot.yml`).toBe(true)
      const manifest = parseSnapshotManifest(await readFile(path, 'utf8'), path)
      expect(manifest.scenario, `${profile}/${entry.name}: scenario`).toBe(entry.name)
      if (profile === 'sdk') {
        expect(['sdk', 'sdk-minimal'], `${profile}/${entry.name}: profile`).toContain(manifest.profile)
      } else {
        expect(manifest.profile, `${profile}/${entry.name}: profile`).toBe(profile === 'session' ? 'headless' : profile)
      }
      expect(manifest.composition, `${profile}/${entry.name}: composition`).toBeTypeOf('string')
      expect(manifest.recording, `${profile}/${entry.name}: recording`).toMatch(/^(live|authored)$/)
      expect(manifest.header, `${profile}/${entry.name}: header`).toBeDefined()
      result.push({
        key: `${profile}/${entry.name}`,
        profile,
        name: entry.name,
        dir,
        manifest: {
          ...manifest,
          composition: manifest.composition as string,
          recording: manifest.recording as 'live' | 'authored',
          header: manifest.header as NonNullable<SnapshotManifest['header']>,
        },
      })
    }
  }
  return result
}

function referencedScenario(owner: Scenario, source: string): string {
  return source.includes('/') ? source : `${owner.profile}/${source}`
}

async function snapshotNamedTests(root = repoRoot): Promise<string[]> {
  const files: string[] = []
  const visit = async (directory: string, relativeDir: string): Promise<void> => {
    let entries: Dirent[]
    try { entries = await readdir(directory, { withFileTypes: true }) }
    catch (error) {
      // Another snapshot may remove its scratch directory between this scan listing it and entering it.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        const childDir = join(relativeDir, entry.name).split(/[/\\]/u).join('/')
        // `.snapshot-*` directories are scratch space that snapshot fixtures create and remove while they run.
        if (['dist', 'lib', 'node_modules'].includes(entry.name) || entry.name.startsWith('.snapshot-')
          || childDir === 'apps/desktop/.desktop-build') continue
        await visit(join(directory, entry.name), join(relativeDir, entry.name))
      } else if (entry.isFile() && /\.snapshot\.tsx?$/u.test(entry.name)) {
        files.push(join(relativeDir, entry.name).split(/[/\\]/u).join('/'))
      }
    }
  }
  for (const sourceDir of ['apps', 'native', 'packages', 'python', 'scripts', 'snapshots', 'website']) {
    await visit(join(root, sourceDir), sourceDir)
  }
  return files.sort()
}

it('excludes desktop build copies and snapshot scratch directories while retaining every source snapshot adapter', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-snapshot-adapters-'))
  try {
    const included = [
      'apps/desktop/tests/extra.snapshot.ts',
      'packages/example/.desktop-build/owned.snapshot.ts',
      'snapshots/session/headless.snapshot.ts',
    ]
    const excluded = [
      'apps/desktop/.desktop-build/audit/before-files/headless.snapshot.ts',
      'apps/desktop-host/.snapshot-hongguo-scratch/node_modules/example/scratch.snapshot.ts',
      'apps/example/lib/built.snapshot.ts',
      'packages/example/node_modules/dependency.snapshot.ts',
      'website/dist/built.snapshot.ts',
    ]
    for (const directory of ['apps', 'native', 'packages', 'python', 'scripts', 'snapshots', 'website']) {
      await mkdir(join(root, directory), { recursive: true })
    }
    for (const path of [...included, ...excluded]) {
      await mkdir(dirname(join(root, path)), { recursive: true })
      await writeFile(join(root, path), '')
    }
    expect(await snapshotNamedTests(root)).toEqual(included)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

it('reserves the snapshot test suffix for recorded-session adapters', async () => {
  expect(await snapshotNamedTests()).toEqual([...snapshotAdapters])
})

it('keeps every recorded session owned, pinned, redacted, and header-scrubbed', async () => {
  const all = await scenarios()
  const byKey = new Map(all.map(scenario => [scenario.key, scenario]))
  const pinByClass = new Map<string, Scenario>()

  for (const scenario of all) {
    if (scenario.manifest.header.pin !== true) continue
    const key = `${scenario.manifest.composition}/${scenario.manifest.header.class}`
    expect(pinByClass.has(key), `${key}: duplicate header pin`).toBe(false)
    pinByClass.set(key, scenario)
  }

  for (const scenario of all) {
    const { manifest, dir, key } = scenario
    const classKey = `${manifest.composition}/${manifest.header.class}`
    expect(pinByClass.has(classKey), `${key}: missing composition/header pin ${classKey}`).toBe(true)

    const localEntries = await readdir(dir)
    const localSessionNames = localEntries.filter(name => parseSessionFixtureName(name) !== undefined)
    if (manifest.session === undefined) {
      expect(localSessionNames.length, `${key}: owner Session fixture`).toBeGreaterThan(0)
    } else {
      expect(localSessionNames, `${key}: borrower must not own a Session fixture`).toEqual([])
      const target = resolve(dir, manifest.session.source)
      expect(existsSync(target), `${key}: session source`).toBe(true)
      const targetDir = await realpath(dirname(target))
      const sourceKey = relative(corpusRoot, targetDir).split(/[/\\]/).join('/')
      expect(byKey.has(sourceKey), `${key}: session source must name a corpus owner`).toBe(true)
      expect(byKey.get(sourceKey)?.manifest.session, `${key}: session source cannot chain through a borrower`).toBeUndefined()
      const [selectedParent] = sessionFixtureFiles(await readdir(targetDir))
      expect(basename(target), `${key}: session source must name the owner's selected parent generation`)
        .toBe(selectedParent?.name)
    }

    expect(existsSync(join(dir, 'replay.override.json')), `${key}: replay override presence`)
      .toBe(manifest.replay?.override === true)
    expect(existsSync(join(dir, 'workspace.expected')), `${key}: final workspace presence`)
      .toBe(manifest.workspace?.final === true)
    if (manifest.workspace?.final === true) {
      const expectedRoot = join(dir, 'workspace.expected')
      const expectedWorkspace = await captureExpectedWorkspaceSnapshot(expectedRoot)
      expect(existsSync(join(expectedRoot, EMPTY_WORKSPACE_MARKER)), `${key}: empty workspace marker`)
        .toBe(expectedWorkspace.length === 0)
    }
    expect(existsSync(join(dir, 'input.json')), `${key}: executable input metadata is ACP-only`)
      .toBe(scenario.profile === 'acp')
    if (scenario.profile !== 'acp') {
      expect(existsSync(join(dir, 'stdout.expected.jsonl')), `${key}: ACP transcript outside ACP`).toBe(false)
    }

    if (manifest.header.pin === true) {
      const promptSource = byKey.get(referencedScenario(scenario, manifest.header.systemPromptSource ?? scenario.name))
      const schemaSource = byKey.get(referencedScenario(scenario, manifest.header.toolSchemasSource ?? scenario.name))
      expect(promptSource, `${key}: system-prompt source`).toBeDefined()
      expect(schemaSource, `${key}: tool-schema source`).toBeDefined()
      expect(existsSync(join((promptSource as Scenario).dir, 'system-prompt.expected.md')), `${key}: system-prompt sidecar`).toBe(true)
      expect(existsSync(join((schemaSource as Scenario).dir, 'tool-schemas.expected.json')), `${key}: tool-schema sidecar`).toBe(true)
      for (const [field, source] of [
        ['system-prompt.expected.md', promptSource],
        ['tool-schemas.expected.json', schemaSource],
      ] as const) {
        const local = join(dir, field)
        if (!existsSync(local) || !(await lstat(local)).isSymbolicLink()) continue
        expect(await realpath(local), `${key}: ${field} symlink follows its manifest source`)
          .toBe(await realpath(join((source as Scenario).dir, field)))
      }
    }

    if (manifest.session !== undefined) continue
    const names = sessionFixtureNames(localEntries)
    const fixtures = await Promise.all(names.map(name => readFile(join(dir, name), 'utf8')))
    for (const name of localSessionNames) {
      assertSessionFixtureVersion(name, await readFile(join(dir, name), 'utf8'))
    }
    expect(redactSessionSnapshotIds(fixtures), `${key}: typed identity fixed point`).toEqual(fixtures)
    for (const [index, fixture] of fixtures.entries()) {
      expect(scrubSystemPrompts(fixture), `${key}/${names[index]}: system prompt must be a sidecar`).toBe(fixture)
      expect(scrubToolSchemas(fixture), `${key}/${names[index]}: tool schemas must be a sidecar`).toBe(fixture)
    }
    for (const index of manifest.header.childSystemPrompts ?? []) {
      expect(names[index], `${key}: child prompt index ${index}`).toBeDefined()
      expect(existsSync(join(dir, `system-prompt.${index}.expected.md`)), `${key}: child prompt sidecar ${index}`).toBe(true)
    }
    for (const index of manifest.header.childToolSchemas ?? []) {
      expect(names[index], `${key}: child schema index ${index}`).toBeDefined()
      expect(existsSync(join(dir, `tool-schemas.${index}.expected.json`)), `${key}: child schema sidecar ${index}`).toBe(true)
    }
  }
})

it('keeps V3 replay input plus bounded declared historical migration coverage', async () => {
  const owners = (await scenarios()).filter(scenario => scenario.manifest.session === undefined)
  const inventory = await Promise.all(owners.map(async scenario => ({
    key: scenario.key,
    selectedVersions: sessionFixtureFiles(await readdir(scenario.dir)).map(file => file.version),
    ...(scenario.manifest.sessionFormat === undefined
      ? {}
      : { retained: scenario.manifest.sessionFormat }),
  })))

  const summary = assertSnapshotCorpusPolicy(inventory)
  expect(inventory.filter(owner => owner.retained !== undefined).sort((a, b) => a.key.localeCompare(b.key)))
    .toEqual([
      { key: 'sdk/multi-turn', selectedVersions: [2], retained: { version: 2, coverage: ['adjacent-migration'] } },
      { key: 'session/empty-response-retry', selectedVersions: [0], retained: { version: 0, coverage: ['retry-failure'] } },
      { key: 'session/error-finish', selectedVersions: [0], retained: { version: 0, coverage: ['retry-failure'] } },
      { key: 'session/muse-manuscript-user-revisions', selectedVersions: [4], retained: { version: 4, coverage: ['retired-tools'] } },
      { key: 'session/muse-manuscript-user-revisions-pwsh', selectedVersions: [4], retained: { version: 4, coverage: ['retired-tools'] } },
      { key: 'session/muse-resident-question', selectedVersions: [4], retained: { version: 4, coverage: ['retired-tools'] } },
      { key: 'session/muse-resident-view', selectedVersions: [4], retained: { version: 4, coverage: ['retired-tools'] } },
      { key: 'session/office-render-tools', selectedVersions: [4], retained: { version: 4, coverage: ['retired-tools'] } },
      { key: 'session/office-render-tools-ptc', selectedVersions: [4], retained: { version: 4, coverage: ['retired-tools'] } },
      { key: 'session/packed-chunks', selectedVersions: [0], retained: { version: 0, coverage: ['packed-row'] } },
      { key: 'session/subagent-multi', selectedVersions: [0, 0, 0], retained: { version: 0, coverage: ['multi-hop', 'shipped-profile'] } },
      { key: 'session/text-turn', selectedVersions: [1], retained: { version: 1, coverage: ['adjacent-migration'] } },
      { key: 'web/cordis-tool-round', selectedVersions: [3], retained: { version: 3, coverage: ['retired-tools'] } },
      { key: 'web/preset-migration', selectedVersions: [2, 2], retained: { version: 2, coverage: ['adjacent-migration'] } },
    ])
  expect(summary.baselineRoles).toBeGreaterThan(0)
  expect(summary).toMatchObject({
    retainedRoles: 17,
    retainedScenarios: 14,
  })
})
