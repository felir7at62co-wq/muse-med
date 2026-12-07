import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmod, copyFile, mkdir, mkdtemp, readFile, readlink, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// Rewrite every target path at the ssh stub. Service commands never run against this machine.
const fakeSsh = String.raw`#!/usr/bin/env node
const { readFileSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
if (process.argv.includes('-O')) process.exit(0)
const command = process.argv.at(-1)
const rewrite = text => text.replace(/\/root\/stage-console|\/(?:opt|etc)\/|\/var\/lib\//g, path => process.env.CONSOLE_FIXTURE + path)
let result
if (command === 'bash -s') {
  result = spawnSync('bash', ['-s'], { input: rewrite(readFileSync(0, 'utf8')), stdio: ['pipe', 'inherit', 'inherit'] })
} else if (command.startsWith('bash -c ')) {
  result = spawnSync('bash', ['-c', rewrite(command)], { stdio: 'inherit' })
}
process.exit(result?.status ?? 1)
`

const fakeInstall = String.raw`#!/usr/bin/env node
const { spawnSync } = require('node:child_process')
const inputs = process.argv.slice(2)
const args = []
while (inputs.length) {
  const arg = inputs.shift()
  if (arg === '-o' || arg === '-g') inputs.shift()
  else args.push(arg)
}
process.exit(spawnSync('/usr/bin/install', args, { stdio: 'inherit' }).status ?? 1)
`

const fakeMove = String.raw`#!/usr/bin/env node
const { renameSync } = require('node:fs')
const { spawnSync } = require('node:child_process')
const args = process.argv.slice(2)
if (args[0] === '-T') renameSync(args[1], args[2])
else process.exit(spawnSync('/bin/mv', args, { stdio: 'inherit' }).status ?? 1)
`

const fakeSystemctl = String.raw`#!/usr/bin/env bash
[ -n "$FAKE_ACTIVE" ] || FAKE_ACTIVE=active
case "$1" in
 is-active) printf '%s\n' "$FAKE_ACTIVE"; [ "$FAKE_ACTIVE" = active ] ;;
 show) printf '%s/etc/systemd/system/muse-console-export.service\n' "$CONSOLE_FIXTURE" ;;
 restart) printf '%s\n' "$@" >> "$CONSOLE_FIXTURE/restarts" ;;
 *) exit 0 ;;
esac
`

// Keep what the config check was given: the env file and the knowledge sources file it names.
const fakeConfigCheck = String.raw`#!/usr/bin/env bash
for arg in "$@"; do
 case "$arg" in EnvironmentFile=*console.check.env)
  env_file=$(printf '%s' "$arg" | /usr/bin/sed 's/^EnvironmentFile=//'); cp "$env_file" "$CONSOLE_FIXTURE/config-check.env"
  sources=$(/usr/bin/sed -n 's/^MUSE_CONSOLE_KNOWLEDGE_SOURCES=//p' "$env_file"); [ -z "$sources" ] || cp "$sources" "$CONSOLE_FIXTURE/config-check-sources.json" ;;
 esac
done
if [ "$FAKE_CONFIG_FAIL" = 1 ]; then echo config-error >&2; exit 23; fi
echo config-ok
`

const fakeSed = String.raw`#!/usr/bin/env bash
if [ "$1" = -i ]; then
 shift
 /usr/bin/sed "$1" "$2" > "$2.tmp" && /bin/mv "$2.tmp" "$2"
else
 exec /usr/bin/sed "$@"
fi
`

