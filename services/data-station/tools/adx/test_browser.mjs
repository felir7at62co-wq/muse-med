import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from '@playwright/test';
import { boardAddressArgs, collect, prepareProfile } from './browser.mjs';

const browserPath = process.env.ADX_TEST_BROWSER;
if (!browserPath) throw new Error('ADX_TEST_BROWSER must name a local browser');

test('a pinned host keeps its origin and unrelated names do not resolve', async () => {
  assert.deepEqual(boardAddressArgs(undefined), []);
  for (const bad of ['1.2.3.4, MAP * localhost', '::1', 'example.invalid', '127.1', 123, null]) {
    assert.throws(() => boardAddressArgs(bad), /vpn-down/);
  }
  const browser = await chromium.launch({
    executablePath: browserPath, headless: true,
    args: [...boardAddressArgs('127.0.0.1'), '--no-proxy-server'],
  });
  const { server, url } = await fixture(null);
  try {
    const page = await browser.newPage();
    const pinned = url.replace('127.0.0.1', 'adxray-app.dataeye.com');
    assert.deepEqual((await collect(page, pinned)).map(row => row.pageId), [1, 2]);
    assert.equal(new URL(page.url()).origin, new URL(pinned).origin);
    await assert.rejects(page.goto('http://unrelated.invalid/'), /ERR_NAME_NOT_RESOLVED/);
  } finally {
    await browser.close();
    server.close();
    await once(server, 'close');
  }
});

test('browser profile is private and a symlink is refused', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'adx-profile-test-'));
  try {
    const profile = join(directory, 'profile');
    await prepareProfile(profile);
    assert.equal((await stat(profile)).mode & 0o777, 0o700);
    const link = join(directory, 'link');
    await symlink(profile, link);
    await assert.rejects(prepareProfile(link), /invalid-profile/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

async function fixture(failSecond) {
  const html = `<div class="test-table-pagination"><li title="2">2</li></div>${failSecond === 'expired' ? '<button>登录</button>' : ''}
    <script>
      function load(n) { fetch('/api/app/playlet/listHotRanking', { method:'POST',
        headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:'day=2026-12-06&pageId='+n }); }
      document.querySelector('li').addEventListener('click', () => load(2));
      load(1);
    </script>`;
  const server = http.createServer((request, response) => {
    if (request.url !== '/api/app/playlet/listHotRanking') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); response.end(html); return;
    }
    let input = '';
    request.on('data', chunk => { input += chunk; });
    request.on('end', () => {
      const pageId = Number(new URLSearchParams(input).get('pageId'));
      if (pageId === 2 && failSecond === 'denied') { response.writeHead(403); response.end(); return; }
      if (pageId === 2 && failSecond === 'risk') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"statusCode":415}'); return; }
      if (pageId === 2 && failSecond === 'expired') { response.writeHead(200, { 'Content-Type': 'application/json' }); response.end('{"statusCode":200,"page":{"totalPage":0}}'); return; }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ statusCode: 200, page: { pageId, totalPage: 2, totalRecords: 2 }, content: [{ ranking: pageId }] }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${server.address().port}/rank/playlet-popularity` };
}

test('reads both pages using real browser interactions and stops on a rejected page', async () => {
  const browser = await chromium.launch({ executablePath: browserPath, headless: true });
  try {
    for (const fail of [null, 'denied', 'risk', 'expired']) {
      const { server, url } = await fixture(fail);
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        if (fail) await assert.rejects(collect(page, url), fail === 'risk' ? /risk-control/ : fail === 'expired' ? /login-expired/ : /access-denied/);
        else assert.deepEqual((await collect(page, url)).map(row => row.pageId), [1, 2]);
      } finally {
        await context.close();
        server.close();
        await once(server, 'close');
      }
    }
  } finally {
    await browser.close();
  }
});
