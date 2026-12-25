/** Check community packages built for Desktop, Cloud Bot and individual sources. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'
import { selectCommunitySources } from './source-selection.mjs'
import { resolvePnpmEntrypoint } from '../../scripts/pnpm-entrypoint.mjs'
import { hostRuntimeCompatibility, reviewedHostPackageVersion, reviewedHostVersion } from './compatibility/host-runtime.mjs'

const sha256 = buffer => createHash('sha256').update(buffer).digest('hex')

/** Offset of the first differing byte, or the shared length when one buffer is a prefix of the other. */
function firstDifference(actual, expected) {
  const shared = Math.min(actual.length, expected.length)
  for (let offset = 0; offset < shared; offset += 1) if (actual[offset] !== expected[offset]) return offset
  return shared
}

/**
 * Create the two output directories one reproducible-build comparison needs.
 *
 * Both outputs must sit at the SAME directory depth: `build.mjs` stages every build in a
 * `.source-build-*` directory inside `--out` and links the toolchain into it with junctions, and
 * rolldown records every module it inlines in a `//#region` comment naming the file. Those paths
 * leave the staging tree for the checkout, so they are written relative to the emitted file (or
 * absolute when output and checkout sit on different Windows drives, which is why this only
 * reproduces with both on one drive). One extra `--out` level adds one `../` to each of the four
 * bundled `@heroicons/react` comments in the Codex client bundle, and the two tarballs then differ
 * in `lib/client.js` alone. Two `mkdtempSync` siblings under the OS temp root keep the depth equal;
 * nesting the second output inside the first cannot.
 *
 * @param {string} label Prefix naming the fixtures the two directories belong to.
 * @returns {[string, string]} The first and second output directories.
 */
function sameDepthOutputs(label) {
  return [
    mkdtempSync(join(tmpdir(), `${label}-first-`)),
    mkdtempSync(join(tmpdir(), `${label}-second-`)),
  ]
}

/**
 * Assert that two builds produced byte-identical bytes, by length and then SHA-256.
 *
 * The digests are compared before anything renders the buffers: `assert.deepEqual` on two
 * multi-hundred-kilobyte Buffers builds a full diff when they differ, and that allocation is what
 * fails first (`RangeError: Array buffer allocation failed` for the plugin tarballs), so the
 * reported error hides the byte difference the assertion exists to show. Equal length plus equal
 * SHA-256 is the byte-identical criterion this file needs, and the offset is reported on a digest
 * mismatch so the differing byte can be read without a diff of the whole archive.
 *
 * @param {Buffer} actual Bytes of the second build.
 * @param {Buffer} expected Bytes of the first build.
 * @param {string} message Failure label naming the tarball and the property under test.
 */
function assertSameBytes(actual, expected, message) {
  const actualDigest = sha256(actual)
  const expectedDigest = sha256(expected)
  assert.equal(actual.length, expected.length, `${message}: length ${actual.length} != ${expected.length} (sha256 ${actualDigest} != ${expectedDigest})`)
  assert.equal(actualDigest, expectedDigest, `${message}: sha256 ${actualDigest} != ${expectedDigest} (length ${actual.length}, first difference at offset ${firstDifference(actual, expected)})`)
}

const root = resolve(import.meta.dirname, '../..')
const pins = JSON.parse(readFileSync(join(import.meta.dirname, 'sources.json'), 'utf8'))
const codexRuntimePath = join(import.meta.dirname, 'dsh-codex-subscription/src/subagent-runtime.js')
const pinnedCodexRuntime = readFileSync(codexRuntimePath, 'utf8')
const originals = new Map(Object.keys(pins).map(directory => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dirname, directory, 'package.json'), 'utf8'))
  return [directory, manifest]
}))

function assertAccountRemotePayload(entries, manifest) {
  assert.deepEqual(entries.split(/\r?\n/u).filter(path => path.startsWith('package/lib/') && !path.endsWith('/')).sort(), [
    'package/lib/index.js', 'package/lib/muse-desktop-tunnel.mjs', 'package/lib/remote.mjs',
    'package/lib/upstream/session-strip.js', 'package/lib/upstream/tunnel-client.mjs',
  ])
  assert.equal(manifest.exports['./remote'], './lib/remote.mjs')
  assert.equal(manifest.dsh.client, undefined)
  assert.deepEqual(Object.keys(manifest.dependencies).sort(), ['@deepseek-ai/dsh-muse-account', '@xmanrui/dsh-im', 'ws'])
  assert.equal(manifest.devDependencies, undefined)
}

