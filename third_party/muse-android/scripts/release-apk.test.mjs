/** Exercise the one-command Android release with local stand-ins for the build, the publisher, npm and curl. */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const source = dirname(fileURLToPath(import.meta.url))
const feedUrl = JSON.parse(readFileSync(join(source, '..', 'mobile', 'muse-gateway.json'), 'utf8')).androidUpdateFeed
const tosNames = ['MUSE_TOS_BUCKET', 'MUSE_TOS_REGION', 'MUSE_TOS_S3_ENDPOINT', 'MUSE_TOS_PUBLIC_BASE_URL', 'MUSE_TOS_PREFIX',
  'VOLCENGINE_ACCESS_KEY_ID', 'VOLCENGINE_SECRET_ACCESS_KEY']
// The fixture's feed and app both start at this version, whatever version the repository's app has reached.
const live = '0.2.1'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'muse-release-apk-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const app = join(root, 'third_party', 'muse-android')
  const mobile = join(app, 'mobile')
  const bin = join(root, 'bin')
  const state = join(root, 'state')
  for (const directory of [join(mobile, 'node_modules'), join(app, 'link', 'node_modules'), join(app, 'scripts'), join(root, 'apps', 'desktop', 'scripts'), bin, state]) {
    mkdirSync(directory, { recursive: true })
  }
  for (const file of ['muse-gateway.json', 'package.json', 'package-lock.json']) copyFileSync(join(source, '..', 'mobile', file), join(mobile, file))
  for (const file of ['package.json', 'package-lock.json']) {
    const value = JSON.parse(readFileSync(join(mobile, file), 'utf8'))
    value.version = live
    if (value.packages) value.packages[''].version = live
    writeFileSync(join(mobile, file), `${JSON.stringify(value, null, 2)}\n`)
  }
  copyFileSync(join(source, 'release-apk.sh'), join(app, 'scripts', 'release-apk.sh'))
  writeFileSync(join(root, '.gitignore'), 'node_modules\nstate\nbin\nout\n')
  writeFileSync(join(app, 'scripts', 'build-apk.sh'), `set -eu
version=$(node -p 'require("${mobile}/package.json").version')
printf '%s|%s|%s\\n' "\${MUSE_RELEASE_SIGNING:-}" "\${MUSE_ORIGIN:-}\${EXPO_PUBLIC_MUSE_ORIGIN:-}" "\${EXPO_PUBLIC_MUSE_UPDATE_FEED:-}" >> "${state}/builds"
mkdir -p "$MUSE_APK_OUT"
printf apk > "$MUSE_APK_OUT/Muse-$version-release-company.apk"
`)
  writeFileSync(join(root, 'apps', 'desktop', 'scripts', 'publish-muse-android.mjs'), `
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync(${JSON.stringify(join(state, 'publishes'))}, args.join(' ') + '\\n')
if (!args.includes('--dry-run')) {
  const version = args[args.indexOf('--version') + 1]
  writeFileSync(${JSON.stringify(join(state, 'feed.json'))}, JSON.stringify({ version, url: 'https://muse.aigc-pipeline.cn/downloads/android/' + version + '/Muse-' + version + '.apk' }))
  if (existsSync(${JSON.stringify(join(state, 'down-after-publish'))})) writeFileSync(${JSON.stringify(join(state, 'feed-down'))}, '')
}
`)
  writeFileSync(join(bin, 'curl'), `#!/bin/sh
out=-
while [ $# -gt 1 ]; do [ "$1" = -o ] && out=$2; shift; done
printf '%s\\n' "$1" >> "${state}/curls"
if [ "$1" = "${feedUrl}" ] && [ -e "${state}/feed-down" ]; then echo 'curl: (28) Operation timed out after 30000 milliseconds' >&2; exit 28; fi
if [ "$1" = "${feedUrl}" ]; then if [ "$out" = - ]; then cat "${state}/feed.json"; else cp "${state}/feed.json" "$out"; fi; fi
`, { mode: 0o755 })
  writeFileSync(join(bin, 'npm'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${state}/npm"\n`, { mode: 0o755 })
  writeFileSync(join(bin, 'ssh'), `#!/bin/sh\nprintf '%s\\n' "$*" >> "${state}/ssh"\n[ ! -e "${state}/master-down" ]\n`, { mode: 0o755 })
  writeFileSync(join(state, 'feed.json'), JSON.stringify({ version: live }))
  writeFileSync(join(state, 'cert'), `SHA256: ${'AB:'.repeat(31)}AB\n`)
  const git = (...args) => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' })
  assert.equal(git('init', '--quiet').status, 0)
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'add', '.')
  assert.equal(git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--quiet', '-m', 'start').status, 0)
  return {
    root, mobile, state, git,
    read: name => existsSync(join(state, name)) ? readFileSync(join(state, name), 'utf8') : '',
    run(...args) { return this.runWith({}, ...args) },
    runWith(extra, ...args) {
      const env = { PATH: `${bin}:${process.env.PATH}`, HOME: root, MUSE_APK_OUT: join(root, 'out'), MUSE_RELEASE_CERT: join(state, 'cert'),
        MUSE_ORIGIN: 'http://127.0.0.1:19611', EXPO_PUBLIC_MUSE_UPDATE_FEED: 'https://example.test/feed.json',
        GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com',
        ...Object.fromEntries(tosNames.map(name => [name, 'fixture'])), ...extra }
      for (const [name, value] of Object.entries(env)) if (value === undefined) delete env[name]
      return spawnSync('sh', [join(app, 'scripts', 'release-apk.sh'), ...args], { encoding: 'utf8', env })
    },
  }
}

test('a malformed version, a changed tree or a version the feed already has stops before anything is built', t => {
  const f = fixture(t)
  for (const bad of [[], ['0.2'], ['0.2.2-rc.1'], ['0.2.2', '--force']]) assert.equal(f.run(...bad).status, 2, bad.join(' '))
  writeFileSync(join(f.mobile, 'App.tsx'), 'changed')
  const dirty = f.run('0.2.2')
  assert.equal(dirty.status, 1)
  assert.match(dirty.stderr, /working tree has changes/u)
  rmSync(join(f.mobile, 'App.tsx'))
  const stale = f.run(live)
  assert.equal(stale.status, 1)
  assert.match(stale.stderr, /already has 0\.2\.1/u)
  assert.equal(f.read('builds'), '')
  assert.equal(f.git('log', '--oneline').stdout.trim().split('\n').length, 1)
})

test('a download feed that cannot be read or is not a feed stops with the cause before anything is built', t => {
  const f = fixture(t)
  writeFileSync(join(f.state, 'feed-down'), '')
  const down = f.run('0.2.2', '--publish')
  assert.equal(down.status, 1)
  assert.match(down.stderr, /^curl: \(28\) Operation timed out after 30000 milliseconds\n/u)
  assert.ok(down.stderr.includes(`could not read the download feed ${feedUrl} (curl's error is above); nothing was uploaded; run the same command again\n`), down.stderr)
  assert.doesNotMatch(down.stderr, /SyntaxError/u)
  rmSync(join(f.state, 'feed-down'))
  for (const [contents, cause] of [['', /the download feed is not JSON/u], ['{"url":"x"}', /the download feed has no version/u]]) {
    writeFileSync(join(f.state, 'feed.json'), contents)
    const bad = f.run('0.2.2')
    assert.equal(bad.status, 1)
    assert.match(bad.stderr, cause)
  }
  assert.equal(f.read('builds'), '')
  assert.equal(f.read('publishes'), '')
  assert.equal(f.git('log', '--oneline').stdout.trim().split('\n').length, 1)
})

test('a feed that cannot be read back after the publish says the publish finished', t => {
  const f = fixture(t)
  writeFileSync(join(f.state, 'down-after-publish'), '')
  const result = f.run('0.2.2', '--publish')
  assert.equal(result.status, 1)
  assert.match(result.stderr, /could not read the download feed .*; the publish above finished; check the feed by hand before running again\n/u)
  assert.doesNotMatch(result.stdout, /is published and/u)
  assert.equal(f.read('publishes').trim().split('\n').length, 2)
})

test('without --publish it commits the version, tests, builds for the company gateway with the release key and only checks', t => {
  const f = fixture(t)
  const result = f.run('0.2.2')
  assert.equal(result.status, 0, result.stderr)
  assert.equal(JSON.parse(readFileSync(join(f.mobile, 'package.json'), 'utf8')).version, '0.2.2')
  const lock = JSON.parse(readFileSync(join(f.mobile, 'package-lock.json'), 'utf8'))
  assert.deepEqual([lock.version, lock.packages[''].version], ['0.2.2', '0.2.2'])
  assert.equal(f.git('log', '-1', '--format=%s').stdout.trim(), 'chore(muse-android): Muse Android 0.2.2')
  assert.equal(f.git('status', '--porcelain').stdout, '')
  assert.match(f.read('npm'), /run typecheck\n.*test\n$/su)
  assert.equal(f.read('builds'), '1||\n')
  const apk = join(f.root, 'out', 'Muse-0.2.2-release-company.apk')
  assert.equal(f.read('publishes'), `--apk ${apk} --version 0.2.2 --cert-sha256 ${'AB:'.repeat(31)}AB --dry-run\n`)
  assert.match(result.stdout, /nothing was uploaded/u)
})

test('with --publish it publishes after the check and reads the feed and the download back', t => {
  const f = fixture(t)
  const result = f.run('0.2.2', '--publish')
  assert.equal(result.status, 0, result.stderr)
  const publishes = f.read('publishes').trim().split('\n')
  assert.equal(publishes.length, 2)
  assert.match(publishes[0], /--dry-run$/u)
  assert.doesNotMatch(publishes[1], /--dry-run/u)
  assert.deepEqual(f.read('curls').trim().split('\n'), [feedUrl, feedUrl, feedUrl, 'https://muse.aigc-pipeline.cn/downloads/android/0.2.2/Muse-0.2.2.apk'])
  assert.deepEqual(JSON.parse(readFileSync(join(f.root, 'out', 'download-before-0.2.2.json'), 'utf8')), { version: live })
  assert.match(result.stdout, /--restore-feed .*download-before-0\.2\.2\.json/u)
  assert.match(result.stdout, /Muse Android 0\.2\.2 is published/u)
})

test('--publish without a TOS setting or the server connection stops before anything is built', t => {
  const f = fixture(t)
  const noKey = f.runWith({ VOLCENGINE_SECRET_ACCESS_KEY: undefined, MUSE_TOS_PREFIX: '' }, '0.2.2', '--publish')
  assert.equal(noKey.status, 1)
  assert.match(noKey.stderr, /needs these TOS settings in this terminal: MUSE_TOS_PREFIX VOLCENGINE_SECRET_ACCESS_KEY\n/u)
  assert.doesNotMatch(noKey.stderr, /fixture/u)
  writeFileSync(join(f.state, 'master-down'), '')
  const offline = f.run('0.2.2', '--publish')
  assert.equal(offline.status, 1)
  assert.match(offline.stderr, /no ssh master connection at .*muse-server-control/u)
  assert.match(f.read('ssh'), /^-S .*\/\.ssh\/muse-server-control -O check root@118\.196\.56\.250\n$/u)
  assert.equal(f.read('builds'), '')
  assert.equal(f.read('publishes'), '')
  assert.equal(f.git('log', '--oneline').stdout.trim().split('\n').length, 1)
})

test('a rerun at the same commit reuses the APK that commit built, and a new commit builds again', t => {
  const f = fixture(t)
  assert.equal(f.run('0.2.2').status, 0)
  const again = f.run('0.2.2')
  assert.equal(again.status, 0, again.stderr)
  assert.match(again.stdout, /reusing .*Muse-0\.2\.2-release-company\.apk, built at this commit/u)
  assert.equal(f.read('builds'), '1||\n')
  assert.equal(f.read('publishes').trim().split('\n').length, 2)
  writeFileSync(join(f.mobile, 'App.tsx'), 'changed')
  f.git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'add', '.')
  f.git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '--quiet', '-m', 'fix')
  assert.equal(f.run('0.2.2').status, 0)
  assert.equal(f.read('builds'), '1||\n1||\n')
})
