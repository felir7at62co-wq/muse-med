import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/server/app.ts';
import { DataRepository } from '../src/server/repository.ts';
import { RequestGate, ShortdramasClient, type Fetcher } from '../src/server/shortdramas/client.ts';
import { ShortdramasCredentials } from '../src/server/shortdramas/credentials.ts';
import { describeFields, maskValue } from '../src/server/shortdramas/field-probe.ts';
import { ShortdramasService } from '../src/server/shortdramas/service.ts';
import { ShortdramasStore } from '../src/server/shortdramas/store.ts';
import type { UserIdentity } from '../src/shared/types.ts';

const origin = 'http://127.0.0.1:4317';
const SECRET = 'abc123secretvalue';
const COOKIE = `sid_guard=${SECRET}; uid=u-9`;
const identities: Record<string, UserIdentity> = { member: { id: 'm', name: '成员', role: 'member' }, admin: { id: 'a', name: '管理员', role: 'admin' } };

/** A source IP list page as raw JSON text, with 64-bit ids written as numbers the way the source sends them. */
const ipList = (rows = 2): string => `{"code":0,"msg":"success","data":{"total":1234,"has_more":true,"ip_list":[${Array.from({ length: rows }, (_, index) =>
  `{"ip_id":${7400000000000000001n + BigInt(index)},"ip_book_id":${7300000000000000001n + BigInt(index)},"ip_name":"秘密书名${index}","author_name":"作者真名","book_score":"8.6",`
  + `"word_num":1234567,"ip_selected_count":37,"ip_shelved_count":2,"read_listen_dcnt_14d":45678,"middle_read_duration_rate":0.4123,"category_list":"都市,爽文",`
  + `"ip_tags":[{"tag_name":"精品剧潜力"}${index === 0 ? ',{"tag_name":"新书"}' : ''}],"cover_url":"https://p3.example-cdn.com/img/${index}12345.jpg?x-expires=99&sign=s",`
  + `"book_desc":"这是一段很长的作品简介，不应该原样出现在试读结果里。"}`).join(',')}]}}`;
const ipDetail = `{"code":0,"data":{"ip_data":{"ip_id":"7400000000000000001","ip_book_id":"7300000000000000001","ip_name":"秘密书名0","author_name":"作者真名",`
  + `"author_info":{"author_id":7200000000000000009,"author_desc":"作者简介正文"},"shelved_playlet_list":[{"playlet_name":"改编剧名","status":1}]}}}`;

async function station(limit = 40) {
  const database = new PGlite();
  const repository = new DataRepository(database);
  await repository.initialize({ seedDemo: false });
  let time = Date.parse('2026-12-17T03:30:00.000Z');
  const now = () => time;
  const calls: { url: URL; init: RequestInit }[] = [];
  const logs: string[] = [];
  const control: { respond: (url: URL) => Response } = { respond: url => new Response(url.pathname.includes('/ip/detail/') ? ipDetail : ipList()) };
  const fetcher: Fetcher = async (url, init) => { calls.push({ url, init }); return control.respond(url); };
  const credentials = new ShortdramasCredentials(database, Buffer.alloc(32, 5));
  await credentials.initialize();
  const store = new ShortdramasStore(database, limit, now);
  await store.initialize();
  const gate = new RequestGate(2_000, now, async ms => { time += ms; });
  const service = new ShortdramasService(credentials, store, new ShortdramasClient(fetcher), gate, { now, log: line => logs.push(line) });
  const { app } = createApp({ repository, shortdramas: { service }, identity: async request => identities[request.headers.get('test-user') ?? ''] ?? null });
  const probe = (json: unknown, user = 'admin') => app.request(`${origin}/api/admin/shortdramas/ip-probe`, {
    method: 'POST', headers: { origin, 'test-user': user, 'content-type': 'application/json' }, body: JSON.stringify(json) });
  await service.save(COOKIE);
  return { database, service, store, calls, logs, control, probe, close: () => database.close() };
}

