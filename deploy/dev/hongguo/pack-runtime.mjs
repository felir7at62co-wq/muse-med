#!/usr/bin/env node
/**
 * Pack the Openhongguo CLI for the Hongguo download service.
 *
 *     node deploy/dev/hongguo/pack-runtime.mjs <output directory> <openhongguo-cli directory>
 *
 * The CLI directory is the extracted release directory containing `ohg`; `LICENSE` is copied when present.
 * Release: https://github.com/beilunyang/openhongguo/releases/tag/v0.4.1
 *
 * The output directory must be outside every checkout. It receives `openhongguo/ohg` and, when present,
 * `openhongguo/LICENSE`. On the host, `MUSE_DL_ENGINE_DIR` names that directory and `OHG_CONFIG_DIR` holds
 * the anonymous device. The service no longer loads a plugin, Cordis or a subprocess launcher.
 */
import {createHash} from 'node:crypto';
import {chmod, cp, mkdir, readFile, readdir, realpath, stat} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';

const fail = message => { process.stderr.write(message + '\n'); process.exit(1); };
const exists = path => stat(path).then(() => true, () => false);

if (!process.argv[2] || !process.argv[3]) fail('Usage: node deploy/dev/hongguo/pack-runtime.mjs <output directory> <openhongguo-cli directory>');
const target = resolve(process.argv[2]);
const source = resolve(process.argv[3]);
const parent = await realpath(dirname(target)).catch(() => fail(`The parent of ${target} does not exist.`));
// Under a checkout the host could accidentally resolve a package from the checkout.
for (let directory = parent; ; directory = dirname(directory)) {
  if (await exists(join(directory, 'pnpm-workspace.yaml'))) fail('The output directory must be outside every checkout.');
  if (directory === dirname(directory)) break;
}
if (await exists(target) && (await readdir(target)).length) fail(`${target} is not empty.`);

const binary = join(source, 'ohg');
const info = await stat(binary).catch(() => null);
if (!info?.isFile()) fail(`The Openhongguo CLI directory has no ohg: ${source}`);
const license = join(source, 'LICENSE');
const targetDir = join(target, 'openhongguo');
await mkdir(targetDir, {recursive: true});
await cp(binary, join(targetDir, 'ohg'));
await chmod(join(targetDir, 'ohg'), 0o750);
if (await exists(license)) await cp(license, join(targetDir, 'LICENSE'));
const hash = createHash('sha256').update(await readFile(binary)).digest('hex');
process.stdout.write(`${target}\nMUSE_DL_ENGINE_DIR=${targetDir}\nOHG_CONFIG_DIR=/var/lib/muse-dev-hongguo/openhongguo\nohg sha256 ${hash}\n`);
