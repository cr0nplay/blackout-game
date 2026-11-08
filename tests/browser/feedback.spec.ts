import { test, expect, type Page } from '@playwright/test';
import type { GameEngine } from '../../src/game/engine';
import type { EventDirector } from '../../src/systems/events';

interface FeedbackApi {
  engine: GameEngine;
  director: EventDirector;
  state: string;
  start(mode?: 'play' | 'demo'): void;
  debug(command: string): void;
  tick(ms: number): void;
}
type FeedbackWindow = Window & { __BLACKOUT__: FeedbackApi };

async function ready(page: Page) {
  await page.goto('/');
  await expect(page.locator('#board-canvas canvas')).toBeVisible();
  await page.locator('#play').click();
}
async function advance(page: Page, milliseconds: number) {
  await page.evaluate(ms => {
    const api = (window as unknown as FeedbackWindow).__BLACKOUT__;
    for (let used = 0; used < ms; used += 50) api.tick(Math.min(50, ms - used));
  }, milliseconds);
}
async function occupied(page: Page) {
  return page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.engine.board.flat().filter(Boolean).length);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('blackout-online-prompt-v1', 'seen');
    localStorage.setItem('blackout-schedule-v1', JSON.stringify({ version: 1, best: 0, volume: 0, voices: false, reducedEffects: true, textSpeed: 10 }));
  });
});

test('typing and completed dialogue never take Space away from piece placement', async ({ page }) => {
  await ready(page);
  for (const kind of ['dispatcher', 'resident', 'crew']) {
    await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.start('play'));
    let selector = '#dispatcher-line';
    if (kind === 'resident') {
      await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.debug('scheduled'));
      await advance(page, 5050);
      selector = '#resident-bubble';
    } else if (kind === 'crew') {
      await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.debug('crew'));
      await advance(page, 2250);
      await page.locator('#crew-interact').click();
      selector = '#crew-reply';
    }
    const line = page.locator(selector);
    await expect(line).toBeVisible();
    await expect(line).toHaveAttribute('data-typing', 'true');
    await line.focus();
    const before = await occupied(page);
    await page.keyboard.press('Space');
    expect(await occupied(page), `${kind}: Space while typing`).toBe(before + 4);
    await expect(line).toHaveAttribute('data-typing', 'true');
    await line.focus();
    await page.keyboard.press('Enter');
    await expect(line).toHaveAttribute('data-typing', 'false');
    await page.keyboard.press('Space');
    expect(await occupied(page), `${kind}: Space after revealing`).toBe(before + 8);
  }
});

test('the latest held arrow wins and releasing it resumes the previous direction', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    const engine = (window as unknown as FeedbackWindow).__BLACKOUT__.engine;
    engine.active = { type: 'O', rotation: 0, x: 4, y: 0 };
  });
  await page.locator('#board-canvas').focus();
  await page.keyboard.down('ArrowLeft');
  await page.keyboard.down('ArrowRight');
  await advance(page, 350);
  const rightX = await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.engine.active!.x);
  expect(rightX).toBeGreaterThan(4);
  await page.keyboard.up('ArrowRight');
  await advance(page, 350);
  const leftX = await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.engine.active!.x);
  expect(leftX).toBeLessThan(rightX);
  await page.keyboard.up('ArrowLeft');
});

test('Space drops the piece after using the on-screen rotation button', async ({ page }) => {
  await ready(page);
  const rotate = page.locator('[data-action="rotate"]');
  await rotate.click();
  await rotate.focus();
  await expect(rotate).toBeFocused();
  await page.keyboard.press('Space');
  expect(await occupied(page)).toBe(4);
  await page.evaluate(() => {
    (window as unknown as FeedbackWindow).__BLACKOUT__.engine.active = { type: 'T', rotation: 0, x: 3, y: 0 };
  });
  await rotate.focus();
  const before = await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.engine.active!.rotation);
  await page.keyboard.press('Enter');
  const after = await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.engine.active!.rotation);
  expect(after).toBe((before + 1) % 4);
});

test('Down fixes a supported piece and later arrows cannot move its cells', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    const engine = (window as unknown as FeedbackWindow).__BLACKOUT__.engine;
    engine.active = { type: 'T', rotation: 0, x: 3, y: 22 };
  });
  await page.locator('#board-canvas').focus();
  await page.keyboard.press('ArrowDown');
  expect(await occupied(page)).toBe(4);
  const placed = await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.engine.board.map(row => [...row]));
  for (let repeat = 0; repeat < 5; repeat++) {
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('ArrowLeft');
  }
  expect(await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.engine.board)).toEqual(placed);
  expect(await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.state)).toBe('playing');
});

test('controls still respond beyond 5000 points and three minutes of event time', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  const result = await page.evaluate(() => {
    const api = (window as unknown as FeedbackWindow).__BLACKOUT__;
    for (let cycle = 0; cycle < 100; cycle++) {
      // Keep a safe, deterministic stack while the actual game clock and event
      // handlers advance. Score, lines, dialogue and director state accumulate.
      for (let step = 0; step < 20; step++) {
        api.engine.prepareClear(1);
        api.tick(100);
      }
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space', key: ' ', bubbles: true, cancelable: true }));
      window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space', key: ' ', bubbles: true, cancelable: true }));
    }
    return { score: api.engine.score, time: api.director.gameTimeMs, state: api.state };
  });
  expect(result.score).toBeGreaterThan(5000);
  expect(result.time).toBeGreaterThanOrEqual(180000);
  expect(result.state).toBe('playing');
  await page.evaluate(() => {
    const engine = (window as unknown as FeedbackWindow).__BLACKOUT__.engine;
    engine.prepareClear(1);
    engine.active = { type: 'T', rotation: 0, x: 3, y: 0 };
  });
  await page.locator('#board-canvas').focus();
  const x = await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.engine.active!.x);
  await page.keyboard.press('ArrowLeft');
  expect(await page.evaluate(() => (window as unknown as FeedbackWindow).__BLACKOUT__.engine.active!.x)).toBe(x - 1);
  await page.keyboard.press('Space');
  expect(await occupied(page)).toBeGreaterThan(9);
  expect(errors).toEqual([]);
});