describe('value formats', () => {
  it('keeps codes, labels and the shape of numbers, links and text but not their content', () => {
    expect(maskValue('ip_adaptation_type', 3)).toBe('3');
    expect(maskValue('ip_selected_count', 37)).toBe('3x');
    expect(maskValue('read_listen_dcnt_14d', 45678)).toBe('4xxxx');
    expect(maskValue('middle_read_duration_rate', 0.4123)).toBe('0.xxxx');
    expect(maskValue('book_score', '8.6')).toBe('"8.x"');
    expect(maskValue('ip_id', '7400000000000000001')).toBe('"<19 位数字>"');
    expect(maskValue('cover_url', 'https://p3.example-cdn.com/img/012345.jpg?x-expires=99&sign=s')).toBe('"https://p3.example-cdn.com/img/#.jpg?x-expires=…&sign=…"');
    expect(maskValue('tag_name', '精品剧潜力')).toBe('"精品剧潜力"');
    expect(maskValue('category_list', '都市,爽文')).toBe('"都市,爽文"');
    expect(maskValue('author_name', '作者真名')).toBe('"某某某某"');
    expect(maskValue('ip_name', 'Book 2 第三卷')).toBe('"aaaa # 某某某"');
    expect(maskValue('book_desc', '一'.repeat(30))).toBe(`"${'某'.repeat(20)}…（共 30 字）"`);
    expect(maskValue('flag', true)).toBe('true');
    expect(maskValue('x', null)).toBe('null');
  });

  it('lists array elements under one path with their lengths, how often each held a value and the distinct labels', () => {
    const fields = describeFields({ data: { list: [{ tags: ['甲', '乙'], n: 12 }, { tags: ['甲'], n: null }, { tags: [] }] } });
    expect(fields).toEqual([
      { path: 'data', types: ['object'], seen: 1, samples: [] },
      { path: 'data.list', types: ['array'], seen: 1, samples: [], lengths: [3, 3] },
      { path: 'data.list[]', types: ['object'], seen: 3, samples: [] },
      { path: 'data.list[].tags', types: ['array'], seen: 2, samples: [], lengths: [0, 2] },
      { path: 'data.list[].tags[]', types: ['string'], seen: 3, samples: ['"甲"', '"乙"'] },
      { path: 'data.list[].n', types: ['number', 'null'], seen: 1, samples: ['1x', 'null'] },
    ]);
  });
});

