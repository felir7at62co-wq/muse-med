#!/usr/bin/env node
/**
 * Pack what the Hongguo download service loads from outside its own folder: one copy of the plugin directory and the
 * built packages the plugin and its subprocess launcher import. The pack lets the service run on a host that has no
 * checkout and no package installation.
 *
 * It reads local files only and writes one new directory:
 *
 *     node deploy/dev/hongguo/pack-runtime.mjs <output directory> [built checkout]
 *
 * The checkout defaults to the one this script is in and must be installed and built (`pnpm run build:artifacts`).
 * The output directory must be outside every checkout. It receives `node_modules/` and `muse-hongguo-download/`; on
 * the host, `MUSE_DL_ENGINE_DIR` names the second and `MUSE_DL_SUBPROCESS_MODULE` names
 * `node_modules/@deepseek-ai/dsh-subprocess-local/lib/index.js`. After copying, a separate Node process imports every
 * entry the service imports, from the output directory alone, so a package missing from the list below fails here and
 * not on the host.
 */
import {execFile} from 'node:child_process';
import {cp, mkdir, readFile, readdir, realpath, stat} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {dirname, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const exec = promisify(execFile);
const PLUGIN = 'third_party/plugins/muse-hongguo-download';
/** Workspace packages copied as `package.json` and `lib/`: the subprocess launcher and everything it imports. */
const WORKSPACE = ['dsh-subprocess-local', 'dsh-subprocess', 'dsh-win32-process', 'dsh-atomic-write', 'dsh-error', 'dsh-http-proxy', 'dsh-lazy-require', 'dsh-timeout', 'cordis', 'cosmokit'];
/** Registry packages copied whole, each resolved from the workspace package that depends on it. */
const REGISTRY = [['undici', 'dsh-http-proxy']];
/** Plugin files the service imports (services/muse-download/engine.mjs). */
const PLUGIN_ENTRIES = ['src/app-search.js', 'src/title.js', 'src/preview.js', 'src/client.js', 'src/jackotom.js', 'src/network.js', 'src/config.js'];

const fail = message => { process.stderr.write(message + '\n'); process.exit(1); };
const exists = path => stat(path).then(() => true, () => false);
const manifest = directory => readFile(join(directory, 'package.json'), 'utf8').then(JSON.parse, () => null);
const inside = (parent, child) => { const rest = relative(parent, child); return rest === '' || rest !== '..' && !rest.startsWith('..' + sep); };

if (!process.argv[2]) fail('Usage: node deploy/dev/hongguo/pack-runtime.mjs <output directory> [built checkout]');
const target = resolve(process.argv[2]);
const root = await realpath(process.argv[3] ? resolve(process.argv[3]) : fileURLToPath(new URL('../../../', import.meta.url)));
const parent = await realpath(dirname(target)).catch(() => fail(`The parent of ${target} does not exist.`));
// Under a checkout the import check below would find that checkout's packages and pass with one missing from the pack.
for (let directory = parent; ; directory = dirname(directory)) {
  if (await exists(join(directory, 'pnpm-workspace.yaml'))) fail('The output directory must be outside every checkout.');
  if (directory === dirname(directory)) break;
}
if (await exists(target) && (await readdir(target)).length) fail(`${target} is not empty.`);

// Every workspace package of the two groups the pack draws from, by name (pnpm-workspace.yaml: vendor/*, packages/*/*).
const groups = [join(root, 'vendor'), ...(await readdir(join(root, 'packages'), {withFileTypes: true})).filter(entry => entry.isDirectory()).map(entry => join(root, 'packages', entry.name))];
const homes = new Map();
for (const group of groups) {
  for (const entry of await readdir(group, {withFileTypes: true})) {
    const directory = join(group, entry.name), name = entry.isDirectory() ? (await manifest(directory))?.name : undefined;
    if (name) homes.set(name, directory);
  }
}
const home = name => homes.get('@deepseek-ai/' + name) ?? fail(`The checkout has no workspace package @deepseek-ai/${name}.`);

await mkdir(join(target, 'node_modules', '@deepseek-ai'), {recursive: true});
for (const name of WORKSPACE) {
  const from = home(name), to = join(target, 'node_modules', '@deepseek-ai', name);
  if (!await exists(join(from, 'lib'))) fail(`@deepseek-ai/${name} has no lib/: build the checkout first (pnpm run build:artifacts).`);
  await mkdir(to);
  await cp(join(from, 'package.json'), join(to, 'package.json'));
  await cp(join(from, 'lib'), join(to, 'lib'), {recursive: true, dereference: true});
}
for (const [name, dependent] of REGISTRY) {
  let entry;
  try { entry = createRequire(join(home(dependent), 'package.json')).resolve(name); } catch (error) { fail(`${name} is not installed for @deepseek-ai/${dependent}: ${error.message}`); }
  let from = dirname(entry);
  while ((await manifest(from))?.name !== name) {
    if (from === dirname(from) || !inside(root, from)) fail(`Cannot find the package directory of ${name}.`);
    from = dirname(from);
  }
  await cp(from, join(target, 'node_modules', name), {recursive: true, dereference: true});
}
// The whole plugin directory: the upstream engine reads its bundled files by path, so a partial copy breaks it.
await cp(join(root, PLUGIN), join(target, 'muse-hongguo-download'), {recursive: true, dereference: true, filter: source => !relative(root, source).split(sep).includes('node_modules')});

const launcher = join(target, 'node_modules', '@deepseek-ai', 'dsh-subprocess-local', 'lib', 'index.js');
const check = `
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const [launcher, plugin, ...entries] = process.argv.slice(1);
await import(pathToFileURL(launcher).href);
await import(pathToFileURL(createRequire(launcher).resolve('@deepseek-ai/cordis')).href);
for (const entry of entries) await import(pathToFileURL(plugin + '/' + entry).href);
`;
try {
  await exec(process.execPath, ['--input-type=module', '-e', check, launcher, join(target, 'muse-hongguo-download'), ...PLUGIN_ENTRIES], {cwd: target, env: {PATH: process.env.PATH ?? ''}});
} catch (error) {
  fail('The pack does not load on its own; a package is missing from the list in this script.\n' + String(error.stderr ?? error.message).trim());
}
process.stdout.write(`${target}\nMUSE_DL_ENGINE_DIR=<where it is unpacked>/muse-hongguo-download\nMUSE_DL_SUBPROCESS_MODULE=<where it is unpacked>/node_modules/@deepseek-ai/dsh-subprocess-local/lib/index.js\n`);
