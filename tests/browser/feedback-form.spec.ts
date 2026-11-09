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
  expect(bodies[0].receiptToken).toMatch(/^[0-9a-f]{64}$/);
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
  expect(bodies[1].receiptToken).toBe(bodies[0].receiptToken);
});

test('private developer replies survive reload, use receipt authentication, and display user text safely', async ({ page }) => {
  let submitted: Record<string, string> = {};
  let refreshFails = false;
  const reply = '<img src=x onerror="window.replyExecuted=true"> Додамо у наступному оновленні.';
  await page.route('**/api/feedback', async route => {
    submitted = route.request().postDataJSON();
    const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('blackout-feedback-receipts-v1') ?? '[]'));
    expect(saved).toEqual([expect.objectContaining({ id: submitted.requestId, token: submitted.receiptToken, accepted: false })]);
    await route.fulfill({ status: 201, json: { accepted: true, id: submitted.requestId } });
  });
  await page.route('**/api/feedback/status', async route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().url()).not.toContain(submitted.receiptToken);
    expect(route.request().postDataJSON()).toEqual({ receipts: [{ id: submitted.requestId, token: submitted.receiptToken }] });
    if (refreshFails) { await route.abort('internetdisconnected'); return; }
    await route.fulfill({ status: 200, json: { items: [{ id: submitted.requestId, kind: 'idea', nickname: '', message: submitted.message, createdAt: Date.now(), status: 'reviewed', reply, repliedAt: Date.now() }] } });
  });
  await page.goto('/'); await page.locator('#menu-feedback').click();
  await page.locator('#feedback-message').fill('<script>window.messageExecuted=true</script> Додайте ще подій.');
  await page.locator('#feedback-submit').click();
  await expect(page.locator('#feedback-status')).toContainText('Повідомлення отримано');
  await page.reload(); await page.locator('#menu-feedback').click(); await page.locator('#feedback-tab-history').click();
  await expect(page.locator('.feedback-developer-reply p')).toHaveText(reply);
  await expect(page.locator('.feedback-history-state')).toHaveText('На розгляді');
  await expect(page.locator('.feedback-history-message')).toHaveText(submitted.message);
  expect(await page.locator('#feedback-history img, #feedback-history script').count()).toBe(0);
  refreshFails = true; await page.locator('#feedback-refresh').click();
  await expect(page.locator('#feedback-history-status')).toContainText('Попередні відповіді залишилися');
  await expect(page.locator('.feedback-developer-reply p')).toHaveText(reply);
});

test('an unconfirmed submission can be recovered after reload without changing its receipt', async ({ page }) => {
  const bodies: Record<string, string>[] = [];
  await page.route('**/api/feedback', async route => {
    const body = route.request().postDataJSON(); bodies.push(body);
    if (bodies.length === 1) { await route.abort('internetdisconnected'); return; }
    await route.fulfill({ status: 200, json: { accepted: true, id: body.requestId } });
  });
  await page.route('**/api/feedback/status', route => route.fulfill({ status: 200, json: { items: [] } }));
  await page.goto('/'); await page.locator('#menu-feedback').click();
  await page.locator('#feedback-message').fill('Помилка повторюється після закриття діалогу.');
  await page.locator('#feedback-submit').click();
  await expect(page.locator('#feedback-status')).toContainText('Текст збережений у формі');
  await page.reload(); await page.locator('#menu-feedback').click(); await page.locator('#feedback-tab-history').click();
  await expect(page.locator('#feedback-history-status')).toHaveText('Відповіді оновлено.');
  await expect(page.locator('.feedback-history-state')).toHaveText('Доставку не підтверджено');
  await page.locator('.feedback-history-retry').click();
  await expect(page.locator('#feedback-message')).toHaveValue(bodies[0].message);
  await page.locator('#feedback-submit').click();
  await expect(page.locator('#feedback-status')).toContainText('Повідомлення отримано');
  expect(bodies[1]).toEqual(bodies[0]);
});

test('blocked browser storage keeps receipts for this session and warns honestly', async ({ page }) => {
  await page.addInitScript(() => {
    const original = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key === 'blackout-feedback-receipts-v1') throw new DOMException('Blocked', 'QuotaExceededError'); original.call(this, key, value); };
  });
  let submitted: Record<string, string> = {};
  await page.route('**/api/feedback', async route => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { accepted: true, id: submitted.requestId } });
  });
  await page.route('**/api/feedback/status', route => route.fulfill({ status: 200, json: { items: [{ id: submitted.requestId, kind: 'idea', nickname: '', message: submitted.message, createdAt: Date.now(), status: 'new', reply: 'Дякуємо за ідею!', repliedAt: Date.now() }] } }));
  await page.goto('/'); await page.locator('#menu-feedback').click();
  await page.locator('#feedback-message').fill('Додайте режим щоденного графіка для гравців.');
  await page.locator('#feedback-submit').click();
  await expect(page.locator('#feedback-status')).toContainText('Повідомлення отримано');
  await expect(page.locator('#feedback-storage-warning')).toContainText('лише до закриття');
  await page.locator('#feedback-tab-history').click();
  await expect(page.locator('.feedback-developer-reply p')).toHaveText('Дякуємо за ідею!');
});

test('saving a report preserves receipts added by another open tab', async ({ page, context }) => {
  await page.goto('/'); await page.locator('#menu-feedback').click();
  const another = await context.newPage(); await another.goto('/');
  const prior = { id: '6a81277b-ce85-4432-96f1-167245949b91', token: 'a'.repeat(64), kind: 'idea', nickname: '', message: 'Ідея з іншої відкритої вкладки.', createdAt: Date.now() - 1000, accepted: true };
  await another.evaluate(receipt => localStorage.setItem('blackout-feedback-receipts-v1', JSON.stringify([receipt])), prior);
  let submittedId = '';
  await page.route('**/api/feedback', async route => {
    const body = route.request().postDataJSON(); submittedId = body.requestId;
    await route.fulfill({ status: 201, json: { accepted: true, id: body.requestId } });
  });
  await page.locator('#feedback-message').fill('Ідея з першої відкритої вкладки.');
  await page.locator('#feedback-submit').click();
  await expect(page.locator('#feedback-status')).toContainText('Повідомлення отримано');
  const saved = await another.evaluate(() => JSON.parse(localStorage.getItem('blackout-feedback-receipts-v1') ?? '[]'));
  expect(saved).toEqual([prior, expect.objectContaining({ id: submittedId, accepted: true })]);
  await another.close();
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
