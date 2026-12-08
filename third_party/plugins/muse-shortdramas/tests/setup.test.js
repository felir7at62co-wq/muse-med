import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, realpath, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

test('one-use loopback setup requires same origin and writes a private new file', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'shortdramas-setup-')));
  const target = join(dir, 'cookie');
  const script = fileURLToPath(new URL('../scripts/setup-cookie.mjs', import.meta.url));
  const process = spawn(processExecutable(), [script, target], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(process, 'exit');
  try {
    const [chunk] = await once(process.stdout, 'data');
    const url = chunk.toString().trim();
    const origin = new URL(url).origin;
    const denied = await fetch(url, { method: 'POST', headers: { origin: 'http://evil.invalid' }, body: 'cookie=synthetic' });
    assert.equal(denied.status, 403);
    const accepted = await fetch(url, { method: 'POST', headers: { origin }, body: new URLSearchParams({ cookie: 'session=synthetic' }) });
    assert.equal(accepted.status, 200);
    assert.equal(await readFile(target, 'utf8'), 'session=synthetic');
    assert.equal((await stat(target)).mode & 0o777, 0o600);
    const [exit] = await exited;
    assert.equal(exit, 0);
  } finally {
    if (process.exitCode === null) process.kill();
    await rm(dir, { recursive: true, force: true });
  }
});

function processExecutable() { return globalThis.process.execPath; }

test('setup refuses to replace an existing credential file', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'shortdramas-existing-')));
  const target = join(dir, 'cookie');
  const { writeFile } = await import('node:fs/promises');
  await writeFile(target, 'existing', { mode: 0o600 });
  const script = fileURLToPath(new URL('../scripts/setup-cookie.mjs', import.meta.url));
  const child = spawn(processExecutable(), [script, target], { stdio: ['ignore', 'pipe', 'pipe'] });
  const exited = once(child, 'exit');
  try {
    const [chunk] = await once(child.stdout, 'data');
    const url = chunk.toString().trim();
    const response = await fetch(url, { method: 'POST', headers: { origin: new URL(url).origin }, body: new URLSearchParams({ cookie: 'replacement' }) });
    assert.equal(response.status, 409);
    assert.equal(await readFile(target, 'utf8'), 'existing');
  } finally {
    child.kill();
    await exited;
    await rm(dir, { recursive: true, force: true });
  }
});
