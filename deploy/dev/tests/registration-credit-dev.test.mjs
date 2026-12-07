// The dev registration-credit runner (deploy/dev/server/registration-credit-dev.mjs) with a stand-in worker and process lookups.
// Run with `node --test deploy/dev/tests/*.test.mjs`.
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { devRegistrationSource, main, summary } from '../server/registration-credit-dev.mjs'

const STORE = Buffer.from('export const store = 1;\n')
const DIGEST = createHash('sha256').update(STORE).digest('hex')
const CONFIG = {
  unit: 'muse-dev-gateway.service',
  accountFile: '/var/lib/muse-dev/gateway/accounts.json',
  ledgerFile: '/var/lib/muse-dev/gateway/credit/credit.sqlite',
  trustedStoreSha256: [DIGEST],
}

function io({ pids = ['4242', '4242'], ledger = { isFile: () => true, isSymbolicLink: () => false } } = {}) {
  const calls = { exec: [], load: [] }
  const queue = [...pids]
  return {
    calls,
    exec: async (command, args) => { calls.exec.push([command, ...args]); return { stdout: (queue.shift() ?? '0') + '\n' } },
    readLink: async path => { assert.equal(path, '/proc/4242/cwd'); return '/opt/muse/dev/releases/R/platform/gateway/services/muse-accounts' },
    read: async path => { assert.match(path, /\/store\.mjs$/); return STORE },
    stat: async path => { assert.equal(path, CONFIG.ledgerFile); if (!ledger) throw Object.assign(Error('missing'), { code: 'ENOENT' }); return ledger },
    load: async path => { calls.load.push(path); return { path } },
  }
}

test('finds the dev gateway and loads its store and ledger modules', async () => {
  const fake = io()
  const source = await devRegistrationSource(CONFIG, fake)
  assert.deepEqual(fake.calls.exec[0], ['systemctl', 'show', 'muse-dev-gateway.service', '-p', 'MainPID', '--value'])
  assert.equal(fake.calls.exec.length, 2)
  assert.deepEqual(fake.calls.load, [
    '/opt/muse/dev/releases/R/platform/gateway/services/muse-accounts/store.mjs',
    '/opt/muse/dev/releases/R/platform/gateway/services/muse-accounts/credit-store.mjs',
  ])
  assert.equal(source.gatewayPid, 4242)
  assert.equal(source.accountFile, CONFIG.accountFile)
  assert.equal(source.ledgerFile, CONFIG.ledgerFile)
  assert.equal(source.storeSha256, DIGEST)
  assert.equal(source.storeTrustedByProduction, true)
  assert.equal((await devRegistrationSource({ ...CONFIG, trustedStoreSha256: [] }, io())).storeTrustedByProduction, false)
})

test('reads only a dev gateway unit and absolute dev files', async () => {
  await assert.rejects(devRegistrationSource({ ...CONFIG, unit: 'muse-minimal-accounts.service' }, io()), /only a muse-dev-\* gateway unit/)
  await assert.rejects(devRegistrationSource({ ...CONFIG, ledgerFile: 'credit.sqlite' }, io()), /absolute account and ledger files/)
})

test('stops when the gateway is down, restarted during the lookup, or has no ledger yet', async () => {
  await assert.rejects(devRegistrationSource(CONFIG, io({ pids: ['0'] })), /not running/)
  await assert.rejects(devRegistrationSource(CONFIG, io({ pids: ['4242', '4343'] })), /restarted during the lookup/)
  await assert.rejects(devRegistrationSource(CONFIG, io({ ledger: { isFile: () => false, isSymbolicLink: () => false } })), /ledger does not exist/)
})

test('the summary keeps counts and short values only', () => {
  assert.deepEqual(summary({ scanned: 3, granted: 1, ok: true, phase: 'active', receipts: [{ id: 1 }], source: '/x', note: 'n'.repeat(81), nested: { a: 1 } }, false),
    { scanned: 3, granted: 1, ok: true, phase: 'active', storeTrustedByProduction: false })
})

