import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createEdge } from './edge.mjs'

test('a live Muse session and an app-specific native owner are required for every protected request', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-wb-edge-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const origin = 'https://muse.example'
  const bindings = join(dir, 'bindings.json')
  await writeFile(bindings, JSON.stringify({ issuer: origin, users: { author: 27 } }))
  let signedIn = true
  let nativeOwner = 27
  let tickets = 0
  let identityChecks = 0
  const local = { secret: 'private', nativeLogin: 'http://native.test/session', bindings }
  const edge = createEdge({ origin, gateway: 'http://muse.test', cookieName: 'muse', apps: { jingliu: local, 'script-workshop': local } }, async (url, request) => {
    if (url === 'http://muse.test/api/muse/identity') {
      identityChecks++
      assert.equal(request.headers.cookie, 'muse=current')
      return signedIn ? Response.json({ accountId: 'author', username: 'Author' }) : new Response(null, { status: 401 })
    }
    assert.equal(url, local.nativeLogin)
    assert.equal(request.headers.authorization, 'Bearer private')
    assert.equal(request.headers.cookie, undefined)
    assert.deepEqual(JSON.parse(request.body), { sub: 'author' })
    tickets++
    return Response.json({ token: 'studio-token', access_token: 'workshop-token', user: { id: nativeOwner } })
  })
  edge.listen(0, '127.0.0.1')
  await once(edge, 'listening')
  t.after(() => new Promise(resolve => edge.close(resolve)))
  const base = 'http://127.0.0.1:' + edge.address().port
  const headers = { cookie: 'other=unused; muse=current', 'x-workbench-method': 'GET' }
  assert.equal((await fetch(base + '/check/jingliu', { headers: {} })).status, 403)
  assert.equal((await fetch(base + '/check/jingliu', { headers: { 'x-workbench-method': 'GET' } })).status, 401)
  assert.equal((await fetch(base + '/check/jingliu', { headers: { ...headers, 'x-workbench-method': 'PATCH', 'x-workbench-origin': 'https://other.test' } })).status, 403)
  assert.equal((await fetch(base + '/session/jingliu', { method: 'POST', headers })).status, 403)
  const res = await fetch(base + '/check/jingliu', { headers })
  assert.equal(res.status, 204)
  assert.equal(res.headers.get('x-workbench-authorization'), 'Bearer studio-token')
  const session = await fetch(base + '/session/jingliu', { method: 'POST', headers: { ...headers, origin } })
  assert.equal(session.status, 200)
  assert.equal(tickets, 1)
  assert.equal(identityChecks, 2)
  nativeOwner = 29
  assert.equal((await fetch(base + '/check/jubengongfang', { headers })).status, 503)
  signedIn = false
  assert.equal((await fetch(base + '/check/jingliu', { headers })).status, 401)
  signedIn = true
  // Without company tenants a subject outside the bindings file never reaches the workbench.
  await writeFile(bindings, JSON.stringify({ issuer: origin, users: {} }))
  for (const mount of ['jubengongfang', 'jingliu']) assert.equal((await fetch(base + '/check/' + mount, { headers })).status, 403)
  assert.equal(tickets, 2)
  await writeFile(bindings, JSON.stringify({ issuer: 'https://other.example', users: {} }))
  assert.equal((await fetch(base + '/check/jingliu', { headers })).status, 403)
})

