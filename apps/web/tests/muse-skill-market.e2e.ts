/** Optional client activation, persisted Skill versions and the retired account-site routes. */
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { chromium, type Browser, type Locator, type Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { Agent, AgentHandle, AgentSetup } from '@deepseek-ai/dsh-agent'
import { createUserMessage, LlmAdapter, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-muse-market'
import type {} from '@deepseek-ai/dsh-muse-market/activation'
import type {} from '@deepseek-ai/dsh-muse-market/cloud'
import type { MarketManifest } from '@deepseek-ai/dsh-muse-market'
import type { MarketPublication } from '@deepseek-ai/dsh-muse-market/cloud'
import { marketDigest, readMarketPackage } from '@deepseek-ai/dsh-muse-market/package'
import { compareOrRefreshGolden, launchWebScaffold, watchConsole, webSnapshotMode, type WebScaffold } from './scaffold.ts'
import { REPO_ROOT, openSettings, connectFreshWorkspaceZh, writeComposerDraft } from './support.ts'

const fixtureDirectory = fileURLToPath(new URL('./fixtures/muse-skill-market/', import.meta.url))
const marketPackage = join(REPO_ROOT, 'packages/host/muse-market')
const uiPackage = join(REPO_ROOT, 'packages/client/ui-muse-market')
const expected = fileURLToPath(new URL('./expected/muse-skill-market/behavior.expected.md', import.meta.url))
type Role = 'creator' | 'admin' | 'reader'
interface Archive {
  readonly manifest: MarketManifest
  readonly bytes: Buffer
  readonly sha256: string
  readonly body: string
}
interface AccountCounters {
  tenantStarts(): number
  legacyRequests(): { readonly catalog: number; readonly downloads: number }
}
interface MarketBrowserStack extends AccountCounters {
  readonly publisherId: string
  readonly publication: MarketPublication
  readonly localArchive: Archive
  readonly localArchiveV2: Archive
  readonly cloudArchive: Archive
  readonly authorName: string
  readonly authorFiles: Readonly<Record<string, Buffer>>
  login(role: Role): Promise<void>
}
declare module '@deepseek-ai/cordis' {
  interface Context { marketBrowserStack: MarketBrowserStack }
}

const localProvider = 'market-browser-keyless'
class BindingAdapter extends LlmAdapter {
  calls = 0
  override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return Promise.resolve({ provider, id: model, name: model, contextWindow: 128000 })
  }
  override async *stream(): AsyncIterable<StreamChunk> {
    this.calls++
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: 'The first task has bound its selected Skill version.' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: 'The first task has bound its selected Skill version.' } }
    yield { type: 'usage', usage: { inputTokens: 16, outputTokens: 8 } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

async function fixture() {
  const scaffold = await launchWebScaffold({
    extraOverlayPath: fileURLToPath(new URL('./pin-browse-picker.overlay.yml', import.meta.url)),
    profile: { packages: [{ dir: fixtureDirectory, enabled: true }, { dir: marketPackage }, { dir: uiPackage }], hmr: false },
    replayFixture: fileURLToPath(new URL('./fixtures/model-badge/session.v4.jsonl', import.meta.url)), replayProvidersOnly: true,
  })
  const owned: { browser?: Browser } = {}
  let stop = (): void => {}
  let stopAdapter = (): void => {}
  onTestFinished(async () => {
    try { await owned.browser?.close() } finally { stop(); stopAdapter(); await scaffold.close() }
  })
  const stack = scaffold.ctx.get('marketBrowserStack')
  if (stack === undefined) throw new Error('The real Skill-market browser fixture did not provide its deployment facts')
  let modelCalls = 0
  const adapter = new BindingAdapter()
  stopAdapter = scaffold.ctx.llm.registerAdapter([localProvider], adapter)
  stop = scaffold.ctx.on('llm/stream', (options, next) => {
    if (options.provider === localProvider) return next()
    modelCalls++; throw new Error('Skill-market UI must not call a paid model')
  })
  const artifacts = join(REPO_ROOT, '.artifacts/pr-integration-20261105/130-market-M4-browser')
  await mkdir(artifacts, { recursive: true })
  const evidence = await mkdtemp(join(artifacts, 'acceptance-'))
  const browser = owned.browser = await chromium.launch()
  return { scaffold, stack, evidence, browser, modelCalls: () => modelCalls, localModelCalls: () => adapter.calls }
}

// Muse keeps the optional plugin in Settings and omits it from the global sidebar.
const marketNavigation = (region: Locator) => region.getByRole('button', { name: /^(Skill 市场|Skill market)$/u })
const globalPanels = (page: Page) => page.getByRole('navigation', { name: /^(全局面板|Global panels)$/u })
const panel = (page: Page) => page.locator('[data-muse-skill-market]')
const tab = (root: Locator, name: string) => root.getByRole('tab', { name, exact: true }).or(root.getByRole('button', { name, exact: true }))

async function openMarketSettings(page: Page, language: 'zh' | 'en'): Promise<Locator> {
  await openSettings(page, language)
  const dialog = page.getByRole('dialog', { name: language === 'zh' ? '设置' : 'Settings', exact: true })
  await dialog.getByRole('navigation').waitFor()
  return dialog
}

async function openMarket(page: Page, language: 'zh' | 'en' = 'zh', firstVisit = true): Promise<Locator> {
  const settings = await openMarketSettings(page, language)
  const entry = marketNavigation(settings.getByRole('navigation'))
  await expect.poll(() => entry.count()).toBe(1)
  await entry.click()
  await settings.getByRole('button', { name: language === 'zh' ? '打开 Skill 市场' : 'Open Skill market', exact: true }).click()
  await settings.waitFor({ state: 'detached' })
  const root = panel(page)
  await expect.poll(() => root.count()).toBe(1)
  await root.waitFor({ state: 'visible' })
  const guide = page.getByRole('dialog', { name: language === 'zh' ? '欢迎来到 Muse Skill 市场' : 'Welcome to the Muse Skill market', exact: true })
  if (firstVisit) {
    await guide.waitFor()
    const lessons = language === 'zh'
      ? ['找到适合你的 Skill', '下载到 Muse，也可以导入 ZIP', '启用后，在新会话中使用']
      : ['Find a Skill for your task', 'Download to Muse or import a ZIP', 'Enable it for new chats']
    for (const [index, title] of lessons.entries()) {
      await guide.getByRole('heading', { name: title, exact: true }).waitFor()
      if (index < lessons.length - 1) await guide.getByRole('button', { name: language === 'zh' ? '下一步' : 'Next', exact: true }).click()
    }
    await guide.getByRole('button', { name: language === 'zh' ? '跳过指引' : 'Skip guide', exact: true }).click()
  }
  await expect.poll(() => guide.count()).toBe(0)
  await globalPanels(page).waitFor()
  expect(await marketNavigation(globalPanels(page)).count()).toBe(0)
  return root
}

async function createAgent(scaffold: WebScaffold, resumeSessionId?: SessionId): Promise<AgentHandle> {
  const setup: AgentSetup = agentCtx => scaffold.ctx.agentPresets.mount(agentCtx, 'minimal').then(() => undefined)
  const agentOptions = { provider: localProvider, model: 'keyless-scene' }
  if (resumeSessionId !== undefined) return await scaffold.ctx.agents.resume({ resumeSessionId, agentOptions, setup })
  return await scaffold.ctx.agents.create({
    sessionId: SessionId(randomUUID()), meta: { cwd: scaffold.workspaceCwd, agentPreset: 'minimal' }, agentOptions, setup,
  })
}

async function readSkill(scaffold: WebScaffold, agent: Agent, archive: Archive, enabled: boolean): Promise<void> {
  const definition = await scaffold.ctx.skills.get(archive.manifest.skills[0]!.name, { cwd: scaffold.workspaceCwd, scope: agent })
  if (!enabled) { expect(definition).toBeUndefined(); return }
  expect(definition?.source).toBe('muse-market')
  expect(definition?.content).toBe(archive.body)
  expect(definition?.resourceBase?.kind).toBe('directory')
  if (definition?.resourceBase?.kind !== 'directory') throw new Error('The enabled market Skill has no physical bundle directory')
  expect(await readFile(join(definition.resourceBase.path, 'references/rules.md'), 'utf8')).toBe('Preserve the source scene order.\n')
  expect(await readFile(join(definition.resourceBase.path, 'examples/scene.bin'))).toEqual(Buffer.from([0, 255, 1, 128]))
}

async function proveSkill(scaffold: WebScaffold, archive: Archive, enabled: boolean): Promise<void> {
  const handle = await createAgent(scaffold)
  try { await readSkill(scaffold, handle.agent, archive, enabled) } finally { await handle.dispose() }
}

async function layout(root: Locator) {
  return await root.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    const controls = Array.from(element.querySelectorAll<HTMLElement>('button, input:not([type="file"]), select, textarea'))
      .filter(control => control.getClientRects().length > 0)
    return { controls: controls.length, noHorizontalOverflow: element.scrollWidth <= element.clientWidth + 1,
      pageFits: document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      controlsFit: controls.every((control) => {
        const rect = control.getBoundingClientRect()
        return rect.width > 0 && rect.left >= bounds.left - 1 && rect.right <= bounds.right + 1
          && rect.left >= -1 && rect.right <= innerWidth + 1
      }) }
  })
}

