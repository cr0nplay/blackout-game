import { test, expect, type Page } from '@playwright/test';

const receipt = { id: '4fe40e77-468c-42c8-948b-817c40d586c5', token: 'b'.repeat(64), kind: 'idea', nickname: '', message: 'Додайте нову подію в наступному оновленні.', createdAt: 1794225600000, accepted: true };
const item = (reply = 'Додамо цю подію в оновленні.', repliedAt = 1794225601000) => ({ ...receipt, status: 'reviewed', reply, repliedAt });

async function seed(page: Page, withReceipt = true): Promise<void> {
  await page.addInitScript(({ saved, withReceipt }) => {
    localStorage.setItem('blackout-online-prompt-v1', 'seen');
    if (withReceipt && !localStorage.getItem('blackout-feedback-receipts-v1')) localStorage.setItem('blackout-feedback-receipts-v1', JSON.stringify([saved]));
    localStorage.setItem('blackout-schedule-v1', JSON.stringify({ version: 1, best: 0, volume: 0, voices: false, reducedEffects: true, textSpeed: 22 }));
  }, { saved: receipt, withReceipt });
}

test('a background reply shows an unread badge, opens history, stays read after reload and notifies for an edited reply', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page);
  let current: ReturnType<typeof item> | null = null;
  let calls = 0;
  await page.route('**/api/feedback/status', async route => {
    calls++;
    expect(route.request().postDataJSON()).toEqual({ receipts: [{ id: receipt.id, token: receipt.token }] });
    await route.fulfill({ json: { items: current ? [current] : [] } });
  });
  await page.goto('/');
  await expect.poll(() => calls).toBe(1);
  await page.locator('#play').click();
  current = item();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#feedback-notification')).toBeVisible();
  for (const id of ['menu-feedback', 'header-feedback', 'pause-feedback', 'over-feedback']) await expect(page.locator(`#${id}`)).toHaveAttribute('data-feedback-unread', '1');
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('playing');
  await expect(page.locator('#feedback-modal')).toBeHidden();
  await page.screenshot({ path: 'artifacts/screenshots/feedback-notification-playing-mobile.png' });
  await page.locator('#feedback-notification').click();
  await expect(page.locator('#feedback-history')).toBeVisible();
  await expect(page.locator('.feedback-developer-reply p')).toHaveText(current.reply);
  await expect(page.locator('#feedback-notification')).toBeHidden();
  await expect(page.locator('#menu-feedback')).not.toHaveAttribute('data-feedback-unread', /./);
  await page.reload();
  await expect(page.locator('#menu')).toBeVisible();
  await page.waitForTimeout(250);
  await expect(page.locator('#feedback-notification')).toBeHidden();
  current = item('Оновлення вже готове, дякуємо за ідею.', 1794225602000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#feedback-notification')).toBeVisible();
  // The badge on an existing feedback button also opens the replies tab directly.
  await page.locator('#menu-feedback').click();
  await expect(page.locator('.feedback-developer-reply p')).toHaveText(current.reply);
  await expect(page.locator('#feedback-notification')).toBeHidden();
});

test('checking replies does not fetch without receipts, and skips hidden or already running checks', async ({ page }) => {
  await seed(page, false);
  let calls = 0;
  let release: (() => void) | undefined;
  await page.route('**/api/feedback/status', async route => {
    calls++;
    await new Promise<void>(resolve => { release = resolve; });
    await route.fulfill({ json: { items: [item()] } });
  });
  await page.goto('/');
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(200);
  expect(calls).toBe(0);
  await page.evaluate(saved => {
    localStorage.setItem('blackout-feedback-receipts-v1', JSON.stringify([saved]));
    window.dispatchEvent(new Event('focus'));
  }, receipt);
  await expect.poll(() => calls).toBe(1);
  await page.evaluate(() => { window.dispatchEvent(new Event('focus')); window.dispatchEvent(new Event('focus')); });
  await page.waitForTimeout(100); expect(calls).toBe(1);
  release!();
  await expect(page.locator('#feedback-notification')).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus'));
  });
  await page.waitForTimeout(100); expect(calls).toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(() => calls).toBe(2); release!();
});

test('a failed history refresh preserves unread state until a confirmed view succeeds', async ({ page }) => {
  await seed(page);
  let failure = false;
  await page.route('**/api/feedback/status', async route => {
    if (failure) await route.abort('internetdisconnected');
    else await route.fulfill({ json: { items: [item()] } });
  });
  await page.goto('/');
  await expect(page.locator('#feedback-notification')).toBeVisible();
  failure = true;
  await page.locator('#feedback-notification').click();
  await expect(page.locator('#feedback-history-status')).toContainText('Попередні відповіді залишилися');
  await expect(page.locator('#menu-feedback')).toHaveAttribute('data-feedback-unread', '1');
  await expect(page.locator('.feedback-developer-reply p')).toHaveText(item().reply);
  failure = false; await page.locator('#feedback-refresh').click();
  await expect(page.locator('#feedback-notification')).toBeHidden();
  await expect(page.locator('#menu-feedback')).not.toHaveAttribute('data-feedback-unread', /./);
});

test('reading a reply in another tab clears its badge here and a push deep link opens history without onboarding', async ({ page, context }) => {
  await seed(page);
  let current = item();
  await context.route('**/api/feedback/status', route => route.fulfill({ json: { items: [current] } }));
  await page.goto('/'); await expect(page.locator('#feedback-notification')).toBeVisible();
  current = item('Додано оновлену відповідь для автора.', 1794225602000);
  const another = await context.newPage();
  await another.goto('/?feedback=replies');
  await expect(another.locator('#feedback-history')).toBeVisible();
  await expect(another.locator('.feedback-developer-reply p')).toHaveText(current.reply);
  await expect(another.locator('#ranking-modal')).toBeHidden();
  await expect(page.locator('#feedback-notification')).toBeHidden();
  await expect(page.locator('#menu-feedback')).not.toHaveAttribute('data-feedback-unread', /./);
  await another.close();
});
