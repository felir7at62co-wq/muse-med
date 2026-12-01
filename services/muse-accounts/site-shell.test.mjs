import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { siteNavigation } from './site-shell.mjs'
import { feedbackPage } from './feedback-page.mjs'

test('the site header shows the formal Muse spider and follows the console structure', () => {
  const staff = siteNavigation({ active: 'computers', username: '<周小满>' })
  assert.match(staff, /<img class="site-brand-mark" src="\/assets\/muse-logo.png"/)
  assert.match(staff, /class="site-brand" href="\/console\/"/)
  assert.deepEqual([...staff.matchAll(/<a href="([^"]+)"/g)].map(match => match[1]), ['/console/', '/computers', '/data/'])
  assert.match(staff, /href="\/computers" aria-current="page"/)
  assert.ok(staff.includes('&lt;周小满&gt;') && !staff.includes('<周小满>'))
  for (const old of ['工作台', 'Token 用量', '创作工作台', '/admin/usage', '/workbench']) assert.ok(!staff.includes(old), old)
  assert.match(siteNavigation({ admin: true }), /href="\/admin">用户管理</)
  assert.match(siteNavigation({ auth: true }), /class="site-brand" href="\/login"/)
})

test('the feedback page uses the shared header', () => {
  const page = feedbackPage({ username: 'a', admin: false }, 'production')
  assert.match(page, /src="\/assets\/muse-logo.png"/)
  assert.ok(!page.includes('<svg viewBox="0 0 100 100">'), 'no cartoon star left')
})

test('the logo is a byte copy of the app logo', () => {
  const copy = readFileSync(new URL('./assets/muse-logo.png', import.meta.url))
  const original = new URL('../../apps/web/public/muse-med-logo.png', import.meta.url)
  assert.ok(copy.equals(readFileSync(original)))
})
