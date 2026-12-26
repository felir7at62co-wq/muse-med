/** Muse composer and right-panel navigation with a synthetic workspace and a replay-only model catalog. */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { chromium, type Page } from 'playwright'
import { expect, it, onTestFinished } from 'vitest'
import { launchWebScaffold, watchConsole } from './scaffold.ts'

const workspaceName = '雨夜来信联合制作组重新校对第 2 季'
const modelName = 'DeepSeek-V4-Flash-Vision-Exp'
const evidence = process.env.DSH_UI_EVIDENCE_DIR

/**
 * Keep screenshots opt-in, outside the committed accessibility fixtures.
 * @param page - Isolated Web page.
 * @param name - Evidence filename stem.
 */
async function capture(page: Page, name: string): Promise<void> {
  if (!evidence) return
  await mkdir(evidence, { recursive: true })
  await page.screenshot({ path: join(evidence, `muse-${name}.png`) })
}

/**
 * Compare stock Web with the actual Muse workspace tab and picker visibility.
 * @param client - Client composition loaded on the isolated Web host.
 * @param firstUse - Let the host create its localized default instead of seeding a long project name.
 * @returns Browser and workspace references for the current test only.
 */
async function openWorkspace(client: 'desktop' | 'web', firstUse = false) {
  const root = await mkdtemp(join(tmpdir(), 'muse-composer-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const patches = loadOverlayPatches('muse-med', fileURLToPath(new URL('../../desktop-host/config/desktop.cordis.patch.yml', import.meta.url)))
  const entries = patches.flatMap(row => row.insert ?? []).filter(entry => entry.id === 'ui-muse-data')
  expect(entries.map(entry => entry.name)).toEqual(['@deepseek-ai/dsh-client-ui-muse-data'])
  const overlay = join(root, 'ui.patch.yml')
  const pickerPolicy = patches.filter(row => row.id === 'ui-agent-preset' || row.id === 'ui-plan')
  expect(pickerPolicy.map(row => row.disabled)).toEqual([true, true])
  await writeFile(overlay, JSON.stringify([...pickerPolicy, { insert: entries }]))
  const scaffold = await launchWebScaffold({
    replayFixture: fileURLToPath(new URL('../../../snapshots/web/plan-narrow-viewport/session.v3.jsonl', import.meta.url)),
    replayProvidersOnly: true, firstUse,
    ...client === 'desktop' && {
      extraOverlayPath: overlay,
      extraInstallAnchors: [fileURLToPath(new URL('../../../packages/client/ui-muse-data/package.json', import.meta.url))],
    },
  })
  onTestFinished(() => scaffold.close())
  if (!firstUse) await scaffold.ctx.workspaceRegistry.create(scaffold.workspaceCwd, workspaceName)
  const browser = await chromium.launch()
  onTestFinished(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'zh-CN', reducedMotion: 'reduce' })
  const tripwire = watchConsole(page)
  await page.addInitScript(() => { Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' }) })
  await page.goto(scaffold.authenticatedUrl, { waitUntil: 'load' })
  const chip = page.getByRole('button', { name: `选择工作区，当前为${firstUse ? '默认工作区' : workspaceName}`, exact: true })
  await chip.waitFor({ timeout: 15_000 })
  await page.evaluate(() => document.fonts.ready)
  const workspace = scaffold.ctx.workspaceRegistry.list()[0]
  if (!workspace) throw new Error('Selected workspace is missing')
  return { scaffold, workspace, page, chip, tripwire }
}

/**
 * Pin only the row content box to exercise exact container widths, independently of shell insets.
 * @param page - Isolated workspace with a long model name and high-impact permission.
 * @param width - Target content width in CSS pixels.
 */
async function checkControls(page: Page, width: number): Promise<void> {
  const row = page.locator('[data-composer-workspace]').locator('../..')
  await row.evaluate((element, width) => {
    element.style.boxSizing = 'content-box'
    element.style.width = `${width}px`
  }, width)
  await expect.poll(() => row.evaluate((element) => {
    const bounds = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    const boxes = [...element.querySelectorAll('button')].map(button => button.getBoundingClientRect())
      .filter(box => box.width > 0 && box.height > 0)
    return {
      width: Math.round(bounds.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)),
      contained: boxes.every(box => box.left >= bounds.left - 1 && box.right <= bounds.right + 1),
      separate: boxes.every((box, index) => boxes.slice(index + 1).every(other =>
        box.right <= other.left || box.left >= other.right || box.bottom <= other.top || box.top >= other.bottom)),
      singleLine: boxes.every(box => Math.abs(box.top - boxes[0]!.top) < 8),
    }
  })).toEqual({ width, contained: true, separate: true, singleLine: true })
  expect(await row.getByRole('button', { name: '添加文件或调用指令' }).isVisible()).toBe(true)
  expect(await row.getByRole('button', { name: '发送消息' }).isVisible()).toBe(true)
  expect(await row.getByText('完全权限', { exact: true }).evaluate(element =>
    element.clientWidth > 0 && element.scrollWidth <= element.clientWidth)).toBe(true)
  expect(await row.getByText('第 2 季', { exact: true }).evaluate(element =>
    element.clientWidth > 0 && element.scrollWidth <= element.clientWidth)).toBe(true)
  expect(await row.locator('[data-composer-model]').getAttribute('aria-label')).toContain(modelName)
}

it.each(['desktop', 'web'] as const)('keeps the workspace suffix, risk level and model available with both sidebars open (%s)', async (client) => {
  const { page, chip, scaffold, tripwire } = await openWorkspace(client)
  expect(await page.locator('[data-composer-workspace]').getByRole('button').count()).toBe(client === 'desktop' ? 1 : 2)
  const input = page.locator('[data-composer-input]').first()
  const model = page.locator('[data-composer-model]')
  await expect.poll(() => model.getAttribute('aria-label')).toContain('DeepSeek-V4-Flash')
  await model.click()
  await page.getByRole('menuitem', { name: /^模型/ }).click()
  await page.getByRole('menuitemradio', { name: modelName, exact: true }).click()
  await expect.poll(() => model.getAttribute('aria-label')).toContain('推理等级')
  const permission = page.getByRole('button', { name: /^访问模式/ })
  await permission.click()
  await page.getByRole('menuitem', { name: '完全权限' }).click()
  const dialog = page.getByRole('dialog', { name: '确认启用完全权限？' })
  const enable = dialog.getByRole('button', { name: '启用完全权限' })
  expect(await enable.isDisabled()).toBe(true)
  await dialog.getByRole('checkbox').check()
  await enable.click()
  await permission.getByText('完全权限', { exact: true }).waitFor()
  await input.fill('保留这段草稿')
  await input.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229 })
  await page.keyboard.press('Meta+Shift+b')
  const panel = page.locator('[data-sidebar-right-panel][data-sidebar-right-open]')
  await panel.waitFor({ timeout: 5_000 })
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
    await page.getByRole('button', { name: '收起侧边栏', exact: true }).click()
    await page.getByRole('button', { name: '打开侧边栏', exact: true }).click()
    await page.keyboard.press('Meta+Shift+b')
    await panel.waitFor({ state: 'hidden' })
    await page.keyboard.press('Meta+Shift+b')
    await panel.waitFor()
    await capture(page, `composer-${client}-${theme}`)
    await page.setViewportSize({ width: 1680, height: 860 })
    for (const width of [390, 459, 460, 461, 529, 530, 531]) await checkControls(page, width)
    await page.locator('[data-composer-workspace]').locator('../..').evaluate((element) => {
      element.style.removeProperty('width')
      element.style.removeProperty('box-sizing')
    })
    await page.setViewportSize({ width: 1280, height: 860 })
  }
  await input.focus()
  await page.keyboard.press('Tab')
  await chip.focus()
  await page.getByRole('tooltip').filter({ hasText: workspaceName }).waitFor()
  await model.focus()
  await page.getByRole('tooltip').filter({ hasText: modelName }).waitFor()
  await chip.click()
  await page.getByRole('menuitem', { name: workspaceName, exact: true }).waitFor()
  await page.keyboard.press('Escape')
  expect(await input.innerText()).toContain('保留这段草稿')
  expect(scaffold.ctx.agents.list().flatMap(agent => agent.session.snapshotEvents())
    .filter(event => event.type === 'user/message' || event.type === 'turn/start')).toEqual([])
  expect(tripwire.pageErrors).toEqual([])
})

