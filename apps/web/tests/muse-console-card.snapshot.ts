/** Replay the console task card and check edits through the signed-in account's Web Host connection. */
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type Page } from 'playwright'
import { expect, it } from 'vitest'
import type {} from '@deepseek-ai/dsh-session-query'
import {
  assertFixtureInventory, captureStableAria, compareOrRefreshGolden, launchWebScaffold, seedSession,
  watchConsole, type WebScaffold,
} from './scaffold.ts'
import { newEnglishPage, REPO_ROOT } from './support.ts'

const DIR = fileURLToPath(new URL('../../../snapshots/web/muse-console-card', import.meta.url))
const CARD = '[data-muse-console-card="tasks"]'
const PROJECT_CARD = '[data-muse-console-card="projects"]'
const ROW = '[data-muse-console-task="7"]'
const API = '/console/api/muse'
const TASKS_URL = '/console/tasks'
const TITLE = 'Night-light pickup'
const OLD_NOTE = 'Check the first render'
const NEW_NOTE = 'Review the approved render'
const WEB_NOTE = 'The console changed this note'
const PRIVATE_TITLE = 'Internal production notes'
const PROJECT_TITLE = 'Night-light project'
const EDIT_TOKEN = 'console-fixture-team-lead'
const MEMBER_TOKEN = 'console-fixture-member'
const PLAN_TOKEN = 'ExampleTaskEditToken0000'
const ROW_VERSION = 3

interface Task {
  readonly id: number
  readonly title: string
  readonly version: number
  readonly note: string
  readonly due: string
  readonly stage: { readonly name: string }
}

interface Change {
  readonly ability: string
  readonly id: number
  readonly version: number
  readonly fields: { readonly note: string; readonly due: string }
}

function send(response: ServerResponse, value: object, status = 200): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value))
}

async function receive(request: IncomingMessage): Promise<unknown> {
  request.setEncoding('utf8')
  let payload = ''
  for await (const chunk of request) payload += String(chunk)
  return JSON.parse(payload)
}

async function startConsole() {
  let task: Task = { id: 7, title: TITLE, version: ROW_VERSION, note: OLD_NOTE, due: '2026-12-12', stage: { name: '出片' } }
  const privateRow: Task = { id: 22, title: PRIVATE_TITLE, version: 1, note: '', due: '2026-12-14', stage: { name: '剧本' } }
  const mutations: string[] = []
  let plan: Change | undefined
  function apply(fields: Change['fields']): void {
    task = { ...task, ...fields, version: task.version + 1 }
  }

  async function respond(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const path = new URL(request.url ?? '/', 'http://localhost').pathname
    if (request.method === 'GET' && path === TASKS_URL) {
      response.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' }).end([task.title, task.note, task.due].join(' | '))
      return
    }
    if (request.method === 'POST' && path === '/logout') {
      response.writeHead(request.headers.cookie === '__Host-muse=' + EDIT_TOKEN ? 204 : 401).end()
      return
    }
    if (!path.startsWith(API + '/')) {
      response.writeHead(404).end()
      return
    }
    const token = request.headers['x-muse-account-token']
    const canEdit = token === EDIT_TOKEN
    if ((!canEdit && token !== MEMBER_TOKEN) || request.headers.origin !== undefined || request.headers.cookie !== undefined) {
      send(response, { error: 'unauthorized' }, 401)
      return
    }
    if (request.method === 'GET' && path === API + '/abilities/tasks.list') {
      const rows = [{ ...task, canEdit }, ...(canEdit ? [{ ...privateRow, canEdit: false }] : [])]
      send(response, { version: 2, at: 1786406400000, do: 'tasks.list', result: { rows } })
      return
    }
    if (request.method === 'GET' && path === API + '/abilities/projects.list') {
      send(response, { version: 2, at: 1786406400000, do: 'projects.list', result: { projects: [{ name: PROJECT_TITLE }] } })
      return
    }
    if (request.method !== 'POST' || !canEdit) {
      send(response, { error: 'forbidden' }, 403)
      return
    }
    if (path === API + '/prepare') {
      const change = await receive(request) as Change
      mutations.push('prepare')
      if (change.ability !== 'tasks.edit' || change.id !== task.id || change.version !== task.version) {
        send(response, { error: 'conflict' }, 409)
        return
      }
      plan = change
      send(response, { state: 'prepared', ability: 'tasks.edit', token: PLAN_TOKEN })
      return
    }
    if (path === API + '/commit') {
      const payload = await receive(request) as { readonly token: string }
      mutations.push('commit')
      const prepared = plan
      plan = undefined
      if (payload.token !== PLAN_TOKEN || prepared?.version !== task.version) {
        send(response, { error: 'conflict' }, 409)
        return
      }
      apply(prepared.fields)
      send(response, { state: 'done', ability: 'tasks.edit', result: { version: task.version, changed: [], batch: null } })
      return
    }
    response.writeHead(404).end()
  }

  const server = createServer((request, response) => {
    void respond(request, response).catch(() => { send(response, { error: 'fixture_request_failed' }, 500) })
  })
  const listening = once(server, 'listening')
  server.listen(0, '127.0.0.1')
  await listening
  const address = server.address()
  if (address === null || typeof address === 'string') throw Error('Missing console fixture port')
  return {
    origin: 'http://127.0.0.1:' + String(address.port),
    current: () => task,
    editOnWeb: (note: string) => { apply({ note, due: task.due }) },
    mutations,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error === undefined) resolve()
        else reject(error)
      })
    }),
  }
}