async function fixture(t, workerBody) {
  const dir = await mkdtemp(join(tmpdir(), 'dev-registration-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const worker = join(dir, 'registration-credit-worker.mjs'), config = join(dir, 'config.json'), status = join(dir, 'status', 'status.json')
  await writeFile(worker, workerBody)
  await writeFile(config, JSON.stringify({ ...CONFIG, reconcileMs: 1000, statusFile: status, activity: { id: 'week' } }))
  return { worker, config, status }
}

test('--once runs the worker scan with the dev source and records its summary', async t => {
  const { worker, config, status } = await fixture(t, `export async function runRegistrationCreditScan(config, { resolveSource }) {
    const source = await resolveSource()
    return { activity: config.activity.id, gatewayPid: source.gatewayPid, scanned: 2, receipts: ['secret-ish'] }
  }\n`)
  const lines = []
  await main(['--worker', worker, '--config', config, '--once'], {
    source: async c => { assert.equal(c.unit, 'muse-dev-gateway.service'); return { gatewayPid: 4242, storeTrustedByProduction: true } },
    log: line => lines.push(line),
  })
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^\[registration-credit-dev\] \{/)
  const saved = JSON.parse(await readFile(status, 'utf8'))
  assert.equal(saved.activity, 'week')
  assert.equal(saved.gatewayPid, 4242)
  assert.equal(saved.scanned, 2)
  assert.equal(saved.storeTrustedByProduction, true)
  assert.equal('receipts' in saved, false)
  assert.equal(JSON.stringify(JSON.parse(lines[0].slice(lines[0].indexOf('{')))), JSON.stringify(saved))
})

test('a failed scan stops the runner', async t => {
  const { worker, config } = await fixture(t, 'export async function runRegistrationCreditScan() { throw Error("ledger locked") }\n')
  await assert.rejects(main(['--worker', worker, '--config', config], { source: async () => ({}), log: () => {} }), /ledger locked/)
})

test('refuses bad arguments, settings, and a worker without the scan', async t => {
  const { worker, config } = await fixture(t, 'export const nothing = 1\n')
  await assert.rejects(main(['--config', config, '--worker', worker]), /Usage/)
  await assert.rejects(main(['--worker', 'relative.mjs', '--config', config]), /Usage/)
  await assert.rejects(main(['--worker', worker, '--config', config, '--twice']), /Usage/)
  await assert.rejects(main(['--worker', worker, '--config', config, '--once']), /no runRegistrationCreditScan/)
  await writeFile(config, JSON.stringify({ ...CONFIG, reconcileMs: 10, statusFile: '/tmp/x.json' }))
  await assert.rejects(main(['--worker', worker, '--config', config, '--once']), /Invalid dev runner settings/)
})

test('the command scans every reconcileMs and stops cleanly on SIGTERM', async t => {
  const { worker, config, status } = await fixture(t, 'let n = 0\nexport async function runRegistrationCreditScan() { return { scan: ++n } }\n')
  const child = spawn(process.execPath, [fileURLToPath(new URL('../server/registration-credit-dev.mjs', import.meta.url)), '--worker', worker, '--config', config],
    { stdio: ['ignore', 'pipe', 'pipe'] })
  t.after(() => child.kill('SIGKILL'))
  let out = ''
  await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => { out += chunk; if (out.split('\n').filter(Boolean).length >= 2) resolve() })
    child.once('exit', code => reject(Error('exited early with ' + code)))
  })
  child.kill('SIGTERM')
  const [code] = await once(child, 'exit')
  assert.equal(code, 0)
  const lines = out.split('\n').filter(Boolean).map(l => JSON.parse(l.slice(l.indexOf('{'))))
  assert.deepEqual(lines.slice(0, 2).map(l => l.scan), [1, 2])
  assert.equal(JSON.parse(await readFile(status, 'utf8')).scan >= 2, true)
})
