/** Rebuild the GPL engine from its retained, checksum-verified corresponding source archive. */
import { build } from '../../../../node_modules/esbuild/lib/main.js';
import { extract } from 'tar';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
const root = fileURLToPath(new URL('../', import.meta.url));
const source = JSON.parse(await readFile(join(root, 'SOURCE.json'), 'utf8'));
const archive = join(root, source.sourceArchive);
if (createHash('sha256').update(await readFile(archive)).digest('hex') !== source.sourceArchiveSha256) throw new Error('Hongguo source archive changed');
const directory = await mkdtemp(join(tmpdir(), 'hongguo-engine-build-'));
try {
  await extract({ file: archive, cwd: directory, strict: true });
  for (const patch of source.localPatches) {
    const path = join(root, patch.file);
    if (createHash('sha256').update(await readFile(path)).digest('hex') !== patch.sha256) throw new Error('Hongguo local patch changed');
    execFileSync('git', ['apply', '--unidiff-zero', '--check', path], { cwd: directory, stdio: 'pipe' });
    execFileSync('git', ['apply', '--unidiff-zero', path], { cwd: directory, stdio: 'pipe' });
  }
  // Muse's entry adds upstream's own App search and its request helper, unchanged, beside the engine's exports; both share
  // the engine's anonymous playback device because the bundle holds each upstream module once.
  const entry = "module.exports = { ...require('./src/native/hongguo.js'), searchApp: require('./src/native/hongguo-app-search.js').searchApp,"
    + " requestJson: require('./src/native/app-source.js').requestJson };";
  await build({ absWorkingDir: directory, stdin: { contents: entry, resolveDir: directory, sourcefile: 'muse-engine-entry.cjs', loader: 'js' },
    outfile: root + 'upstream/engine.cjs', bundle: true,
    platform: 'node', format: 'cjs', target: 'node22', external: ['electron', './openhongguo/index.js'], nodePaths: [join(directory, 'dependencies')],
    legalComments: 'inline', banner: { js: `/* GPL-3.0: ${source.repository} ${source.revision}; corresponding source: source.tar.gz */` } });
} finally { await rm(directory, { recursive: true, force: true }); }
