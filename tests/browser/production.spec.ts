import { test, expect } from '@playwright/test';

test('production build starts a playable game and excludes development tools', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  await page.addInitScript(() => localStorage.setItem('blackout-online-prompt-v1','seen'));
  await page.goto('/');
  await expect(page.locator('#menu')).toBeVisible();
  await expect(page.locator('#board-canvas canvas')).toBeVisible();
  await expect(page.locator('#debug')).toHaveCount(0);
  expect(await page.evaluate(() => '__BLACKOUT__' in window)).toBe(false);
  await page.locator('#play').click();
  await expect(page.locator('#modal-layer')).toBeHidden();
  await page.locator('[data-action="hard"]').click();
  await expect(page.locator('#score')).not.toHaveText('0');
  await page.locator('[data-action="pause"]').click();
  await expect(page.locator('#pause-modal')).toBeVisible();
  await page.locator('#resume').click();
  await expect(page.locator('#pause-modal')).toBeHidden();
  await page.locator('[data-action="restart"]').click();
  await expect(page.locator('#score')).toHaveText('0');
  await page.screenshot({ path: 'artifacts/screenshots/production-desktop.png' });
  expect(errors).toEqual([]);
});
