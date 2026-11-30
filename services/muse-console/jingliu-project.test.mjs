import assert from 'node:assert/strict';
import test from 'node:test';
import {createJingliuProjectReader} from './jingliu-project.mjs';

const origin = 'https://muse.test';
const cookieName = '__Host-muse';
const cookie = `${cookieName}=viewer-session`;

test('Jingliu project association reads only exact project metadata with the viewer session', async () => {
 const read = createJingliuProjectReader({origin,cookieName,fetch:async (url, options) => {
  assert.equal(url, `${origin}/jingliu/fwp/v2/projects/p_123`);
  assert.equal(options.method, 'GET');
  assert.equal(options.redirect, 'error');
  assert.deepEqual(options.headers, {cookie,accept:'application/json'});
  return Response.json({id:'p_123',title:' 测试项目 ',art_style:'urban'});
 }});
 assert.deepEqual(await read(`extra=unrelated; ${cookie}`, {id:'p_123'}), {id:'p_123',title:'测试项目',style:'urban'});
});

test('Jingliu project association rejects malformed, inaccessible and mismatched projects', async () => {
 let calls = 0;
 let respond = () => new Response(null, {status:403});
 const read = createJingliuProjectReader({origin,cookieName,fetch:async () => { calls++; return respond(); }});
 await assert.rejects(read(cookie, {id:'../other'}), {status:404});
 await assert.rejects(read(undefined, {id:'p_123'}), {status:403});
 assert.equal(calls,0);
 await assert.rejects(read(cookie, {id:'p_123'}), {status:403});
 respond = () => new Response(null, {status:404});
 await assert.rejects(read(cookie, {id:'p_123'}), {status:404});
 respond = () => Response.redirect('https://example.test/');
 await assert.rejects(read(cookie, {id:'p_123'}), {status:502});
 respond = () => Response.json({id:'p_other',title:'其他项目'});
 await assert.rejects(read(cookie, {id:'p_123'}), {status:502});
});
