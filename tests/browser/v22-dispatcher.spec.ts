import { test, expect } from '@playwright/test';

test('a repeated clear preserves the dispatcher gesture, then returns to idle and recovers after reduced effects', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('blackout-online-prompt-v1', 'seen');
    localStorage.setItem('blackout-schedule-v1', JSON.stringify({ version: 1, best: 0, volume: 0, voices: false, reducedEffects: false, textSpeed: 22 }));
  });
  const errors: string[] = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto('/'); await page.locator('#play').click();
  await expect(page.locator('#dispatcher-media')).toHaveAttribute('data-media-ready', 'true');
  await expect(page.locator('.dispatcher-portrait > .dispatcher-head')).toHaveCSS('visibility', 'hidden');
  await page.evaluate(() => window.__BLACKOUT__.debug('clear1')); await page.keyboard.press('Space');
  await expect(page.locator('#dispatcher-media')).toHaveAttribute('data-media-id', 'dispatcher_button');
  await expect(page.locator('#dispatcher-media')).toHaveAttribute('data-media-ready', 'true');
  const image = await page.locator('#dispatcher-media img').elementHandle();
  await page.evaluate(() => window.__BLACKOUT__.debug('clear1')); await page.keyboard.press('Space');
  expect(await image!.evaluate(node => node === document.querySelector('#dispatcher-media img'))).toBe(true);
  await expect(page.locator('#dispatcher-media')).toHaveAttribute('data-media-id', 'dispatcher_coffee', { timeout: 6000 });
  await expect(page.locator('#dispatcher-media')).toHaveAttribute('data-media-ready', 'true');
  await page.keyboard.press('KeyP'); await page.locator('#pause-settings').click();
  await page.locator('#reduced').check(); await page.locator('#reduced').uncheck();
  await page.locator('#settings-close').click(); await page.locator('#resume').click();
  await expect(page.locator('#dispatcher-media')).toHaveAttribute('data-media-id', 'dispatcher_coffee');
  await expect(page.locator('#dispatcher-media')).toHaveAttribute('data-media-ready', 'true');
  expect(errors).toEqual([]);
});
