import { test, expect, type Page, type CDPSession } from '@playwright/test';

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('blackout-online-prompt-v1', 'seen');
    if (!localStorage.getItem('blackout-schedule-v1')) localStorage.setItem('blackout-schedule-v1', JSON.stringify({ version: 1, best: 0, volume: 0, voices: false, reducedEffects: true, textSpeed: 22 }));
  });
});

async function resetPiece(page: Page) {
  await page.evaluate(() => { window.__BLACKOUT__.engine.active = { type: 'T', rotation: 0, x: 3, y: 0 }; });
}
async function boardPoint(page: Page) {
  const rect = await page.locator('#board-canvas').boundingBox();
  if (!rect) throw new Error('Board is not visible');
  return { x: rect.x + rect.width * .45, y: rect.y + rect.height * .4, width: rect.width };
}
async function touch(client: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) {
  await client.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
}

test('gesture choice persists and real touch taps/drags control pieces while hard drop stays explicit', async ({ page }) => {
  await page.goto('/');
  await page.locator('#menu-settings').click();
  await page.locator('#control-mode').selectOption('gestures');
  await page.locator('#settings-close').click();
  await page.reload(); await page.locator('#play').click();
  await expect(page.locator('#board-canvas')).toHaveAttribute('data-control-mode', 'gestures');
  await expect(page.locator('#input-mode-label')).toContainText('ДОТИК');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('blackout-schedule-v1')!).controlMode)).toBe('gestures');
  await resetPiece(page);
  const point = await boardPoint(page);
  await page.touchscreen.tap(point.x, point.y);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.rotation)).toBe(1);
  const client = await page.context().newCDPSession(page);
  const x = await page.evaluate(() => window.__BLACKOUT__.engine.active!.x);
  await touch(client, 'touchStart', point.x, point.y);
  await touch(client, 'touchMove', point.x + point.width * .22, point.y);
  await touch(client, 'touchEnd');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.x)).toBeGreaterThan(x);
  const y = await page.evaluate(() => window.__BLACKOUT__.engine.active!.y);
  await touch(client, 'touchStart', point.x, point.y);
  await touch(client, 'touchMove', point.x, point.y + 80);
  await touch(client, 'touchEnd');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.y)).toBeGreaterThan(y);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(Boolean).length)).toBe(0);
  await page.locator('[data-action="hard"]').tap();
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(Boolean).length)).toBe(4);
  await client.detach();
});

test('buttons are the old-save default and a gesture held across pause cannot rotate on release', async ({ page }) => {
  await page.goto('/'); await page.locator('#play').click(); await resetPiece(page);
  const point = await boardPoint(page);
  await page.touchscreen.tap(point.x, point.y);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.rotation)).toBe(0);
  await page.keyboard.press('KeyP'); await page.locator('#pause-settings').click();
  await page.locator('#control-mode').selectOption('gestures');
  await page.locator('#settings-close').click(); await page.locator('#resume').click();
  const client = await page.context().newCDPSession(page);
  await touch(client, 'touchStart', point.x, point.y);
  await page.keyboard.press('KeyP');
  await touch(client, 'touchEnd');
  await expect(page.locator('#pause-modal')).toBeVisible();
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.rotation)).toBe(0);
  await page.locator('#resume').click();
  await page.touchscreen.tap(point.x, point.y);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.rotation)).toBe(1);
  await client.detach();
});