test('archiving the Workshop web keeps native APIs open to the linked editor', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-wb-archive-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const origin = 'https://muse.example'
  const bindings = join(dir, 'bindings.json')
  await writeFile(bindings, JSON.stringify({ issuer: origin, users: { editor: 27, admin: 28 } }))
  const local = { secret: 'private', nativeLogin: 'http://native.test/session', bindings }
  let admin = true
  const edge = createEdge({
    origin, gateway: 'http://muse.test', cookieName: 'muse', archiveWorkshopWeb: true,
    apps: { 'script-workshop': local, jingliu: local },
  }, async (url, request) => {
    if (url === local.nativeLogin) {
      const { sub } = JSON.parse(request.body)
      return Response.json({ access_token: sub + '-token', token: sub + '-studio', user: { id: sub === 'admin' ? 28 : 27 } })
    }
    const accountId = request.headers.cookie === 'muse=admin' ? 'admin' : 'editor'
    if (url.endsWith('/api/muse/identity')) return Response.json({ accountId })
    assert.equal(url, 'http://muse.test/api/muse.account')
    assert.equal(request.redirect, 'manual')
    if (request.headers.cookie === 'muse=expired') return new Response(null, { status: 303, headers: { location: '/login' } })
    return Response.json({ accountId, admin: admin && accountId === 'admin' })
  })
  edge.listen(0, '127.0.0.1')
  await once(edge, 'listening')
  t.after(() => new Promise(resolve => edge.close(resolve)))
  const base = 'http://127.0.0.1:' + edge.address().port
  function request(path, role, method = 'GET', originalPath = '') {
    return fetch(base + path, {
      method, headers: {
        origin, 'x-workbench-method': 'GET', 'x-workbench-path': originalPath,
        ...(role && { cookie: 'muse=' + role }),
      },
    })
  }
  assert.equal((await request('/archive/jubengongfang')).status, 401)
  assert.equal((await request('/archive/jubengongfang', 'expired')).status, 401)
  for (const path of ['/enter/jubengongfang', '/archive/jubengongfang', '/check-web/jubengongfang']) {
    assert.equal((await request(path, 'editor')).status, 403)
  }
  assert.equal((await request('/session/jubengongfang', 'editor', 'POST')).status, 403)
  for (const path of ['/jubengongfang/v2', '/jubengongfang/v1/../v2', '/jubengongfang/v1/%2e%2e/v2']) {
    assert.equal((await request('/check/jubengongfang', 'editor', 'GET', path)).status, 403)
  }
  const api = '/jubengongfang/v1/script-editor/drafts?offset=0'
  const editor = await request('/check/jubengongfang', 'editor', 'GET', api)
  assert.equal(editor.status, 204)
  assert.equal(editor.headers.get('x-workbench-authorization'), 'Bearer editor-token')
  assert.equal((await request('/check/jingliu', 'editor')).status, 204)
  const recovery = await request('/archive/jubengongfang', 'admin')
  assert.equal(recovery.status, 200)
  assert.match(await recovery.text(), /旧版剧本工坊/)
  assert.equal((await request('/session/jubengongfang', 'admin', 'POST')).status, 200)
  assert.equal((await request('/check-web/jubengongfang', 'admin')).status, 204)
  admin = false
  assert.equal((await request('/check-web/jubengongfang', 'admin')).status, 403)
  assert.equal((await request('/check/jubengongfang', 'admin', 'GET', api)).status, 204)
})

