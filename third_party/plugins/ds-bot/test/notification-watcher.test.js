import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import { build } from 'esbuild'

// The watcher, bundled once and run with a React stand-in whose effects run at once, so a
// name its effect reads but never defines fails here instead of in the shell's overlay slot.
const bundle = await build({
  entryPoints: [fileURLToPath(new URL('../src/client/notifications.js', import.meta.url))],
  bundle: true, format: 'cjs', platform: 'node', write: false,
  external: ['react', 'react-dom', '@deepseek-ai/dsh-client-ui-primitives'],
})
const badges = []
const module = { exports: {} }
runInNewContext(bundle.outputFiles[0].text, {
  module, exports: module.exports, URL, URLSearchParams, setTimeout, clearTimeout,
  window: { dsBotApp: { setBadge: (count) => { badges.push(count) }, notify: () => {} } },
  document: { hasFocus: () => true, visibilityState: 'visible' },
  require: (name) => {
    const platform = {
      react: {
        createContext: initial => ({ value: initial, Provider: ({ children }) => children }), useContext: ctx => ctx.value, useId: () => 'id',
        createElement: (type, props) => ({ type, props }), Fragment: 'fragment',
        useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
        useEffect: (run) => { run() }, useLayoutEffect: (run) => { run() }, useRef: current => ({ current }),
        useMemo: make => make(), useCallback: fn => fn, useSyncExternalStore: (subscribe, get) => get(),
      },
      'react-dom': { createPortal: node => node },
      '@deepseek-ai/dsh-client-ui-primitives': { MarkdownText: () => null },
    }
    if (!(name in platform)) throw new Error(`no platform module ${name}`)
    return platform[name]
  },
})
const { NotificationWatcher } = module.exports

const hook = value => select => select(value)

test('the watcher counts a Bot waiting on an approval from the shared work into the badge', () => {
  const bot = { id: 'a', name: 'Chief', sessionId: 'a' }
  NotificationWatcher({
    useSessions: hook({ byId: {} }),
    useSessionStatus: hook(new Map()),
    useRoster: hook({ ready: true, bots: [bot], rooms: [], questions: {} }),
    useWork: hook({ approvals: [{ id: 'p1', botId: 'a' }], userWaits: {} }),
    actions: {},
  })
  assert.deepEqual(badges, [1])
})
