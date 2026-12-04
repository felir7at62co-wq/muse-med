import assert from 'node:assert/strict'
import { test } from 'node:test'
import { feishuLinkOf, openSignInPage } from './signin-page.ts'

const PAGE = 'https://muse.aigc-pipeline.cn/auth/feishu/start?desktop_login=a1&x=中文#top'

test('the Feishu link carries the whole sign-in page, encoded once', () => {
  const link = feishuLinkOf(PAGE)
  assert.ok(link.startsWith('feishu://applink/client/web_url/open?'))
  const query = new URLSearchParams(link.slice(link.indexOf('?') + 1))
  assert.equal(query.get('mode'), 'window')
  assert.equal(query.get('url'), PAGE)
})

test('the sign-in page opens in Feishu when Feishu takes the link', async () => {
  const opened: string[] = []
  assert.equal(await openSignInPage(PAGE, async url => { opened.push(url) }), 'feishu')
  assert.deepEqual(opened, [feishuLinkOf(PAGE)])
})

test('a phone without Feishu opens the sign-in page in its browser', async () => {
  const opened: string[] = []
  const open = async (url: string) => { opened.push(url); if (url.startsWith('feishu:')) throw new Error('No Activity found to handle Intent') }
  assert.equal(await openSignInPage(PAGE, open), 'browser')
  assert.deepEqual(opened, [feishuLinkOf(PAGE), PAGE])
})

test('a phone that can open neither says so', async () => {
  assert.equal(await openSignInPage(PAGE, async () => { throw new Error('nothing handles it') }), 'none')
})