async function fixture(t) {
 const dir = await mkdtemp(join(tmpdir(), 'console-release-'))
 t.after(() => rm(dir, { recursive: true, force: true }))
 const root = join(dir, 'remote'), bin = join(dir, 'bin'), repo = join(dir, 'repo'), kit = join(repo, 'deploy/console')
 const app = join(repo, 'services/muse-console'), releases = join(root, 'opt/muse/console/releases')
 await Promise.all([bin, kit, join(app, 'deploy'), join(releases, 'old'), join(root, 'etc/muse-console'), join(root, 'etc/systemd/system'),
  join(root, 'opt/muse/runtime/node/bin'), join(root, 'var/lib/muse-console/scripts'), join(repo, 'download')].map(path => mkdir(path, { recursive: true })))
 const noop = '#!/bin/sh\nexit 0\n'
 const fakes = {
  ssh: fakeSsh, install: fakeInstall, mv: fakeMove, systemctl: fakeSystemctl, 'systemd-run': fakeConfigCheck, sed: fakeSed,
  curl: '#!/bin/sh\nprintf "%s" "${FAKE_HTTP:-401}"\nexit "${FAKE_CURL_STATUS:-0}"\n',
  sleep: noop, flock: noop, chown: noop, chgrp: noop,
 }
 for (const [name, content] of Object.entries(fakes)) await writeFile(join(bin, name), content, { mode: 0o755 })
 await writeFile(join(root, 'opt/muse/runtime/node/bin/node'), noop, { mode: 0o755 })
 const env = {
  PATH: bin + ':' + process.env.PATH, HOME: dir, TMPDIR: dir, CONSOLE_FIXTURE: root, MUSE_RELEASE_SERVER: 'root@fixture.test',
  DOWNLOAD_DIR: join(repo, 'download'),
 }
 const git = (...args) => {
  const result = spawnSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', ...args],
   { cwd: repo, env, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  return result.stdout.trim()
 }
 const service = 'muse-console-export.service'
 const live = { current: join(root, 'opt/muse/console/current'), env: join(root, 'etc/muse-console/console.env'), unit: join(root, 'etc/systemd/system', service) }
 await symlink('releases/old', live.current)
 await writeFile(live.env, 'MUSE_CONSOLE_CONNECTORS=true\n')
 await writeFile(live.unit, 'old unit\n')
 await writeFile(join(root, 'etc/muse-console/roles.json'), '{}\n')
 await writeFile(join(repo, 'download/index.html'), '<!doctype html>\n')
 await writeFile(join(kit, 'console.env'), 'MUSE_CONSOLE_CONNECTORS=true\nMUSE_CONSOLE_ROLES_FILE=/etc/muse-console/roles.json\nMUSE_CONSOLE_KNOWLEDGE_SOURCES=/etc/muse-console/knowledge-sources.json\n')
 await writeFile(join(kit, 'knowledge-sources.json'), '{"version":1,"sources":[]}\n')
 await writeFile(join(kit, '20-console-v2.conf'), '[Service]\n')
 const script = join(kit, 'release.sh')
 await copyFile(process.env.CONSOLE_RELEASE_TEST_SCRIPT ?? new URL('./release.sh', import.meta.url), script)
 await chmod(script, 0o755)
 await writeFile(join(app, 'server.mjs'), 'export default 1\n')
 for (const unit of [service, 'muse-console-scripts-copy.service', 'muse-console-scripts-copy.timer', 'muse-console-knowledge-copy.service',
  'muse-console-knowledge-copy.timer', 'knowledge-copy.sh']) await writeFile(join(app, 'deploy', unit), unit + ' for first release\n')
 git('init', '--quiet')
 git('add', '.')
 git('commit', '--quiet', '--no-gpg-sign', '-m', 'first release')
 const first = git('rev-parse', 'HEAD')
 await writeFile(join(app, 'deploy', service), 'unit for second release\n')
 git('commit', '--quiet', '--no-gpg-sign', '-am', 'second release')
 const second = git('rev-parse', 'HEAD')
 const release = (args, flags = {}) => spawnSync('bash', [script, ...args], { cwd: repo, env: { ...env, ...flags }, encoding: 'utf8', timeout: 20_000 })
 const success = (args, flags) => {
  const result = release(args, flags)
  assert.equal(result.status, 0, result.stderr)
  return result.stdout
 }
 const rejected = (args, message, flags) => {
  const result = release(args, flags)
  assert.ok(Number.isInteger(result.status), result.error?.message)
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, message)
 }
 return { root, live, first, second, release, success, rejected }
}