async function selectConversation(page: Page, scaffold: WebScaffold): Promise<void> {
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  await page.getByRole('button', { name: 'Configure later', exact: true }).click()
  await page.getByRole('treeitem').first().click()
  await page.getByRole('treeitem').nth(1).click()
  await page.locator(CARD).getByText(TITLE, { exact: true }).waitFor()
}

it('replays the task card, synchronizes explicit edits, and reloads on a conflicting console edit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'muse-console-card-'))
  let consoleFixture: Awaited<ReturnType<typeof startConsole>> | undefined
  let scaffold: WebScaffold | undefined
  let browser: Browser | undefined
  try {
    consoleFixture = await startConsole()
    const { origin, current, editOnWeb, mutations } = consoleFixture
    const accountHome = join(root, 'account')
    await mkdir(accountHome, { mode: 0o700 })
    const accountFile = join(accountHome, 'session.json')
    const signIn = async (username: string, token: string): Promise<void> => {
      await writeFile(accountFile, JSON.stringify({
        baseUrl: origin, cookie: '__Host-muse=' + token, username, revision: 'console-replay-' + username,
      }), { mode: 0o600 })
    }
    await signIn('team-lead', EDIT_TOKEN)
    const overlay = join(root, 'account.patch.json')
    await writeFile(overlay, JSON.stringify([{ insert: [
      { id: 'muse-account', name: '@deepseek-ai/dsh-muse-account', config: { baseUrl: origin, accountHome, consoleCards: true } },
      { id: 'ui-muse-account', name: '@deepseek-ai/dsh-client-ui-muse-account', config: { feedbackUrl: 'https://example.invalid/feedback' } },
    ] }]))
    scaffold = await launchWebScaffold({ harnessHome: join(root, 'profile'), deepSeekMissingCredential: true,
      extraOverlayPath: [overlay, join(REPO_ROOT, 'apps/web/tests/pin-browse-picker.overlay.yml')],
      extraInstallAnchors: [join(REPO_ROOT, 'apps/desktop-host/package.json')],
    })
    const session = await seedSession(scaffold, await readFile(join(DIR, 'session.v4.jsonl'), 'utf8'), 'muse-console-card-recorded')
    const { workspaceCwd } = scaffold
    const capture = (page: Page, selector = CARD): Promise<string> => captureStableAria(page, selector, workspaceCwd,
      { replacements: [[origin, '{{consoleOrigin}}']] })

    browser = await chromium.launch()
    const lead = await newEnglishPage(browser)
    const leadConsole = watchConsole(lead)
    const consoleFromBrowser: string[] = []
    lead.on('request', (request) => {
      if (request.url().startsWith(origin + API)) consoleFromBrowser.push(request.url())
    })
    await selectConversation(lead, scaffold)
    const project = lead.locator(PROJECT_CARD)
    await project.getByText(PROJECT_TITLE, { exact: true }).waitFor()
    expect(await project.getByRole('link', { name: 'Open in Console', exact: true }).getAttribute('href')).toBe(origin + '/console/projects')
    const projectView = await capture(lead, PROJECT_CARD)
    const card = lead.locator(CARD)
    const row = card.locator(ROW)
    const edit = row.getByRole('button', { name: 'Edit', exact: true })
    const note = row.getByRole('textbox', { name: 'Note', exact: true })
    const due = row.getByRole('textbox', { name: 'Due date', exact: true })
    const save = row.getByRole('button', { name: 'Save', exact: true })
    expect(await card.getByRole('button', { name: 'Edit', exact: true }).count()).toBe(1)
    await card.getByText(PRIVATE_TITLE, { exact: true }).waitFor()
    const persistedBefore = await scaffold.ctx.sessionQuery.readSession(session)

    await edit.click()
    await note.fill(NEW_NOTE)
    await due.fill('2026-12-15')
    expect(mutations).toEqual([])
    const beforeSave = await capture(lead)
    const samePage = await lead.evaluate(() => performance.timeOrigin)
    await save.click()
    await card.and(lead.locator('[aria-busy="false"]')).getByText('Saved to Muse Console.', { exact: true }).waitFor()
    expect(current()).toMatchObject({ version: ROW_VERSION + 1, note: NEW_NOTE, due: '2026-12-15' })
    expect(await row.getByText(NEW_NOTE, { exact: true }).count()).toBe(1)
    expect(mutations).toEqual(['prepare', 'commit'])
    const afterSave = await capture(lead)

    const open = card.getByRole('link', { name: 'Open task board', exact: true })
    expect(await open.getAttribute('href')).toBe(origin + TASKS_URL)
    const [webConsole] = await Promise.all([lead.waitForEvent('popup'), open.click()])
    try {
      await webConsole.waitForURL(origin + TASKS_URL)
      await webConsole.getByText([TITLE, NEW_NOTE, '2026-12-15'].join(' | '), { exact: true }).waitFor()
      expect(await webConsole.evaluate(() => window.opener === null)).toBe(true)
    } finally { await webConsole.close() }

    await edit.click()
    await note.fill('This draft was based on an earlier task version')
    editOnWeb(WEB_NOTE)
    await save.click()
    await card.getByText(WEB_NOTE, { exact: true }).waitFor()
    await card.getByText('This task changed. Review the latest version before editing again.', { exact: true }).waitFor()
    expect(current()).toMatchObject({ version: ROW_VERSION + 2, note: WEB_NOTE })
    expect(mutations).toEqual(['prepare', 'commit'])
    const afterConflict = await capture(lead)
    expect(await lead.evaluate(() => performance.timeOrigin)).toBe(samePage)
    expect(await lead.locator('[data-conversation-content]').getAttribute('data-conversation-session')).toBe(session)
    expect(consoleFromBrowser).toEqual([])
    expect(leadConsole.pageErrors).toEqual([])

    const logout = await scaffold.hostFetch('/api/museAccount/logout', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ type: 'client-request', rpcId: 'console-evidence-logout', method: 'museAccount/logout', payload: { args: {} } }),
    })
    const loggedOut: unknown = await logout.json()
    expect(loggedOut).toMatchObject({ result: { ok: true, value: { state: 'signed-out' } } })
    await card.getByText('Confirm your sign-in in Muse Settings, then refresh the card.', { exact: true }).waitFor()
    expect(await card.getByText(TITLE, { exact: true }).count()).toBe(0)
    expect(await project.getByText(PROJECT_TITLE, { exact: true }).count()).toBe(0)
    expect(await lead.evaluate(() => performance.timeOrigin)).toBe(samePage)
    const signedOut = await capture(lead)
    await lead.context().close()

    await signIn('member', MEMBER_TOKEN)
    const member = await newEnglishPage(browser)
    await selectConversation(member, scaffold)
    const readOnly = member.locator(CARD)
    expect(await readOnly.getByText(PRIVATE_TITLE, { exact: true }).count()).toBe(0)
    expect(await readOnly.getByRole('button', { name: 'Edit', exact: true }).count()).toBe(0)
    await readOnly.getByText(WEB_NOTE, { exact: true }).waitFor()
    const memberView = await capture(member)
    expect((await scaffold.ctx.sessionQuery.readSession(session)).events).toEqual(persistedBefore.events)
    const milestones = [
      ['Projects in the same turn', projectView], ['Editing as a team lead', beforeSave], ['Saved in the console', afterSave],
      ['A concurrent edit', afterConflict], ['Signed out from another client', signedOut],
      ['A member reopening the same conversation', memberView],
    ] as const
    const snapshot = milestones.map(([heading, content]) => '## ' + heading + '\n\n' + content).join('\n\n')
    await compareOrRefreshGolden(join(DIR, 'ui.expected.md'), snapshot, scaffold.mode)
    await assertFixtureInventory(DIR, ['session.v4.jsonl', 'ui.expected.md'])
  } finally {
    try { await browser?.close() }
    finally {
      try { await scaffold?.close() }
      finally {
        try { await consoleFixture?.close() }
        finally { await rm(root, { recursive: true, force: true }) }
      }
    }
  }
}, 180_000)