for (const [label, args, message] of [
  ['an unknown source', ['--only', '../unlisted'], /unknown source/u],
  ['an unknown target', ['--target', 'cloud'], /unknown target/u],
  ['a source combined with a profile', ['--only', 'ds-bot', '--target', 'cloud-bot'], /cannot be combined/u],
  ['conflicting targets', ['--target', 'desktop', '--target', 'cloud-bot'], /at most once/u],
  ['multiple sources', ['--only', 'deep-view', '--only', 'ds-bot'], /at most once/u],
]) {
  test(`rejects ${label} before installing the toolchain`, () => {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, 'build.mjs'), ...args, '--out', 'unused'],
      { encoding: 'utf8', env: { ...process.env, npm_execpath: '' } })
    assert.equal(result.status, 1)
    assert.match(result.stderr, message)
  })
}

test('builds the current subscriptions artifact through native Node preloads', () => {
  const output = mkdtempSync(join(tmpdir(), 'muse-subscriptions-preload-'))
  try {
    const pnpm = resolvePnpmEntrypoint(join(root, 'node_modules/pnpm/package.json'))
    const result = spawnSync(process.execPath,
      [pnpm, '--dir', join(root, 'third_party/plugins/toolchain'), 'run', 'build',
        '--only', 'dsh-plugin-subscriptions', '--out', output],
      { cwd: root, stdio: 'inherit' })
    assert.equal(result.status, 0)
    assert.deepEqual(readdirSync(output).filter(file => file.endsWith('.tgz')), ['dsh-plugin-subscriptions-0.9.12.tgz'])
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})

// Scoped packages such as @nagi-ovo/dsh-visualize have different source, tarball and manifest names.
function assertPackedSources(output, sources) {
  const tarballs = readdirSync(output).filter(file => file.endsWith('.tgz')).sort()
  const remaining = new Map(sources.map(directory => [originals.get(directory).name, directory]))
  const optionalPackages = Object.keys(pins).filter(name => pins[name].desktop === false).map(name => originals.get(name).name)
  assert.equal(tarballs.length, sources.length)
  for (const tarball of tarballs) {
    const list = spawnSync('tar', ['-tzf', join(output, tarball)], { encoding: 'utf8' })
    assert.equal(list.status, 0)
    assert.match(list.stdout, /package\/LICENSE/)
    assert.match(list.stdout, /package\/SOURCE.json/)
    const packedManifest = spawnSync('tar', ['-xOzf', join(output, tarball), 'package/package.json'], { encoding: 'utf8' })
    assert.equal(packedManifest.status, 0)
    const manifest = JSON.parse(packedManifest.stdout)
    assert.ok(list.stdout.split(/\r?\n/).includes(`package/${manifest.main.replace(/^\.\//u, '')}`))
    const directory = remaining.get(manifest.name)
    assert.ok(directory, `unexpected or duplicate community package: ${manifest.name}`)
    remaining.delete(manifest.name)
    const original = originals.get(directory)
    assert.equal(manifest.version, pins[directory].version)
    assert.deepEqual(manifest.scripts, {})
    if (manifest.name === 'muse-hongguo-search') {
      assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-tools'], reviewedHostVersion)
      assert.match(list.stdout, /package\/src\/index.js/)
      assert.doesNotMatch(list.stdout, /node_modules|\.env|\.git\//)
    }
    if (manifest.name === 'dsh-skill-mcp-panel') {
      assert.equal(manifest.bin, undefined)
      assert.match(list.stdout, /package\/lib\/client.js/)
      const entry = spawnSync('tar', ['-xOzf', join(output, tarball), 'package/lib/index.js'], { encoding: 'utf8' })
      assert.equal(entry.status, 0)
      assert.doesNotMatch(entry.stdout, /ensureGlobalShim|global-shim/)
    }
    if (manifest.name === '@wenbin_wb/dsh-bridge') assertAccountRemotePayload(list.stdout, manifest)
    for (const [dependency, range] of Object.entries(original.peerDependencies ?? {})) {
      if (dependency === '@deepseek-ai/dsh-invariants' || (manifest.name === 'ds-bot' && dependency === '@deepseek-ai/dsh-web')) {
        assert.equal(manifest.peerDependencies[dependency], undefined)
        continue
      }
      const version = reviewedHostPackageVersion(dependency)
      const expected = dependency === '@earendil-works/pi-ai' ? '1.3.0'
        : version && !range.split(' || ').includes(version) ? `${range} || ${version}` : range
      assert.equal(manifest.peerDependencies[dependency], expected)
    }
    for (const section of ['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies']) {
      assert.equal(manifest[section]?.['@deepseek-ai/dsh-invariants'], undefined)
      if (pins[directory].desktop !== false && section !== 'devDependencies') {
        for (const name of optionalPackages) {
          assert.equal(manifest[section]?.[name], undefined, `${manifest.name} pulls in ${name} through ${section}`)
        }
      }
    }
    const sourceMetadata = spawnSync('tar', ['-xOzf', join(output, tarball), 'package/SOURCE.json'], { encoding: 'utf8' })
    assert.equal(sourceMetadata.status, 0)
    const metadata = JSON.parse(sourceMetadata.stdout)
    assert.deepEqual(metadata.upstream, pins[directory])
    assert.deepEqual(metadata.hostRuntimeCompatibility, hostRuntimeCompatibility)
    if (manifest.name === 'dsh-skill-mcp-panel') {
      assert.deepEqual(metadata.compatibilityOverlay, {
        builtInConnections: 1, globalCliShim: false, sharedAgentSkills: false,
        preserveSavedSkills: true, pluginUpdateChecks: false, pluginUpdateNotices: false,
      })
    }
    const entries = value => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(entries) : []
    for (const entry of entries(manifest.exports).filter(entry => !entry.includes('*'))) {
      assert.ok(list.stdout.split(/\r?\n/).includes(`package/${entry.replace(/^\.\//, '')}`), `${tarball} omits ${entry}`)
    }
    if (manifest.name === 'dsh-codex-subscription') {
      assert.match(list.stdout, /package\/lib\/client.js/)
      assert.match(list.stdout, /package\/lib\/sketch-psd-worker.js/)
      assert.match(list.stdout, /package\/THIRD_PARTY_NOTICES.md/)
      assert.equal(readFileSync(codexRuntimePath, 'utf8'), pinnedCodexRuntime)
      assert.match(pinnedCodexRuntime, /SUBAGENT_RUNTIME_VERSION = '0\.1\.5-rc\.3'/)
      const runtime = spawnSync('tar', ['-xOzf', join(output, tarball), 'package/lib/index.js'], { encoding: 'utf8' })
      assert.equal(runtime.status, 0)
      assert.ok(runtime.stdout.includes(reviewedHostVersion))
      assert.doesNotMatch(runtime.stdout, /0\.1\.5-rc\.3/)
      assert.match(runtime.stdout, /codexFilesystemPath/)
      assert.deepEqual(metadata.compatibilityOverlay, {
        subagentRuntimeVersion: reviewedHostVersion, piAiVersion: '1.3.0', piAiCatalogFixtures: true, codexCliVersion: '0.153.4', codexAsarUnpack: true, authenticatedModelList: true, opaqueModelMenus: true, viewportAnchoredModelMenus: true,
      })
    }
  }
  assert.deepEqual([...remaining.keys()], [])
  return tarballs
}

test('builds every desktop plugin with its declared runtime entries and notices', () => {
  const [first, second] = sameDepthOutputs('muse-all-plugins')
  try {
    const result = spawnSync(process.execPath, [join(root, 'third_party/plugins/build.mjs'), '--out', first], { cwd: root, stdio: 'inherit' })
    assert.equal(result.status, 0)
    const repeated = spawnSync(process.execPath, [join(root, 'third_party/plugins/build.mjs'), '--out', second], { cwd: root, stdio: 'inherit' })
    assert.equal(repeated.status, 0)
    const tarballs = assertPackedSources(first, selectCommunitySources(pins))
    assert.deepEqual(readdirSync(second).filter(file => file.endsWith('.tgz')).sort(), tarballs)
    for (const tarball of tarballs) assertSameBytes(readFileSync(join(second, tarball)), readFileSync(join(first, tarball)), `${tarball} must reproduce from clean source`)
  } finally {
    rmSync(first, { recursive: true, force: true })
    rmSync(second, { recursive: true, force: true })
  }
})

for (const [option, value, sources] of [
  ['--target', 'cloud-bot', [...selectCommunitySources(pins), 'deep-view', 'dsh-visualize', 'ds-bot']],
  ['--only', 'deep-view', ['deep-view']],
  ['--only', 'dsh-visualize', ['dsh-visualize']],
]) {
  test(`builds the exact source set for ${option} ${value} in one invocation`, () => {
    const output = mkdtempSync(join(tmpdir(), `muse-${value}-build-`))
    try {
      const result = spawnSync(process.execPath,
        [join(import.meta.dirname, 'build.mjs'), option, value, '--out', output],
        { cwd: root, stdio: 'inherit' })
      assert.equal(result.status, 0)
      assertPackedSources(output, sources)
    } finally {
      rmSync(output, { recursive: true, force: true })
    }
  })
}

test('builds only account remote transport without the retired Feishu payload', () => {
  const output = mkdtempSync(join(tmpdir(), 'muse-account-remote-build-'))
  try {
    const result = spawnSync(process.execPath,
      [join(import.meta.dirname, 'build.mjs'), '--only', 'dsh-bridge', '--out', output],
      { cwd: root, stdio: 'inherit' })
    assert.equal(result.signal, null, 'account remote build finishes without a signal')
    assert.equal(result.status, 0, 'account remote build succeeds')
    const tarball = join(output, readdirSync(output).find(file => file.endsWith('.tgz')))
    const list = spawnSync('tar', ['-tzf', tarball], { encoding: 'utf8' })
    assert.equal(list.status, 0)
    const manifest = spawnSync('tar', ['-xOzf', tarball, 'package/package.json'], { encoding: 'utf8' })
    assert.equal(manifest.status, 0)
    assertAccountRemotePayload(list.stdout, JSON.parse(manifest.stdout))
    assert.match(list.stdout, /package\/LICENSE/u)
    assert.match(list.stdout, /package\/SOURCE.json/u)
    assert.doesNotMatch(list.stdout, /package\/(?:client|locale|scripts)\//u)
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})

test('builds ffmpeg twice from source into identical licensed tarballs', () => {
  const [first, second] = sameDepthOutputs('muse-plugin-build-test')
  try {
    for (const output of [first, second]) {
      const result = spawnSync(process.execPath, [join(root, 'third_party/plugins/build.mjs'), '--only', 'dsh-ffmpeg', '--out', output], { cwd: root, stdio: 'inherit' })
      assert.equal(result.status, 0, 'source build must succeed')
    }
    const files = [first, second].map(output => join(output, readdirSync(output).find(file => file.endsWith('.tgz'))))
    assertSameBytes(readFileSync(files[1]), readFileSync(files[0]), 'dsh-ffmpeg must reproduce from clean source')
    const list = spawnSync('tar', ['-tzf', files[0]], { encoding: 'utf8' })
    assert.equal(list.status, 0)
    assert.match(list.stdout, /package\/lib\/index.js/)
    assert.match(list.stdout, /package\/LICENSE/)
    assert.match(list.stdout, /package\/cordis.patch.yml/)
    assert.doesNotMatch(list.stdout, /node_modules|\.env|\.git\//)
  } finally {
    rmSync(first, { recursive: true, force: true })
    rmSync(second, { recursive: true, force: true })
  }
})

test('builds opaque Codex picker surfaces without inheriting workspace module lookup', () => {
  const output = mkdtempSync(join(tmpdir(), 'muse-codex-menu-build-'))
  const retainedStylesPath = join(import.meta.dirname, 'dsh-codex-subscription/src/client-styles.js')
  const retainedStyles = readFileSync(retainedStylesPath, 'utf8')
  try {
    const result = spawnSync(process.execPath,
      [join(import.meta.dirname, 'build.mjs'), '--only', 'dsh-codex-subscription', '--out', output],
      { cwd: root, stdio: 'inherit', env: { ...process.env, NODE_PATH: join(root, 'node_modules') } })
    assert.equal(result.signal, null, 'Codex staging build finishes without a signal')
    assert.equal(result.status, 0, 'Codex staging build succeeds')
    const [file] = assertPackedSources(output, ['dsh-codex-subscription'])
    const tarball = join(output, file)
    const client = spawnSync('tar', ['-xOzf', tarball, 'package/lib/client.js'], { encoding: 'utf8' })
    assert.equal(client.signal, null)
    assert.equal(client.status, 0)
    for (const selector of ['.codexModelSelectMenu,.codexModelSelectSubmenu', '.codexModelSelectGroupTitle']) {
      const start = client.stdout.indexOf(`${selector}{`)
      assert.ok(start >= 0, 'built picker selector exists: ' + selector)
      const rule = client.stdout.slice(start).split('}')[0]
      assert.match(rule, /background:var\(--dsw-alias-bg-base\);/)
      assert.doesNotMatch(rule, /--dsw-specific-menu|backdrop-filter/)
    }
    assert.match(client.stdout, /\.codexModelSelectSubmenu\{position:static;/)
    assert.doesNotMatch(client.stdout, /useAnchoredPosition\(/)
    assert.match(client.stdout, /positionAnchor: anchorName/)
    assert.match(client.stdout, /modelBack/)
    assert.equal(readFileSync(retainedStylesPath, 'utf8'), retainedStyles)
  } finally {
    rmSync(output, { recursive: true, force: true })
  }
})