it('shows the full default workspace between open sidebars and retains the attachment command menu', async () => {
  const { page, chip, tripwire } = await openWorkspace('desktop', true)
  await page.keyboard.press('Meta+Shift+b')
  await page.locator('[data-sidebar-right-panel][data-sidebar-right-open]').waitFor()
  await expect.poll(() => chip.getByText('默认工作区', { exact: true }).evaluate(label =>
    label.clientWidth > 0 && label.scrollWidth <= label.clientWidth)).toBe(true)
  await capture(page, 'composer-default')
  await page.getByRole('button', { name: '添加文件或调用指令', exact: true }).click()
  const commands = page.getByRole('listbox', { name: '触发候选建议' })
  await commands.getByRole('option').first().waitFor()
  await page.keyboard.press('Escape')
  await commands.waitFor({ state: 'hidden' })
  expect(await chip.isVisible()).toBe(true)
  expect(tripwire.pageErrors).toEqual([])
})

it('opens current files and workspace management separately without changing workspace or opening a file', async () => {
  const { page, chip, workspace, scaffold, tripwire } = await openWorkspace('desktop')
  await page.keyboard.press('Meta+Shift+b')
  const panel = page.locator('[data-sidebar-right-panel][data-sidebar-right-open]')
  const files = panel.getByRole('button', { name: /^浏览当前文件(?:\s|$)/ })
  await files.waitFor({ timeout: 5_000 })
  expect(await files.getAttribute('aria-keyshortcuts')).toBe('Alt+Meta+P')
  await capture(page, 'workspace-guide')
  await files.focus()
  await page.getByRole('tooltip').filter({ hasText: '浏览会话工作区的文件' }).waitFor()
  await files.click()
  const navigator = panel.locator('[data-files-navigator]')
  await navigator.waitFor()
  expect(await navigator.getAttribute('data-files-root')).toBe(workspace.path)
  await panel.locator('[data-dockkit-add-tab]').click()
  const manage = panel.getByRole('button', { name: '管理工作区', exact: true })
  await manage.hover()
  await page.getByRole('tooltip').filter({ hasText: '查看当前目录或添加文件夹' }).waitFor()
  await manage.click()
  const directory = panel.getByRole('region', { name: '管理工作区', exact: true })
  await directory.getByText(workspaceName, { exact: true }).waitFor()
  expect(await directory.getByRole('button', { name: '添加工作区', exact: true }).isEnabled()).toBe(true)
  expect(await navigator.isVisible()).toBe(false)
  expect(await chip.isVisible()).toBe(true)
  expect(scaffold.ctx.workspaceRegistry.list().map(item => item.path)).toEqual([workspace.path])
  expect(workspace.sessionIds).toHaveLength(1)
  expect(tripwire.pageErrors).toEqual([])
})
