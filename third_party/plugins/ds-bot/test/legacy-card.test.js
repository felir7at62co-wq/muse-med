// Exercise the real chat cards. Only the host responses, polling clock and embedded editor are simulated.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

const plugin = join(import.meta.dirname, '..')
const harness = process.env.DSH_HARNESS ?? join(plugin, '../../..')
const requireWeb = createRequire(join(harness, 'apps/web/package.json'))
const { JSDOM } = createRequire(join(harness, 'package.json'))('jsdom')
const { act, createElement: h } = requireWeb('react')
const { createRoot } = requireWeb('react-dom/client')
const { outputFiles } = await build({
  stdin: {
    contents: "export { AssetCard } from './src/client/asset-card.js'; export { CutCard } from './src/client/cut-card.js'",
    resolveDir: plugin,
  },
  bundle: true, write: false, format: 'cjs', platform: 'browser', external: ['react'],
})

const project = '/workspace/剧本'
const asset = (picked = 1) => ({
  project,
  card: { version: 1, items: [{
    id: 'a1', category: 'character', name: '陈山', picked, prompt: 'p',
    versions: [1, 2].map(n => ({ n, state: 'done', file: 'assets/陈山-v' + n + '.png', ref: 'r' + n })),
  }] },
})
const episodes = { project, episodes: [{ number: 2, state: 'make' }] }
const json = (data, status = 200) => Response.json(data, { status })

function page(t, desktop) {
  const dom = new JSDOM('<main></main>', { url: 'https://local.invalid/' })
  const { window } = dom
  window.dshDesktop = desktop
  const globals = { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true }
  const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)])
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value })
  const calls = []
  const quotes = []
  const sends = []
  const timers = new Map()
  let id = 0
  const module = { exports: {} }
  runInNewContext(outputFiles[0].text, {
    ...globals, URL, AbortController, module, exports: module.exports, require: requireWeb,
    fetch: (url, options) => {
      // Ignore aborts here so a late reply from the previous view can still be delivered.
      const pending = Promise.withResolvers()
      calls.push({ url: new URL(url), ...options, ...pending })
      return pending.promise
    },
    setTimeout: (fn, ms) => { timers.set(++id, { fn, ms }); return id },
    clearTimeout: key => timers.delete(key),
  })
  const container = window.document.querySelector('main')
  const root = createRoot(container)
  const send = text => sends.push(text)
  const inputActions = { insertQuote: (text, summary) => { quotes.push({ text, summary }); return true } }
  const hold = () => {}
  t.after(() => {
    act(() => root.unmount())
    dom.window.close()
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else delete globalThis[key]
    }
    assert.equal(timers.size, 0)
    assert.deepEqual(sends, [], 'viewing, selecting or refreshing never asks the Bot to generate')
  })
  const draw = (type, place = project, session = 'S') => {
    const cut = type === 'cut'
    const block = { meta: { kind: cut ? 'muse_cut_card' : 'muse_asset_card', project: place, episode: 2 } }
    act(() => root.render(type === null ? null : h(cut ? module.exports.CutCard : module.exports.AssetCard, {
      block, hold, inputActions, assetSession: session, cutSession: session, assetSend: send, cutSend: send,
    })))
  }
  const receive = async (reply, call = calls.at(-1)) => act(async () => {
    if (reply instanceof Error) call.reject(reply)
    else call.resolve(reply)
  })
  const button = label => {
    const node = [...container.querySelectorAll('button')].find(node => (node.getAttribute('aria-label') ?? node.textContent) === label)
    assert.ok(node, 'expected button ' + label)
    return node
  }
  const click = (...labels) => act(() => { for (const label of labels) button(label).click() })
  const tick = ms => {
    const entry = [...timers].find(([, timer]) => timer.ms === ms)
    assert.ok(entry, 'expected timer of ' + ms + ' ms')
    timers.delete(entry[0])
    // The fake host will settle that request in a later act(), outside this clock tick.
    act(() => { void entry[1].fn() })
  }
  const checkVersion = n => {
    assert.equal(button('Version ' + n).getAttribute('aria-pressed'), 'true')
    const image = button('陈山').querySelector('img')
    assert.equal(new URL(image.src).searchParams.get('path'), 'assets/陈山-v' + n + '.png')
  }
  const checkHistory = () => {
    assert.match(container.textContent, /read-only/)
    assert.doesNotMatch(container.textContent, /workspace/)
    assert.equal(container.querySelector('button, img, iframe'), null)
    assert.equal(timers.size, 0)
  }
  const showAsset = async () => {
    draw('asset')
    await receive(json(asset()))
    click('陈山')
    checkVersion(1)
  }
  return { calls, quotes, timers, container, draw, receive, button, click, tick, checkVersion, checkHistory, showAsset }
}

