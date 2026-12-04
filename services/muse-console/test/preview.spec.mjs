// The local preview fixture: the 额度 and 用量 pages say what the preview lacks instead of failing with a server error.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

/** Start the preview and resolve the address it prints. */
async function preview(t) {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../fixtures/feishu-preview.mjs', import.meta.url))],
    { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  let printed = '';
  return await new Promise((resolve, reject) => {
    child.once('exit', code => reject(new Error(`preview exited with ${code}`)));
    child.stdout.on('data', chunk => {
      printed += chunk;
      if (printed.includes('\n')) resolve(new URL(printed.trim()).origin);
    });
  });
}

test('the local preview opens 额度管理 and 用量监控 with the reason they have no data', async t => {
  const origin = await preview(t);
  for (const path of ['/console/quota', '/console/usage']) {
    const reply = await fetch(origin + path);
    assert.notEqual(reply.status, 500, path);
    assert.match(await reply.text(), /本地预览没有接网关的额度账本，额度和用量要连上网关才有数据/, path);
  }
});
