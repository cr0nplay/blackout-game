import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('blackout-online-prompt-v1', 'seen');
    localStorage.setItem('blackout-schedule-v1', JSON.stringify({ version: 1, best: 0, volume: 0, voices: false, reducedEffects: true, textSpeed: 22 }));
  });
});

test('a guest can send a bug report, with local validation and explicit server confirmation', async ({ page }) => {
  const bodies: Record<string, unknown>[] = [];
  await page.route('**/api/feedback', async route => {
    const body = route.request().postDataJSON(); bodies.push(body);
    await route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify({ accepted: true, id: body.requestId }) });
  });
  await page.goto('/'); await page.locator('#menu-feedback').click();
  await expect(page.locator('#feedback-modal')).toBeVisible();
  await page.locator('#feedback-message').fill('Мало');
  await page.locator('#feedback-submit').click();
  await expect(page.locator('#feedback-status')).toContainText('від 10 до 2000');
  expect(bodies).toHaveLength(0);
  await page.locator('.feedback-kind label').filter({ hasText: 'Помилку' }).click();
  await expect(page.locator('#feedback-message')).toHaveAttribute('placeholder', /Як це повторити/);
  await page.locator('#feedback-message').fill('Після повернення до гри фігура не рухається.');
  await page.locator('#feedback-submit').click();
  await expect(page.locator('#feedback-status')).toContainText('Повідомлення отримано');
  expect(bodies).toHaveLength(1);
  expect(bodies[0]).toMatchObject({ type: 'bug', nickname: '', message: 'Після повернення до гри фігура не рухається.', website: '' });
  expect(bodies[0].requestId).toMatch(/^[0-9a-f-]{36}$/i);
  await expect(page.locator('#feedback-message')).toHaveValue('');
});

test('failed delivery preserves the draft and a retry reuses its request identifier', async ({ page }) => {
  const bodies: Record<string, unknown>[] = [];
  await page.route('**/api/feedback', async route => {
    const body = route.request().postDataJSON(); bodies.push(body);
    if (bodies.length === 1) { await route.abort('internetdisconnected'); return; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ accepted: true, id: body.requestId }) });
  });
  await page.goto('/'); await page.locator('#menu-feedback').click();
  const message = 'Додайте режим щоденного графіка для всіх гравців.';
  await page.locator('#feedback-message').fill(message);
  await page.locator('#feedback-nickname').fill('ЄСвітло');
  await page.locator('#feedback-submit').click();
  await expect(page.locator('#feedback-status')).toContainText('Текст збережений у формі');
  await expect(page.locator('#feedback-message')).toHaveValue(message);
  await page.locator('#feedback-close').click();
  await page.locator('#menu-feedback').click();
  await expect(page.locator('#feedback-message')).toHaveValue(message);
  await page.locator('#feedback-submit').click();
  await expect(page.locator('#feedback-status')).toContainText('Повідомлення отримано');
  expect(bodies).toHaveLength(2);
  expect(bodies[1].requestId).toBe(bodies[0].requestId);
});

test('opening feedback pauses gameplay, and closing it returns to the pause screen', async ({ page }) => {
  await page.goto('/'); await page.locator('#play').click();
  await page.locator('#header-feedback').click();
  await expect(page.locator('#feedback-modal')).toBeVisible();
  const before = await page.evaluate(() => ({ state: window.__BLACKOUT__.state, y: window.__BLACKOUT__.engine.active!.y, time: window.__BLACKOUT__.director.gameTimeMs }));
  await page.waitForTimeout(350);
  expect(await page.evaluate(() => ({ state: window.__BLACKOUT__.state, y: window.__BLACKOUT__.engine.active!.y, time: window.__BLACKOUT__.director.gameTimeMs }))).toEqual(before);
  expect(before.state).toBe('paused');
  await page.keyboard.press('Escape');
  await expect(page.locator('#feedback-modal')).toBeHidden();
  await expect(page.locator('#pause-modal')).toBeVisible();
  await page.locator('#resume').click();
  await expect(page.locator('#modal-layer')).toBeHidden();
});

test('the feedback form fits a phone and the submit button remains reachable in a short viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.goto('/'); await page.locator('#menu-feedback').click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(await page.locator('#feedback-modal').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await page.locator('#feedback-submit').scrollIntoViewIfNeeded();
  await page.screenshot({ path: 'artifacts/screenshots/feedback-mobile.png' });
  await page.setViewportSize({ width: 360, height: 360 });
  await page.locator('#feedback-submit').scrollIntoViewIfNeeded();
  const submit = await page.locator('#feedback-submit').boundingBox();
  expect(submit).not.toBeNull();
  expect(submit!.y).toBeGreaterThanOrEqual(0); expect(submit!.y + submit!.height).toBeLessThanOrEqual(360);
});