test('the current desktop renders both stored projects without calling any legacy host or loading a frame', t => {
  const ui = page(t, { legacyCards: false })
  ui.draw('asset')
  ui.checkHistory()
  assert.match(ui.container.textContent, /Asset card · 剧本/)
  ui.draw('cut', 'C:\\workspace\\剧本\\')
  ui.checkHistory()
  assert.match(ui.container.textContent, /Edit card · 剧本 · Episode 2/)
  assert.equal(ui.calls.length, 0)
})

test('cards with no conversation are read-only even without a desktop declaration', t => {
  const ui = page(t)
  for (const type of ['asset', 'cut']) {
    ui.draw(type, project, '')
    ui.checkHistory()
  }
  assert.equal(ui.calls.length, 0)
})

for (const type of ['asset', 'cut']) {
  test(type + ' history on an older host stops after a missing route or a returned HTML page', async t => {
    const ui = page(t, {})
    const responses = [json({}, 404), json({}, 410), new Response('<html></html>', { headers: { 'content-type': 'text/html' } })]
    for (const [i, response] of responses.entries()) {
      ui.draw(type, project, 'S' + i)
      await ui.receive(response)
      ui.checkHistory()
      assert.equal(ui.calls.length, i + 1)
    }
  })
}

test('a successful pick supersedes an older poll and blocks a second click or quote until confirmed', async t => {
  const ui = page(t)
  await ui.showAsset()
  ui.tick(10_000)
  const poll = ui.calls.at(-1)
  const delayed = Promise.withResolvers()
  await ui.receive({ ok: true, status: 200, json: () => delayed.promise }, poll)
  ui.click('Version 2', 'Version 2', 'Quote')
  assert.equal(ui.calls.length, 3)
  assert.equal(poll.signal.aborted, true)
  assert.equal(ui.timers.size, 0)
  assert.deepEqual(ui.quotes, [])
  assert.equal(ui.button('Quote').disabled, true)
  assert.match(ui.container.textContent, /Saving/)
  ui.checkVersion(1)
  const post = ui.calls.at(-1)
  assert.equal(post.url.pathname, '/api/muse-asset/pick')
  assert.equal(post.method, 'POST')
  assert.deepEqual(JSON.parse(post.body), { sessionId: 'S', project, id: 'a1', n: 2 })
  await ui.receive(json(asset(2)))
  await act(async () => delayed.resolve(asset(1)))
  ui.checkVersion(2)
  ui.click('Quote')
  assert.equal(ui.quotes[0].summary.body, '陈山 v2')
  assert.match(ui.quotes[0].text, /陈山-v2\.png/)
  assert.equal(ui.timers.size, 1)
})

const different = (field, value) => {
  const data = asset(2)
  data.card.items[0].versions[1][field] = value
  return data
}
for (const [name, response] of [
  ['HTTP error', json({ error: 'internal details' }, 500)], ['network interruption', new Error('internal details')],
  ['invalid JSON', new Response('{')], ['missing data', json({})], ['wrong project', json({ ...asset(2), project: '/other' })],
  ['old selection', json(asset(1))], ['missing version', json(asset(9))], ['different file', json(different('file', 'other.png'))],
  ['different reference', json(different('ref', 'other'))], ['unfinished image', json(different('state', 'making'))],
]) {
  test('asset pick with ' + name + ' keeps the old image and requires a fresh read before quoting', async t => {
    const ui = page(t)
    await ui.showAsset()
    ui.click('Version 2')
    await ui.receive(response)
    ui.checkVersion(1)
    assert.match(ui.container.textContent, /Version not confirmed/)
    assert.doesNotMatch(ui.container.textContent, /internal details/)
    assert.equal(ui.timers.size, 0)
    ui.click('Quote', 'Version 2', 'Refresh', 'Refresh')
    assert.deepEqual(ui.quotes, [])
    assert.equal(ui.calls.length, 3)
    assert.equal(ui.calls.at(-1).url.pathname, '/api/muse-asset/card')
    assert.equal(ui.calls.at(-1).cache, 'no-store')
    assert.equal(ui.calls.filter(call => call.method === 'POST').length, 1)
    assert.equal(ui.button('Quote').disabled, true)
    await ui.receive(json(asset(1)))
    ui.checkVersion(1)
    ui.click('Quote')
    assert.equal(ui.quotes[0].summary.body, '陈山 v1')
    assert.match(ui.quotes[0].text, /陈山-v1\.png/)
  })
}

test('a lost pick receipt can be reconciled to a new saved version without another write', async t => {
  const ui = page(t)
  await ui.showAsset()
  ui.click('Version 2')
  await ui.receive(new Error('offline'))
  ui.click('Refresh')
  await ui.receive(json(asset(2)))
  ui.checkVersion(2)
  ui.click('Quote')
  assert.equal(ui.quotes[0].summary.body, '陈山 v2')
  assert.equal(ui.calls.filter(call => call.method === 'POST').length, 1)
})