async function readyPublication(root: Locator, stack: MarketBrowserStack): Promise<Locator> {
  const card = root.locator(`[data-market-publication="${stack.publication.id}"]`)
  await card.waitFor()
  await root.getByRole('status', { name: /^(正在加载|Loading)$/u }).waitFor({ state: 'detached' })
  expect(await root.getByRole('alert').count()).toBe(0)
  expect(await root.getByRole('button', { name: /^(重新加载原有技能|Retry original Skills)$/u }).count()).toBe(0)
  expect(stack.legacyRequests()).toEqual({ catalog: 0, downloads: 0 })
  return card
}

async function screenshots(browser: Browser, scaffold: WebScaffold, stack: MarketBrowserStack, evidence: string): Promise<unknown[]> {
  const result: unknown[] = []
  for (const language of ['zh', 'en'] as const) for (const theme of ['light', 'dark'] as const) for (const width of [1280, 420]) {
    await scaffold.ctx.settings.update('locale', { preference: language })
    await scaffold.ctx.settings.update('ui-theme', { preference: theme })
    const context = await browser.newContext({ viewport: { width: 1280, height: 960 }, locale: language === 'zh' ? 'zh-CN' : 'en-US',
      colorScheme: theme, reducedMotion: 'reduce' })
    try {
      const page = await context.newPage(), messages = watchConsole(page)
      await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
      const root = await openMarket(page, language)
      await readyPublication(root, stack)
      const collapse = page.getByRole('button', { name: language === 'zh' ? '收起侧边栏' : 'Collapse sidebar', exact: true })
      if (await collapse.isVisible()) await collapse.click()
      await page.setViewportSize({ width, height: 960 })
      await page.evaluate(() => document.fonts.ready)
      await expect.poll(() => page.locator('html').getAttribute('lang')).toBe(language === 'zh' ? 'zh-CN' : 'en')
      await expect.poll(() => page.locator('body').evaluate(element => element.hasAttribute('data-ds-dark-theme'))).toBe(theme === 'dark')
      await expect.poll(async () => {
        const facts = await layout(root)
        return facts.controls > 0 && facts.noHorizontalOverflow && facts.pageFits && facts.controlsFit
      }, { message: `Skill market ${language}/${theme}/${width}` }).toBe(true)
      const file = `native-${language}-${theme}-${width}.png`
      await page.screenshot({ path: join(evidence, file), fullPage: true, animations: 'disabled' })
      result.push({ language, theme, width, file: join(evidence, file), ...await layout(root) })
      expect(messages.pageErrors).toEqual([])
    } finally { await context.close() }
  }
  return result
}

