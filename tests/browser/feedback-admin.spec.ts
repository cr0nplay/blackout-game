import { test, expect } from '@playwright/test';

const original = { id: 'b64afd4f-c037-4239-8ade-1252a3da9054', kind: 'idea', nickname: 'Гравець', message: 'Додайте нову подію для району.', createdAt: 1794206547000, status: 'new', reply: null, repliedAt: null };

test('admin requires authentication, saves replies, and forgets the token on logout and reload', async ({ page }) => {
  let stored = { ...original } as Record<string, unknown>;
  const saved: unknown[] = [];
  await page.route('**/api/feedback/admin', async route => {
    if (route.request().headers().authorization !== 'Bearer test-owner-key') {
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: { message: 'Ключ доступу не прийнято.' } }) }); return;
    }
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON(); saved.push(body); stored = { ...stored, ...body, repliedAt: 1794207547000 };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ item: stored }) }); return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [stored] }) });
  });
  await page.goto('/admin-feedback.html');
  await expect(page.locator('#admin-workspace')).toBeHidden();
  await page.locator('#admin-token').fill('wrong-key'); await page.locator('#admin-login button').click();
  await expect(page.locator('#admin-status')).toContainText('не прийнято');
  await expect(page.locator('#admin-workspace')).toBeHidden();
  await page.locator('#admin-token').fill('test-owner-key'); await page.locator('#admin-login button').click();
  await expect(page.locator('#admin-workspace')).toBeVisible();
  await expect(page.locator('#admin-token')).toHaveValue('');
  await page.locator('.reply-form textarea').fill('Дякуємо! Розглянемо цю подію для наступного оновлення.');
  await page.locator('.reply-form select').selectOption('reviewed');
  await page.locator('.reply-form button').click();
  await expect(page.locator('#admin-status')).toContainText('збережено');
  expect(saved).toEqual([{ id: original.id, status: 'reviewed', reply: 'Дякуємо! Розглянемо цю подію для наступного оновлення.' }]);
  await expect(page.locator('.status-badge')).toHaveText('На розгляді');
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toContain('test-owner-key');
  await page.locator('#admin-logout').click();
  await expect(page.locator('#admin-workspace')).toBeHidden(); await expect(page.locator('#admin-list')).toBeEmpty();
  await page.reload(); await expect(page.locator('#admin-login-panel')).toBeVisible(); await expect(page.locator('#admin-token')).toHaveValue('');
});

test('admin preserves draft on save error and refresh, and treats report text as plain text', async ({ page }) => {
  const malicious = '<img src=x onerror="window.feedbackInjected=true">';
  await page.route('**/api/feedback/admin', async route => {
    if (route.request().method() === 'POST') { await route.abort('internetdisconnected'); return; }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [{ ...original, nickname: malicious, message: malicious, reply: malicious, canReadReply: false }] }) });
  });
  await page.goto('/admin-feedback.html'); await page.locator('#admin-token').fill('test-owner-key'); await page.locator('#admin-login button').click();
  await expect(page.locator('.feedback-message')).toHaveText(malicious);
  await expect(page.locator('.feedback-delivery-note')).toContainText('автор не зможе прочитати відповідь');
  await expect(page.locator('#admin-list img')).toHaveCount(0);
  await page.locator('.reply-form textarea').fill('Узяли в роботу, перевіряємо деталі.');
  await page.locator('.reply-form select').selectOption('reviewed');
  await page.locator('.reply-form button').click();
  await expect(page.locator('.save-status')).toContainText('Чернетка залишається');
  await page.locator('#admin-refresh').click(); await expect(page.locator('#admin-status')).toContainText('оновлено');
  await expect(page.locator('.reply-form textarea')).toHaveValue('Узяли в роботу, перевіряємо деталі.');
  await expect(page.locator('.reply-form select')).toHaveValue('reviewed');
});

test('admin filters reports and fits a phone viewport', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await page.route('**/api/feedback/admin', route => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items: [original, { ...original, id: 'other', status: 'resolved', nickname: 'ДужеДовгийНікБезПробілів', message: 'ДовгийТекст'.repeat(150) }] }) }));
  await page.goto('/admin-feedback.html'); await page.locator('#admin-token').fill('test-owner-key'); await page.locator('#admin-login button').click();
  await expect(page.locator('.feedback-card')).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.locator('#admin-filter').selectOption('resolved');
  await expect(page.locator('.feedback-card')).toHaveCount(1); await expect(page.locator('.status-badge')).toHaveText('Вирішено');
  await page.locator('.reply-form button').scrollIntoViewIfNeeded();
  const button = await page.locator('.reply-form button').boundingBox(); expect(button!.x + button!.width).toBeLessThanOrEqual(360);
});