describe('IP library field check', () => {
  let s: Awaited<ReturnType<typeof station>>;
  beforeEach(async () => { s = await station(); });
  afterEach(async () => { await s.close(); });

  it('reads the IP list page with fixed parameters, counts it and answers formats, the total and the first ids, never the work text', async () => {
    const response = await s.probe({ kind: 'list' });
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text);
    expect(body).toMatchObject({ ok: true, kind: 'list', total: 1234, hasMore: true, rows: 2, first: { ipId: '7400000000000000001', bookId: '7300000000000000001' } });
    const field = (path: string) => body.fields.find((item: { path: string }) => item.path === path);
    expect(field('data.ip_list[].ip_tags[].tag_name')).toMatchObject({ seen: 3, samples: ['"精品剧潜力"', '"新书"'] });
    expect(field('data.ip_list[].ip_selected_count').samples).toEqual(['3x']);
    expect(field('data.ip_list[].ip_id').samples).toEqual(['"<19 位数字>"']);
    expect(field('data.ip_list').lengths).toEqual([2, 2]);
    for (const secret of ['秘密书名', '作者真名', '作品简介', SECRET, '1234567', '45678']) expect(text).not.toContain(secret);
    const { url, init } = s.calls[0]!;
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('error');
    expect(url.origin + url.pathname).toBe('https://www.shortdramas.com/api/origin/cp/playlet/ip/list/v:version/');
    expect(Object.fromEntries(url.searchParams)).toEqual({ page_no: '1', page_count: '12', image_fmt: '180x240', op_channel: '2', ip_adaptation_type: '3', sort_type: '1', aid: '791322' });
    expect(url.toString()).not.toContain(SECRET);
    expect((init.headers as Record<string, string>).cookie).toBe(COOKIE);
    const status = await s.service.adminStatus();
    expect(status.budget.usedToday).toBe(1);
    expect(status.lastRead).toBeNull();
    expect(await s.service.ranking('hongguo_hot', 0, 1)).toBeNull();
    expect(s.logs).toEqual(['shortdramas read: ip_list ok -']);
  });

  it('reads one IP detail by the ids and another library by its type, each a separate counted request', async () => {
    const detail = await (await s.probe({ kind: 'detail', ipId: '7400000000000000001', bookId: '7300000000000000001' })).json();
    expect(detail).toMatchObject({ ok: true, kind: 'detail', total: null, rows: null, first: null });
    const paths = detail.fields.map((item: { path: string }) => item.path);
    expect(paths).toEqual(expect.arrayContaining(['data.ip_data.author_info.author_id', 'data.ip_data.shelved_playlet_list[].playlet_name']));
    expect(detail.fields.find((item: { path: string }) => item.path === 'data.ip_data.author_info.author_id').samples).toEqual(['"<19 位数字>"']);
    expect(Object.fromEntries(s.calls[0]!.url.searchParams)).toEqual({ ip_id: '7400000000000000001', book_id: '7300000000000000001', image_fmt: '380x510', op_channel: '2', ip_adaptation_type: '3', aid: '791322' });
    await s.probe({ kind: 'list', adaptation: '1', page: 2 });
    expect(s.calls[1]!.url.searchParams.get('ip_adaptation_type')).toBe('1');
    expect(s.calls[1]!.url.searchParams.get('page_no')).toBe('2');
    expect((await s.service.adminStatus()).budget.usedToday).toBe(2);
  });

  it('refuses members and malformed requests without a request', async () => {
    expect((await s.probe({ kind: 'list' }, 'member')).status).toBe(403);
    for (const bad of [{}, { kind: 'search' }, { kind: 'list', adaptation: '10' }, { kind: 'list', page: 51 }, { kind: 'list', url: 'https://x' },
      { kind: 'detail', ipId: '1x', bookId: '2' }, { kind: 'detail', ipId: '1' }]) expect((await s.probe(bad)).status).toBe(400);
    expect(s.calls).toHaveLength(0);
  });

  it('stops with a fixed reason when the source refuses, and never repeats its words', async () => {
    const cases: [Response, string, number][] = [
      [new Response('{"code":-1,"msg":"用户未登录 token=xyz"}'), 'login-expired', 502],
      [new Response('{"code":1,"msg":"访问过于频繁"}'), 'rate-limited', 429],
      [new Response('nope', { status: 403 }), 'access-denied', 502],
      [new Response('{"code":7,"msg":"请完成安全验证"}'), 'risk-control', 502],
      [new Response('{"data":{}}'), 'site-changed', 502],
    ];
    for (const [answer, reason, status] of cases) {
      s.control.respond = () => answer;
      const response = await s.probe({ kind: 'list' });
      const text = await response.text();
      expect(response.status).toBe(status);
      expect(JSON.parse(text)).toMatchObject({ ok: false, reason });
      expect(text).not.toMatch(/token|xyz|频繁|验证/);
    }
    expect(s.logs.every(line => /^shortdramas read: ip_list failed [a-z-]+$/.test(line))).toBe(true);
    expect((await s.service.adminStatus()).lastRead).toBeNull();
  });

  it('sends nothing while paused or past the allowance', async () => {
    await s.service.setPaused(true);
    expect(await (await s.probe({ kind: 'list' })).json()).toMatchObject({ ok: false, reason: 'paused' });
    await s.service.setPaused(false);
    await s.close();
    s = await station(1);
    await s.probe({ kind: 'list' });
    const over = await s.probe({ kind: 'list' });
    expect(over.status).toBe(429);
    expect(await over.json()).toMatchObject({ reason: 'budget-exhausted' });
    expect(s.calls).toHaveLength(1);
  });
});