test('switch uses the verified configuration and units for its own commit', async t => {
 const f = await fixture(t)
 f.success(['stage', f.first.slice(0, 10)], { CONNECTORS: 'false' })
 f.success(['stage', f.second], { CONNECTORS: 'true' })
 assert.match(f.success(['switch', f.first]), /active=active local=401/)
 assert.match(await readFile(f.live.env, 'utf8'), /^MUSE_CONSOLE_CONNECTORS=false$/m)
 assert.equal(await readFile(f.live.unit, 'utf8'), 'muse-console-export.service for first release\n')
})

test('stage checks the staged knowledge sources and switch installs them with the copy units, and the copy script outside the releases', async t => {
 const f = await fixture(t)
 f.success(['stage', f.first])
 const checked = await readFile(join(f.root, 'config-check.env'), 'utf8')
 assert.match(checked, new RegExp('^MUSE_CONSOLE_KNOWLEDGE_SOURCES=' + f.root + '/etc/muse-console/\\.knowledge\\.check\\.\\w+$', 'm'))
 assert.equal(await readFile(join(f.root, 'config-check-sources.json'), 'utf8'), '{"version":1,"sources":[]}\n')
 const out = f.success(['switch', f.first])
 assert.match(out, /^knowledge-copied 0$/m)
 assert.match(out, /^knowledge-timer-on$/m)
 assert.equal(await readFile(join(f.root, 'etc/muse-console/knowledge-sources.json'), 'utf8'), '{"version":1,"sources":[]}\n')
 // The ssh stub moves every /etc path into the fixture, the installed env file's contents too.
 assert.ok((await readFile(f.live.env, 'utf8')).split('\n').includes('MUSE_CONSOLE_KNOWLEDGE_SOURCES=' + join(f.root, 'etc/muse-console/knowledge-sources.json')))
 for (const unit of ['muse-console-knowledge-copy.service', 'muse-console-knowledge-copy.timer'])
  assert.equal(await readFile(join(f.root, 'etc/systemd/system', unit), 'utf8'), unit + ' for first release\n')
 const copier = join(f.root, 'opt/muse/console/libexec/knowledge-copy.sh')
 assert.equal(await readFile(copier, 'utf8'), 'knowledge-copy.sh for first release\n')
 assert.equal((await stat(copier)).mode & 0o777, 0o755)
})

test('a failed config check leaves no usable staging receipt for that commit', async t => {
 const f = await fixture(t)
 f.success(['stage', f.first])
 f.rejected(['stage', f.first], /config-error/, { FAKE_CONFIG_FAIL: '1' })
 f.rejected(['switch', f.first], /no verified staging/)
 assert.equal(await readlink(f.live.current), 'releases/old')
 assert.deepEqual((await readdir(join(f.root, 'etc/muse-console'))).filter(name => name.startsWith('.roles.check') || name.startsWith('.knowledge.check')), [])
})

test('switch refuses unstaged commits and changes to verified stage files', async t => {
 const f = await fixture(t)
 f.success(['stage', f.first])
 await mkdir(join(f.root, 'opt/muse/console/releases', '20261127-console-' + f.second.slice(0, 10)))
 f.rejected(['switch', f.second], /no verified staging/)
 await writeFile(join(f.root, 'root/stage-console', f.first, 'console.env'), 'MUSE_CONSOLE_CONNECTORS=false\n')
 f.rejected(['switch', f.first], /no verified staging/)
 assert.equal(await readlink(f.live.current), 'releases/old')
})

test('switch, rollback and both connector actions propagate failed health checks', async t => {
 const f = await fixture(t)
 f.success(['stage', f.first])
 const flags = { FAKE_HTTP: '503' }
 for (const action of [['switch', f.first], ['rollback'], ['connectors-on'], ['connectors-off']]) {
  f.rejected(action, /console health check failed: active=active local=503/, flags)
 }
 f.rejected(['connectors-on'], /active=inactive local=401/, { FAKE_ACTIVE: 'inactive' })
 f.rejected(['connectors-off'], /active=active local=000/, { FAKE_CURL_STATUS: '7' })
 assert.match(f.success(['connectors-off']), /active=active local=401/)
})