test('a company account outside the bindings file reads the Workshop library and nothing else', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-wb-reader-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const origin = 'https://muse.example'
  const bindings = join(dir, 'bindings.json')
  await writeFile(bindings, JSON.stringify({ issuer: origin, users: { editor: 27 } }))
  const workshop = { secret: 'workshop', nativeLogin: 'http://workshop.test/session', bindings, autoAccounts: { feishuTenants: ['company'] } }
  const jingliu = { secret: 'jingliu', nativeLogin: 'http://jingliu.test/session', bindings }
  let tenant = 'elsewhere'
  let readerId = 31
  let profiles = 0
  const logins = []
  const edge = createEdge({ origin, gateway: 'http://muse.test', cookieName: 'muse', apps: { 'script-workshop': workshop, jingliu } }, async (url, request) => {
    const accountId = request.headers.cookie?.slice('muse='.length)
    if (url === 'http://muse.test/api/muse/identity') return Response.json({ accountId, username: accountId === 'reader' ? '林晨' : 'Editor' })
    if (url === 'http://muse.test/api/muse/profile') {
      profiles++
      return Response.json({ version: 1, account: { id: accountId, feishuIdentities: [{ name: '林晨', tenantKey: tenant }] } })
    }
    const body = JSON.parse(request.body)
    logins.push([url, body])
    return Response.json({ access_token: body.sub + '-token', user: { id: body.sub === 'editor' ? 27 : readerId } })
  })
  edge.listen(0, '127.0.0.1')
  await once(edge, 'listening')
  t.after(() => new Promise(resolve => edge.close(resolve)))
  const base = 'http://127.0.0.1:' + edge.address().port
  function check(path, { account = 'reader', method = 'GET', kind = 'check', mount = 'jubengongfang' } = {}) {
    return fetch(base + '/' + kind + '/' + mount, {
      method: kind === 'session' ? 'POST' : 'GET',
      headers: { origin, cookie: 'muse=' + account, 'x-workbench-method': method, 'x-workbench-origin': origin, 'x-workbench-path': path },
    })
  }
  const list = '/jubengongfang/v1/script-library?status=waiting&page=1'
  assert.equal((await check(list)).status, 403)
  assert.deepEqual([profiles, logins.length], [1, 0])
  tenant = 'company'
  const reader = await check(list)
  assert.equal(reader.status, 204)
  assert.equal(reader.headers.get('x-workbench-authorization'), 'Bearer reader-token')
  assert.deepEqual(logins, [['http://workshop.test/session', { sub: 'reader', username: '林晨', company: true }]])
  for (const [path, method] of [
    ['/jubengongfang/v1/script-library/1?version=2', 'GET'], ['/jubengongfang/api/v1/auth/me', 'GET'],
    ['/jubengongfang/v1/script-library', 'HEAD'], ['/jubengongfang/v1/script-library', 'POST'],
    ['/jubengongfang/v1/script-library/1/pick', 'POST'], ['/jubengongfang/api/v1/script-library/1/production', 'POST'],
  ]) assert.equal((await check(path, { method })).status, 204, method + ' ' + path)
  for (const [path, method] of [
    ['/jubengongfang/v1/script-editor/drafts', 'GET'], ['/jubengongfang/v1/factory/jobs', 'GET'],
    ['/jubengongfang/v1/admin-api/users', 'GET'], ['/jubengongfang/v2', 'GET'], ['/jubengongfang/', 'GET'],
    ['/jubengongfang/v1/script-library/1/pick', 'GET'], ['/jubengongfang/v1/script-library/1', 'DELETE'],
    ['/jubengongfang/v1/script-library/../admin-api/users', 'GET'], ['/jubengongfang/v1/script-library/%2e%2e/admin-api/users', 'GET'],
    ['/jubengongfang/v1//script-library', 'GET'], ['/jubengongfang/v1/script-library/01', 'GET'],
  ]) assert.equal((await check(path, { method })).status, 403, method + ' ' + path)
  assert.equal((await check(list, { kind: 'check-web' })).status, 403)
  assert.equal((await check(list, { kind: 'session' })).status, 403)
  assert.equal((await check('/jingliu/fwp/v2/projects', { mount: 'jingliu' })).status, 403)
  assert.deepEqual([profiles, logins.length], [2, 1])
  // A bound account keeps every route and is never asked for its profile.
  assert.equal((await check('/jubengongfang/v1/script-editor/drafts', { account: 'editor' })).status, 204)
  assert.deepEqual(logins.at(-1), ['http://workshop.test/session', { sub: 'editor' }])
  assert.equal(profiles, 2)
  // Signing out drops the cached session; Workshop must then answer with an account that no binding owns.
  assert.equal((await check('/jubengongfang/v1/auth/logout', { method: 'POST' })).status, 204)
  readerId = 27
  assert.equal((await check(list)).status, 503)
  readerId = 0
  assert.equal((await check(list)).status, 503)
  for (const autoAccounts of [{ feishuTenants: [] }, { feishuTenants: [''] }, { feishuTenants: ['company'], roles: ['user'] }]) {
    assert.throws(() => createEdge({ origin, apps: { 'script-workshop': { ...workshop, autoAccounts } } }), TypeError)
  }
})