it('imports exact disabled archives, activates real Skill bodies and restores the optional market plugin without duplicate controls', async () => {
  const f = await fixture(), { scaffold, stack } = f
  const page = await f.browser.newPage({ viewport: { width: 1280, height: 960 }, locale: 'zh-CN', reducedMotion: 'reduce' })
  const messages = watchConsole(page)
  const nativeResponses: { path: string; status: number; body: string }[] = []
  const nativeReads = new Set<Promise<void>>()
  page.on('response', (response) => {
    const path = new URL(response.url()).pathname
    if (!path.includes('/api/museMarket') && !(path === '/api' && response.request().postData()?.includes('museMarket'))) return
    const read = response.text().then((body) => { nativeResponses.push({ path, status: response.status(), body: body.slice(0, 8192) }) },
      (error: unknown) => { nativeResponses.push({ path, status: response.status(), body: String(error) }) })
    nativeReads.add(read)
    void read.finally(() => { nativeReads.delete(read) })
  })
  const originalDefaults = await scaffold.ctx.museMarketActivation.defaults()
  const retained = new Set<AgentHandle>()
  try {
    await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
    await connectFreshWorkspaceZh(page, scaffold.workspaceCwd)
    const composer = page.locator('[data-composer-input][contenteditable="true"]')
    await writeComposerDraft(page, composer, 'Preserved screenplay draft')
    expect(await composer.innerText()).toBe('Preserved screenplay draft')
    const root = await openMarket(page)
    await readyPublication(root, stack)
    await tab(root, '已安装').click()
    await expect.poll(() => root.getByRole('button', { name: '刷新', exact: true }).isEnabled()).toBe(true)
    await root.locator('input[type="file"]').setInputFiles({ name: 'local-scene-review.zip', mimeType: 'application/zip',
      buffer: stack.localArchive.bytes })
    const local = root.locator(`[data-market-local="${stack.localArchive.sha256}"]`)
    await local.waitFor()
    const installed = await scaffold.ctx.museMarket.installed()
    expect(installed).toHaveLength(1)
    expect(installed[0]?.enabled).toBe(false)
    expect(installed[0]?.release.sha256).toBe(stack.localArchive.sha256)
    expect(await scaffold.ctx.museMarketActivation.defaults()).toEqual(originalDefaults)
    await proveSkill(scaffold, stack.localArchive, false)
    const exported = await scaffold.ctx.museMarket.exportPackage(installed[0]!.release.id)
    expect(Buffer.from(exported.base64, 'base64')).toEqual(stack.localArchive.bytes)
    await local.getByRole('button', { name: '设为新会话默认版本', exact: true }).click()
    await page.getByRole('dialog', { name: '设为新会话默认版本', exact: true }).waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(() => page.getByRole('dialog').count()).toBe(0)
    expect(await scaffold.ctx.museMarketActivation.defaults()).toEqual(originalDefaults)
    await local.getByRole('button', { name: '设为新会话默认版本', exact: true }).click()
    await page.getByRole('dialog', { name: '设为新会话默认版本', exact: true }).getByRole('button', { name: '确认', exact: true }).click()
    await expect.poll(async () => (await scaffold.ctx.museMarketActivation.defaults()).defaults[0]?.releaseId)
      .toBe(installed[0]!.release.id)
    await proveSkill(scaffold, stack.localArchive, true)
    const old = await createAgent(scaffold)
    retained.add(old)
    const blank = await createAgent(scaffold)
    retained.add(blank)
    old.agent.send(createUserMessage({ content: [{ type: 'text', text: 'Retain the first selected Skill version for this scene.' }],
      source: { kind: 'user' } }), 'next-turn', true)
    await old.agent.whenIdle()
    const oldBinding = await scaffold.ctx.museMarketActivation.binding({ sessionId: old.agent.id })
    expect(oldBinding.phase).toBe('bound')
    expect(oldBinding.releases.map(item => item.release.id)).toEqual([installed[0]!.release.id])
    expect(old.agent.session.snapshotEvents().filter(event => event.type === 'muse-market/bound')).toHaveLength(1)
    expect((await scaffold.ctx.museMarketActivation.binding({ sessionId: blank.agent.id })).phase).toBe('blank')
    const defaultsV1 = await scaffold.ctx.museMarketActivation.defaults()
    await expect.poll(() => root.locator('input[type="file"]').isEnabled()).toBe(true)
    await root.locator('input[type="file"]').setInputFiles({ name: 'local-scene-review-v2.zip', mimeType: 'application/zip',
      buffer: stack.localArchiveV2.bytes })
    const versionTwo = root.locator(`[data-market-local="${stack.localArchiveV2.sha256}"]`)
    await versionTwo.waitFor()
    expect(await scaffold.ctx.museMarketActivation.defaults()).toEqual(defaultsV1)
    await versionTwo.getByRole('button', { name: '设为新会话默认版本', exact: true }).click()
    await page.getByRole('dialog', { name: '设为新会话默认版本', exact: true }).getByRole('button', { name: '确认', exact: true }).click()
    await expect.poll(async () => (await scaffold.ctx.museMarketActivation.defaults()).defaults[0]?.releaseId)
      .toBe(stack.localArchiveV2.sha256)
    expect(await scaffold.ctx.museMarketActivation.binding({ sessionId: old.agent.id })).toEqual(oldBinding)
    await readSkill(scaffold, old.agent, stack.localArchive, true)
    const blankV2 = await scaffold.ctx.museMarketActivation.binding({ sessionId: blank.agent.id })
    expect(blankV2.phase).toBe('blank')
    expect(blankV2.releases.map(item => item.release.id)).toEqual([stack.localArchiveV2.sha256])
    await readSkill(scaffold, blank.agent, stack.localArchiveV2, true)
    await proveSkill(scaffold, stack.localArchiveV2, true)
    await versionTwo.getByRole('button', { name: '停用新会话默认版本', exact: true }).click()
    await page.getByRole('dialog', { name: '停用新会话默认版本', exact: true }).getByRole('button', { name: '确认', exact: true }).click()
    await expect.poll(async () => (await scaffold.ctx.museMarketActivation.defaults()).defaults).toEqual([])
    await proveSkill(scaffold, stack.localArchiveV2, false)
    await readSkill(scaffold, old.agent, stack.localArchive, true)
    expect(await scaffold.ctx.museMarketActivation.binding({ sessionId: old.agent.id })).toEqual(oldBinding)
    const sessionId = old.agent.id
    await old.dispose()
    retained.delete(old)
    expect(scaffold.ctx.agents.get(sessionId)).toBeUndefined()
    expect(scaffold.ctx.sessions.get(sessionId)).toBeUndefined()
    expect(await scaffold.ctx.museMarketActivation.binding({ sessionId })).toEqual(oldBinding)
    const resumed = await createAgent(scaffold, sessionId)
    retained.add(resumed)
    expect(resumed.agent.id).toBe(sessionId)
    expect(resumed.agent.session.snapshotEvents().filter(event => event.type === 'muse-market/bound')).toHaveLength(1)
    expect(await scaffold.ctx.museMarketActivation.binding({ sessionId })).toEqual(oldBinding)
    await readSkill(scaffold, resumed.agent, stack.localArchive, true)
    const beforeCloudInstall = await scaffold.ctx.museMarketActivation.defaults()
    await tab(root, '发现').click()
    const cloud = await readyPublication(root, stack)
    await cloud.getByRole('button', { name: '安装此版本', exact: true }).click()
    await expect.poll(async () => (await scaffold.ctx.museMarket.installed()).length).toBe(3)
    const cloudInstalled = (await scaffold.ctx.museMarket.installed()).find(item => item.release.sha256 === stack.cloudArchive.sha256)
    expect(cloudInstalled?.enabled).toBe(false)
    expect(await scaffold.ctx.museMarketActivation.defaults()).toEqual(beforeCloudInstall)
    await proveSkill(scaffold, stack.cloudArchive, false)
    await root.getByRole('button', { name: '制作 Skill', exact: true }).click()
    const creator = page.getByRole('region', { name: '制作与上传 Skill', exact: true })
    await creator.waitFor()
    await page.getByRole('heading', { name: '制作与分享你的 Skill', exact: true }).waitFor()
    expect(await root.count()).toBe(0)
    await creator.getByRole('combobox', { name: /^本地 Skill/ }).selectOption(stack.authorName)
    for (const [label, value] of [['发布标识', 'browser-authored-package'], ['显示名称', 'Browser-authored review'],
      ['介绍', 'Review the original events and motives.'], ['版本号', '1.0.0'], ['授权协议', 'MIT'], ['分类', 'writing']]) {
      await creator.getByLabel(label!, { exact: true }).fill(value!)
    }
    await creator.getByLabel('使用前提', { exact: true }).fill('The original scene.')
    await creator.getByLabel('使用示例', { exact: true }).fill('Review this supplied scene.')
    await creator.getByRole('button', { name: '生成本地发布包', exact: true }).click()
    await expect.poll(async () => (await scaffold.ctx.museMarket.installed())
      .filter(item => item.release.manifest.name === 'browser-authored-package').length).toBe(1)
    const authored = (await scaffold.ctx.museMarket.installed()).find(item => item.release.manifest.name === 'browser-authored-package')!
    expect(authored.enabled).toBe(false)
    expect(await scaffold.ctx.museMarketActivation.defaults()).toEqual(beforeCloudInstall)
    const authoredPortrait = await creator.getByRole('complementary', { name: '卡片预览', exact: true }).locator('[data-market-portrait]').getAttribute('data-market-portrait')
    expect(authored.release.manifest.presetPortrait).toBe(authoredPortrait)
    const preparingDownload = page.waitForEvent('download')
    await creator.getByRole('button', { name: '导出发布包', exact: true }).click()
    const preparedDownload = await preparingDownload, preparedPath = join(f.evidence, 'native-authored.zip')
    await preparedDownload.saveAs(preparedPath)
    const preparedBytes = await readFile(preparedPath)
    expect(marketDigest(preparedBytes)).toBe(authored.release.id)
    const contents = readMarketPackage(preparedBytes, scaffold.ctx.museMarket.publicationStorage().limits)
    for (const [path, bytes] of Object.entries(stack.authorFiles)) {
      expect(Buffer.from(contents.files[`skills/${stack.authorName}/${path}`]!)).toEqual(bytes)
    }
    await page.getByRole('button', { name: '返回市场', exact: true }).click()
    await root.waitFor()
    await root.getByRole('button', { name: '上传 ZIP', exact: true }).click()
    await creator.waitFor()
    expect(await root.count()).toBe(0)
    const archiveSelection = creator.getByRole('combobox', { name: '选择已安装的发布包', exact: true })
    await archiveSelection.selectOption('')
    await expect.poll(() => archiveSelection.inputValue()).toBe('')
    await expect.poll(() => creator.getByRole('button', { name: '导出发布包', exact: true }).count()).toBe(0)
    await creator.locator('input[type="file"]').setInputFiles({ name: 'native-authored.zip', mimeType: 'application/zip', buffer: preparedBytes })
    await expect.poll(() => archiveSelection.inputValue()).toBe(authored.release.id)
    await expect.poll(() => creator.getByRole('button', { name: '导出发布包', exact: true }).isEnabled()).toBe(true)
    await expect.poll(() => creator.getByRole('complementary', { name: '卡片预览', exact: true })
      .locator('[data-market-portrait]').getAttribute('data-market-portrait')).toBe(authoredPortrait)
    expect(await scaffold.ctx.museMarket.installed()).toHaveLength(4)
    await creator.getByRole('combobox', { name: /^发布团队/ }).selectOption(stack.publisherId)
    await creator.getByRole('button', { name: '上传私有草稿', exact: true }).click()
    await expect.poll(async () => (await scaffold.ctx.museMarketCloud.catalog('', true))
      .filter(item => item.manifest.name === 'browser-authored-package').length).toBe(1)
    const authoredDraft = (await scaffold.ctx.museMarketCloud.catalog('', true))
      .find(item => item.manifest.name === 'browser-authored-package')!
    expect(authoredDraft).toMatchObject({ status: 'draft', revision: 1, sha256: authored.release.id })
    await root.waitFor()
    await expect.poll(() => root.locator(`[data-market-publication="${authoredDraft.id}"] [data-market-portrait]`)
      .getAttribute('data-market-portrait')).toBe(authoredPortrait)
    expect(await scaffold.ctx.museMarketActivation.defaults()).toEqual(beforeCloudInstall)
    await stack.login('reader')
    await root.getByRole('button', { name: '刷新', exact: true }).click()
    await expect.poll(async () => (await scaffold.ctx.museMarketCloud.identity()).publishers).toEqual([])
    await expect.poll(() => root.locator(`[data-market-publication="${authoredDraft.id}"]`).count()).toBe(0)
    await tab(root, '已安装').click()
    await root.locator(`[data-market-local="${stack.cloudArchive.sha256}"]`)
      .getByRole('button', { name: '移除本地版本', exact: true }).click()
    await expect.poll(async () => (await scaffold.ctx.museMarket.installed()).length).toBe(3)
    expect((await scaffold.ctx.museMarketCloud.getPublication(stack.publication.id)).sha256).toBe(stack.cloudArchive.sha256)
    expect(await scaffold.ctx.museMarketActivation.defaults()).toEqual(beforeCloudInstall)
    const ui = [...scaffold.ctx.loader.entries()].find(entry => entry.options.id === 'ui-muse-market')
    if (ui === undefined) throw new Error('The optional UI Loader row is missing')
    await ui.update({ disabled: true }); await scaffold.ctx.loader.await()
    await expect.poll(() => panel(page).count()).toBe(0)
    await expect.poll(() => composer.isVisible()).toBe(true)
    expect(await composer.innerText()).toBe('Preserved screenplay draft')
    expect(await scaffold.ctx.museMarket.installed()).toHaveLength(3)
    expect(await scaffold.ctx.museMarketActivation.defaults()).toEqual(beforeCloudInstall)
    const disabledSettings = await openMarketSettings(page, 'zh')
    expect(await marketNavigation(disabledSettings.getByRole('navigation')).count()).toBe(0)
    await page.keyboard.press('Escape')
    await disabledSettings.waitFor({ state: 'detached' })
    await ui.update({ disabled: false }); await scaffold.ctx.loader.await()
    const restored = await openMarket(page, 'zh', false)
    await readyPublication(restored, stack)
    expect(await panel(page).count()).toBe(1)
    const responsive = await screenshots(f.browser, scaffold, stack, f.evidence)
    expect(stack.legacyRequests()).toEqual({ catalog: 0, downloads: 0 })
    expect(f.modelCalls()).toBe(0)
    expect(f.localModelCalls()).toBe(1)
    expect(stack.tenantStarts()).toBe(0)
    expect(messages.pageErrors).toEqual([])
    await writeFile(join(f.evidence, 'native-proof.json'), JSON.stringify({
      importedDisabled: true, originalZipPreserved: true, cloudInstallDisabled: true,
      actualSkillBodyAndResourcesRead: true, defaultDisableRemovedSkill: true,
      importingV2DidNotChangeV1Default: true, explicitModalCasSelectedV2: true,
      executedSessionPinnedToV1AfterSwitchAndDisable: true, blankAndFreshAgentsReadV2: true,
      persistedAndResumedSessionReadV1: true,
      firstVisitGuideCompletedAndDismissed: true, returningVisitDidNotReopenGuide: true,
      actualFilesystemSkillPreparedThroughForm: true, preparedExportPreservedOriginalResources: true,
      dedicatedCreatorAndZipUploadUsed: true, creatorZipAndDraftPortraitIdentical: true,
      explicitNativeUploadCreatedOnlyPrivateDraft: true, creatorDraftHiddenAfterReaderSwitch: true,
      removedLocalCopyDidNotRemoveCloudPublication: true,
      cloudInstallDidNotChangeDefaults: true, uiUnloadPreservedLocalStorage: true,
      uiReenableRoots: 1, uiReenableNavigation: 1, externalModelCalls: f.modelCalls(), localModelCalls: f.localModelCalls(),
      tenantStarts: stack.tenantStarts(), legacyRequests: stack.legacyRequests(), responsive,
    }, null, 2) + '\n')
    await mkdir(dirname(expected), { recursive: true })
    await compareOrRefreshGolden(expected,
      '# Skill market browser behavior\n\n- First-visit guidance presents all three lessons and closes through its skip button; returning visits keep it dismissed.\n- ZIP import and cloud installation retain exact archives and remain disabled.\n- An explicit default loads the real Skill body, text references and binary resources in a new agent scope.\n- Importing V2 preserves the V1 default; an explicit confirmation selects V2 through compare-and-swap.\n- An executed Session retains V1 after the switch and disable; a blank Session and a fresh agent read V2.\n- Disabling removes the default from new agents, while installation does not change defaults.\n- A real filesystem Skill is prepared on its dedicated page, exported with its original text and binary resources, then imported through the dedicated ZIP page and explicitly uploaded as a private draft.\n- Creation, ZIP preview and the uploaded draft retain the same automatically matched character.\n- A creator draft disappears when a different reader account refreshes the page.\n- UI disable restores the original composer draft and preserves stored releases; re-enable restores one page and navigation entry.\n- Both languages and both themes fit at 1280px and 420px.\n- One scripted local model completion binds V1; no external model calls or cloud tenant starts occur.', webSnapshotMode())
  } catch (error) {
    await Promise.allSettled([...nativeReads])
    await writeFile(join(f.evidence, 'native-api.json'), JSON.stringify({ responses: nativeResponses,
      installed: await scaffold.ctx.museMarket.installed(), defaults: await scaffold.ctx.museMarketActivation.defaults() }, null, 2) + '\n')
    await page.screenshot({ path: join(f.evidence, 'native-failure.png'), fullPage: true, animations: 'disabled' })
    await writeFile(join(f.evidence, 'native-failure.aria.txt'), await page.locator('body').ariaSnapshot())
    await writeFile(join(f.evidence, 'native-failure.console.json'), JSON.stringify(messages, null, 2) + '\n')
    throw error
  } finally { for (const handle of [...retained].reverse()) await handle.dispose() }
}, 180000)