test('the newest-image default in an older manifest cannot resolve an unconfirmed pick', async t => {
  const ui = page(t)
  await ui.showAsset()
  ui.click('Version 2')
  await ui.receive(new Error('offline'))
  const noPick = asset()
  delete noPick.card.items[0].picked
  ui.click('Refresh')
  await ui.receive(json(noPick))
  ui.checkVersion(1)
  ui.click('Quote')
  assert.deepEqual(ui.quotes, [])
  assert.equal(ui.timers.size, 0)
  ui.click('Refresh')
  await ui.receive(json(asset(2)))
  ui.checkVersion(2)
  ui.click('Quote')
  assert.equal(ui.quotes[0].summary.body, '陈山 v2')
  assert.equal(ui.calls.filter(call => call.method === 'POST').length, 1)
})

test('missing pick route falls back to read-only history without polling', async t => {
  const ui = page(t)
  await ui.showAsset()
  ui.click('Version 2')
  await ui.receive(json({}, 404))
  ui.checkHistory()
  assert.equal(ui.calls.length, 2)
})

test('an unreadable saved selection stops polling without falling back to the newest picture', async t => {
  const ui = page(t)
  ui.draw('asset')
  await ui.receive(json(asset(7)))
  assert.match(ui.container.textContent, /Could not load the saved assets/)
  assert.equal(ui.container.querySelector('img'), null)
  assert.equal(ui.timers.size, 0)
  ui.click('Refresh')
  await ui.receive(json(asset(1)))
  ui.click('陈山')
  ui.checkVersion(1)
  ui.tick(10_000)
  await ui.receive(json({}, 500))
  ui.click('Quote', 'Version 2')
  assert.equal(ui.calls.length, 3)
  assert.deepEqual(ui.quotes, [])
  assert.equal(ui.timers.size, 0)
})

test('a stale project cannot apply its pick in another conversation, even after unmount', async t => {
  const ui = page(t)
  await ui.showAsset()
  ui.click('Version 2')
  const pick = ui.calls.at(-1)
  ui.draw('asset', project, 'S2')
  assert.equal(pick.signal.aborted, true)
  assert.equal(ui.container.querySelector('img'), null)
  await ui.receive(json(asset(2)), pick)
  assert.equal(ui.container.querySelector('img'), null)
  await ui.receive(json(asset(1)))
  ui.click('陈山')
  ui.checkVersion(1)
  ui.draw('asset', '/workspace/other', 'S2')
  assert.equal(ui.container.querySelector('img'), null)
  ui.draw(null)
  assert.equal(ui.calls.at(-1).signal.aborted, true)
  await ui.receive(json(asset(2)))
  assert.equal(ui.timers.size, 0)
})

test('a missing editor bundle removes the frame and its movement watcher', async t => {
  const ui = page(t)
  ui.draw('cut')
  await ui.receive(json(episodes))
  const frame = ui.container.querySelector('iframe')
  const script = frame.contentDocument.querySelector('script')
  act(() => script.onerror())
  ui.checkHistory()
  act(() => script.onload())
  ui.checkHistory()
  assert.equal(ui.calls.length, 1)
})

test('an episode reply for an unmounted editor never creates a frame', async t => {
  const ui = page(t)
  ui.draw('cut')
  ui.draw(null)
  assert.equal(ui.calls[0].signal.aborted, true)
  await ui.receive(json(episodes))
  assert.equal(ui.container.childElementCount, 0)
  assert.equal(ui.timers.size, 0)
})

test('a live editor checks version receipts and stops both timers if the episodes route disappears', async t => {
  const ui = page(t, { legacyCards: true })
  ui.draw('cut')
  await ui.receive(json(episodes))
  const frame = ui.container.querySelector('iframe')
  let host
  let destroyed = 0
  frame.contentWindow.EditCard = {
    mount(root, options) {
      host = options.host
      return { update: data => { root.textContent = String(data[0].number) }, destroy: () => { destroyed++ } }
    },
  }
  act(() => frame.contentDocument.querySelector('script').onload())
  assert.equal(frame.contentDocument.getElementById('root').textContent, '2')
  const choose = () => host.versionHost.chooseVersion('episode', 'shot', 'new', 'old')
  const bad = assert.rejects(choose(), /Version not confirmed/)
  await ui.receive(json({}))
  await bad
  const good = choose()
  await ui.receive(json({ changed: true, previousId: 'old' }))
  assert.equal((await good).changed, true)
  ui.tick(4000)
  assert.equal(ui.calls.at(-1).url.pathname, '/api/muse-cut/episodes')
  await ui.receive(json({}, 410))
  ui.checkHistory()
  assert.equal(destroyed, 1)
})