test('a company account outside the bindings file reaches every Jingliu route with the account Jingliu opens', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-wb-jingliu-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const origin = 'https://muse.example'
  const bindings = join(dir, 'bindings.json')
  await writeFile(bindings, JSON.stringify({ issuer: origin, users: { editor: 27 } }))
  const workshop = { secret: 'workshop', nativeLogin: 'http://workshop.test/session', bindings }
  const jingliu = { secret: 'jingliu', nativeLogin: 'http://jingliu.test/session', bindings, autoAccounts: { feishuTenants: ['company'] } }
  const tenants = { member: ['company'], outsider: ['elsewhere'], personal: [] }
  let openedId = 1000001
  const logins = []
  const edge = createEdge({ origin, gateway: 'http://muse.test', cookieName: 'muse', apps: { 'script-workshop': workshop, jingliu } }, async (url, request) => {
    const accountId = request.headers.cookie?.slice('muse='.length)
    if (url === 'http://muse.test/api/muse/identity') return Response.json({ accountId, username: '林晨' })
    if (url === 'http://muse.test/api/muse/profile') {
      return Response.json({ version: 1, account: { id: accountId, feishuIdentities: tenants[accountId].map(tenantKey => ({ name: '林晨', tenantKey })) } })
    }
    const body = JSON.parse(request.body)
    logins.push([url, request.headers.authorization, body])
    return Response.json({ token: body.sub + '-token', user: { id: body.sub === 'editor' ? 27 : openedId } })
  })
  edge.listen(0, '127.0.0.1')
  await once(edge, 'listening')
  t.after(() => new Promise(resolve => edge.close(resolve)))
  const base = 'http://127.0.0.1:' + edge.address().port
  function check(path, { account = 'member', method = 'GET', kind = 'check', mount = 'jingliu' } = {}) {
    return fetch(base + '/' + kind + '/' + mount, {
      method: kind === 'session' ? 'POST' : 'GET',
      headers: { origin, cookie: 'muse=' + account, 'x-workbench-method': method, 'x-workbench-origin': origin, 'x-workbench-path': path },
    })
  }
  // An account without a Feishu identity of a listed tenant never reaches Jingliu's sign-in.
  for (const account of ['outsider', 'personal']) {
    assert.equal((await check('/jingliu/fwp/v2/projects', { account })).status, 403, account)
    assert.equal((await check('/jingliu/fwp/v2/auth/muse/challenge', { account, method: 'POST' })).status, 403, account)
  }
  assert.deepEqual(logins, [])
  const member = await check('/jingliu/fwp/v2/projects')
  assert.equal(member.status, 204)
  assert.equal(member.headers.get('x-workbench-authorization'), 'Bearer member-token')
  assert.deepEqual(logins, [['http://jingliu.test/session', 'Bearer jingliu', { sub: 'member', username: '林晨', company: true }]])
  for (const [path, method] of [
    ['/jingliu/fwp/v2/jobs', 'POST'], ['/jingliu/fwp/v2/budget/me', 'GET'], ['/jingliu/fwp/media/generated/a.png', 'GET'], ['/jingliu/sfp/', 'GET'],
  ]) assert.equal((await check(path, { method })).status, 204, method + ' ' + path)
  const session = await check('/jingliu/_session', { kind: 'session' })
  assert.deepEqual([session.status, await session.json()], [200, { token: 'member-token', user: { id: 1000001 } }])
  assert.equal(logins.length, 1)
  // The other app has no company tenants, so the same account stays outside it.
  assert.equal((await check('/jubengongfang/v1/script-library', { mount: 'jubengongfang' })).status, 403)
  // A bound account signs in as its listed owner without the company check.
  assert.equal((await check('/jingliu/fwp/v2/projects', { account: 'editor' })).status, 204)
  assert.deepEqual(logins.at(-1), ['http://jingliu.test/session', 'Bearer jingliu', { sub: 'editor' }])
  // Signing out drops the cached session; Jingliu must then answer with an account that no binding owns.
  assert.equal((await check('/jingliu/fwp/v2/auth/logout', { method: 'POST' })).status, 204)
  openedId = 27
  assert.equal((await check('/jingliu/fwp/v2/projects')).status, 503)
})
