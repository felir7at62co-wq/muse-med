/**
 * The production registration-credit worker's own scan, run against the dev gateway (deploy/dev).
 *
 * In production, `registration-credit-worker.mjs` finds the gateway's process, loads `store.mjs` and `credit-store.mjs` from its
 * working directory and opens the ledger every `reconcileMs`. Its source lookup also requires the gateway's Feishu sign-in
 * settings, which the dev gateway does not have (with them it would offer only Feishu sign-in). This runner imports the copied
 * worker module, keeps its `runRegistrationCreditScan` (activity checks, account reads, ledger open and reconciliation), and
 * passes a source lookup that finds the dev gateway's process the same way but takes the account and ledger files from the dev
 * settings. Each scan prints one `[registration-credit-dev] {...}` line with counts, the gateway's process id, and whether the
 * dev release's `store.mjs` is one the production worker trusts. A failed scan exits non-zero, as the production worker does.
 */
import {readFile, readlink, lstat, mkdir, open, rename} from 'node:fs/promises';
import {createHash, randomBytes} from 'node:crypto';
import {dirname, join, isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const execAsync = promisify(execFile);

/**
 * Find the dev gateway's process and load its account and ledger modules.
 * @param {{unit:string,accountFile:string,ledgerFile:string,trustedStoreSha256:string[]}} config Dev runner settings.
 * @param {{exec?:Function,readLink?:Function,read?:Function,stat?:Function,load?:Function}} [io] Process and file access.
 * @returns {Promise<object>} The source `runRegistrationCreditScan` expects, plus `storeTrustedByProduction`.
 */
export async function devRegistrationSource(config, io = {}) {
  const {exec = execAsync, readLink = readlink, read = readFile, stat = lstat, load = file => import(pathToFileURL(file).href)} = io;
  if (!/^muse-dev-[a-z0-9-]+\.service$/.test(config.unit ?? '')) throw Error('The dev runner reads only a muse-dev-* gateway unit');
  if (!isAbsolute(config.accountFile ?? '') || !isAbsolute(config.ledgerFile ?? '')) throw Error('The dev runner needs absolute account and ledger files');
  const mainPid = async () => (await exec('systemctl', ['show', config.unit, '-p', 'MainPID', '--value'], {timeout: 5000})).stdout.trim();
  const pid = await mainPid();
  if (!/^[1-9][0-9]*$/.test(pid)) throw Error('The dev gateway is not running');
  const source = await readLink('/proc/' + pid + '/cwd');
  const storeFile = join(source, 'store.mjs');
  const digest = createHash('sha256').update(await read(storeFile)).digest('hex');
  const info = await stat(config.ledgerFile);
  if (!info.isFile() || info.isSymbolicLink()) throw Error('The dev ledger does not exist yet');
  const store = await load(storeFile), credit = await load(join(source, 'credit-store.mjs'));
  if ((await mainPid()) !== pid) throw Error('The dev gateway restarted during the lookup');
  return {store, credit, accountFile: config.accountFile, ledgerFile: config.ledgerFile, gatewayPid: Number(pid), source, storeSha256: digest,
    storeTrustedByProduction: Array.isArray(config.trustedStoreSha256) && config.trustedStoreSha256.includes(digest)};
}

/**
 * The scan's printable summary: numbers, booleans and short strings, without receipts or paths.
 * @param {object} result A `runRegistrationCreditScan` result.
 * @param {boolean} trusted Whether production's worker trusts the dev release's store.mjs.
 * @returns {object} Summary for the journal and the status file.
 */
export function summary(result, trusted) {
  const out = {};
  for (const [key, value] of Object.entries(result)) {
    if (key === 'receipts' || key === 'source') continue;
    if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'string' && value.length <= 80) out[key] = value;
  }
  return {...out, storeTrustedByProduction: trusted};
}

async function saveStatus(file, value) {
  await mkdir(dirname(file), {recursive: true, mode: 0o700});
  const temp = file + '.' + randomBytes(8).toString('hex') + '.tmp', handle = await open(temp, 'wx', 0o600);
  try { await handle.writeFile(JSON.stringify(value, null, 2) + '\n'); await handle.sync(); } finally { await handle.close(); }
  await rename(temp, file);
}

/**
 * Scan once, or every `reconcileMs` until SIGTERM.
 * @param {string[]} argv `--worker <registration-credit-worker.mjs> --config <dev settings JSON> [--once]`.
 * @param {{source?:Function,log?:Function}} [options] Source lookup and line printer.
 * @returns {Promise<void>} Resolves when stopped; rejects on the first failed scan.
 */
export async function main(argv, {source = devRegistrationSource, log = line => console.log(line)} = {}) {
  const worker = argv[argv.indexOf('--worker') + 1], configFile = argv[argv.indexOf('--config') + 1];
  if (argv[0] !== '--worker' || argv[2] !== '--config' || !isAbsolute(worker ?? '') || !isAbsolute(configFile ?? '') || argv.length > 5 || argv[4] !== undefined && argv[4] !== '--once')
    throw Error('Usage: --worker <absolute worker module> --config <absolute JSON file> [--once]');
  const config = JSON.parse(await readFile(configFile, 'utf8'));
  if (!isAbsolute(config.statusFile ?? '') || !Number.isSafeInteger(config.reconcileMs) || config.reconcileMs < 1000 || config.reconcileMs > 300000)
    throw Error('Invalid dev runner settings');
  const {runRegistrationCreditScan} = await import(pathToFileURL(worker).href);
  if (typeof runRegistrationCreditScan !== 'function') throw Error('The worker module has no runRegistrationCreditScan');
  const scan = async () => {
    let trusted = null;
    const result = await runRegistrationCreditScan(config, {resolveSource: async () => { const s = await source(config); trusted = s.storeTrustedByProduction; return s; }});
    const line = {at: new Date().toISOString(), ...summary(result, trusted)};
    await saveStatus(config.statusFile, line);
    log('[registration-credit-dev] ' + JSON.stringify(line));
  };
  if (argv[4] === '--once') { await scan(); return; }
  await new Promise((resolve, reject) => {
    // One scan at a time: a tick that finds a scan still running is skipped, as the production worker coalesces its triggers.
    let running = Promise.resolve(), busy = false, timer;
    const end = () => { clearInterval(timer); process.off('SIGTERM', stop); process.off('SIGINT', stop); };
    const tick = () => {
      if (busy) return;
      busy = true;
      running = scan().then(() => { busy = false; }, error => { end(); reject(error); });
    };
    const stop = () => { end(); running.then(resolve, reject); };
    process.once('SIGTERM', stop); process.once('SIGINT', stop);
    timer = setInterval(tick, config.reconcileMs);
    tick();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(error => {
    console.error('[registration-credit-dev] scan_failed: ' + String(error?.message ?? error).slice(0, 200));
    process.exitCode = 1;
  });
}