interface AccountGateway extends AccountCounters {
  readonly origin: string
  readonly roles: Readonly<Record<Role, { readonly id: string; readonly username: string }>>
  readonly password: string
  close(): Promise<void>
}

it('refuses the retired market page, assets and API before and after account sign-in', async () => {
  const accounts = new URL('./fixtures/muse-skill-market/accounts.mjs', import.meta.url)
  const { startAccounts } = await import(accounts.href) as { startAccounts: (root: string) => Promise<AccountGateway> }
  const root = await mkdtemp(join(tmpdir(), 'muse-retired-market-browser-'))
  const owned: { gateway?: AccountGateway; browser?: Browser } = {}
  onTestFinished(async () => {
    try { await owned.browser?.close() } finally {
      try { await owned.gateway?.close() } finally { await rm(root, { recursive: true, force: true }) }
    }
  })
  const gateway = owned.gateway = await startAccounts(root)
  const { origin, roles, password } = gateway
  const browser = owned.browser = await chromium.launch()
  const page = await browser.newPage()
  const retired = async () => {
    const response = await page.goto(origin + '/market')
    expect(response?.status()).toBe(404)
    expect(response?.url()).toBe(origin + '/market')
    expect(await response?.json()).toEqual({ error: 'market-disabled' })
    expect(await page.locator('#market-root, [data-muse-skill-market]').count()).toBe(0)
    for (const path of ['/market/client.js', '/market/protocol.js', '/market/style.css', '/market/catalog.css',
      '/market/config.json', '/market/catalog.json', '/market/downloads/retired.zip',
      '/api/market/v1/catalog?mine=true', '/api/market/v1/uploads']) {
      const result = await page.evaluate(async (url) => {
        const reply = await fetch(url, { method: url.endsWith('/uploads') ? 'POST' : 'GET', redirect: 'error' })
        const body: unknown = await reply.json()
        return { status: reply.status, type: reply.headers.get('content-type'), body }
      }, path)
      expect(result, path).toEqual({ status: 404, type: 'application/json', body: { error: 'market-disabled' } })
    }
  }
  await retired()
  const login = await page.request.post(origin + '/login', { headers: { origin }, maxRedirects: 0,
    form: { username: roles.reader.username, password } })
  expect(login.status()).toBe(303)
  const identity = await page.goto(origin + '/api/muse/identity')
  expect(identity?.status()).toBe(200)
  expect(await identity?.json()).toMatchObject({ accountId: roles.reader.id, admin: false })
  await retired()
  expect(gateway.legacyRequests()).toEqual({ catalog: 2, downloads: 2 })
  expect(gateway.tenantStarts()).toBe(0)
})
