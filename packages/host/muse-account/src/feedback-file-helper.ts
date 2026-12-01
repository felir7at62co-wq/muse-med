/** Private stdin-only binary publication under the Session's workspace-write sandbox. */
export const FEEDBACK_FILE_HELPER = String.raw`
import { link, mkdir, realpath, rmdir, unlink, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
const spec = JSON.parse(process.argv[1]);
const stage = join(spec.root, spec.stage), temporary = join(stage, 'attachment');
const report = value => process.stdout.write(value + '\n');
async function cleanup() {
  const current = await realpath(stage).catch(error => { if (error.code !== 'ENOENT') throw error; });
  if (current === undefined) return;
  if (current !== stage) throw Error('unsafe-path');
  await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
  await rmdir(stage);
}
try {
  if (!isAbsolute(spec.root) || !/^\.muse-feedback-[a-f0-9-]{36}$/.test(spec.stage) || await realpath(spec.root) !== spec.root) {
    throw Error('unsafe-path');
  }
  if (spec.operation === 'cleanup') {
    await cleanup();
  } else {
    if (!/^feedback-[a-f0-9]{32}-[0-2]\.(png|jpg|webp|bin|log|txt)$/.test(spec.name)) throw Error('unsafe-path');
    const chunks = [];
    let bytes = 0;
    for await (const chunk of process.stdin) {
      bytes += chunk.byteLength;
      if (bytes > spec.bytes) throw Error('unexpected-size');
      chunks.push(chunk);
    }
    if (bytes !== spec.bytes) throw Error('unexpected-size');
    try { await mkdir(stage, { mode: 0o700 }); }
    catch (error) { report('cleaned'); throw error; }
    try {
      await writeFile(temporary, Buffer.concat(chunks, bytes), { flag: 'wx', mode: 0o600 });
      if (await realpath(spec.root) !== spec.root || await realpath(stage) !== stage) throw Error('unsafe-path');
      await link(temporary, join(spec.root, spec.name));
      report('published');
    } finally {
      try { await cleanup(); report('cleaned'); } catch (_error) { /* The Host settles an outstanding staging directory. */ }
    }
  }
} catch (error) {
  if (error.code === 'EEXIST') report('exists');
  else if (error.message === 'unsafe-path') report('unsafe-path');
  process.exitCode = 1;
}
`
