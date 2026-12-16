/** Runtime readiness is a local managed process check, separate from source availability or authorization. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {probeNovelRuntime} from './novel-engine.mjs';

test('local runtime preflight waits for exit and never invokes a source operation or exposes diagnostics', async () => {
  for (const exitCode of [0, 1]) {
    let spec, terminated = 0, waited = 0;
    const subprocess = {resolveExecutable: async value => value, spawn(value) {
      spec = value;
      return {done: Promise.resolve({exitCode, signal: null}), waitForExit: async () => { waited++; }, terminate: () => { terminated++; }};
    }};
    const pending = probeNovelRuntime(subprocess, {pythonExecutable: '/offline/python', approvedCatalog: '/offline/catalog.json', requestTimeoutMs: 1000, graceMs: 10}, '/offline/plugin');
    if (exitCode) await assert.rejects(pending, error => error instanceof TypeError && !error.message.includes('/offline'));
    else await pending;
    assert.deepEqual(spec.argv, ['/offline/python', '-I', '-B', '-X', 'utf8', fileURLToPath(new URL('./novel-engine/python/engine.py', import.meta.url)), '/offline/catalog.json', '--check']);
    assert.equal(spec.stdio.stdin, undefined); assert.equal(terminated, 1); assert.equal(waited, 2);
  }
});
