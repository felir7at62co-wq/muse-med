import { mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';

test('ADX board displays a complete reading, searches and pages through it on narrow screens', async ({ page }) => {
  const entries = Array.from({ length: 27 }, (_, index) => ({ rank: index + 1, sourceId: String(index + 1),
    title: index === 26 ? '家庭伦理样本' : `测试作品 ${index + 1}`, sourceMetrics: { consumeNum: '60.6w', totalConsumeNum: '130.4w' },
    materialCount: 2, tags: index === 26 ? ['家庭'] : ['都市'] }));
  await page.route('**/api/adx/board', route => route.fulfill({ json: { configured: true,
    lastAttempt: { status: 'failed', reason: 'vpn-down', finishedAt: '2026-12-07T01:10:00Z' },
    latest: { schema: 1, source: 'ADX', board: '短剧热力榜', sourceUrl: 'https://adxray-app.dataeye.com/rank/playlet-popularity',
      boardDate: '2026-12-06', observedAt: '2026-12-07T01:00:00Z', coverage: { total: 27, pagesRead: 2, partial: false }, entries } } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'ADX 热力榜' }).click();
  const board = page.getByTestId('adx-board');
  await expect(board).toContainText('2026-12-06');
  await expect(board).toContainText('VPN 未连接');
  await expect(board).toContainText('60.6w');
  await board.getByRole('button', { name: '下一页' }).click();
  await expect(board).toContainText('家庭伦理样本');
  await board.getByLabel('搜索 ADX 作品或标签').fill('家庭');
  await expect(board).toContainText('家庭伦理样本');
  await expect(board).not.toContainText('测试作品 1');
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(board.getByLabel('搜索 ADX 作品或标签')).toBeVisible();
  await expect(board.locator('.adx-cards').getByText('60.6w')).toBeVisible();
  await expect(board.locator('.adx-cards').getByText('130.4w')).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  mkdirSync('artifacts', { recursive: true });
  await page.screenshot({ path: 'artifacts/adx-narrow-dark.png', fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.screenshot({ path: 'artifacts/adx-desktop-light.png', fullPage: true });
});

test('a first failed collection does not claim there is an older board', async ({ page }) => {
  await page.route('**/api/adx/board', route => route.fulfill({ json: { configured: true, latest: null,
    lastAttempt: { status: 'failed', reason: 'vpn-down', finishedAt: '2026-12-07T01:10:00Z' } } }));
  await page.goto('/');
  await page.getByRole('button', { name: 'ADX 热力榜' }).click();
  const board = page.getByTestId('adx-board');
  await expect(board).toContainText('尚无完整数据');
  await expect(board).not.toContainText('显示上次完整数据');
});
