import { test, expect, type Page } from '@playwright/test';
import type { GameEngine } from '../../src/game/engine';
import type { EventDirector } from '../../src/systems/events';
import type { Settings } from '../../src/systems/storage';

interface DevApi {
  engine: GameEngine;
  director: EventDirector;
  start(mode?: 'play' | 'demo'): void;
  debug(command: string): void;
  tick(dt: number): void;
  pause(auto?: boolean): void;
  settings: Settings;
  state: string;
  sceneCount: number;
  mediaFailureReason:string|null;
  mediaAssetCount:number;
}
declare global { interface Window { __BLACKOUT__: DevApi } }
const errors = new WeakMap<Page, string[]>();

async function advance(page: Page, milliseconds: number) {
  await page.evaluate(ms => {
    for (let elapsed = 0; elapsed < ms; elapsed += 50) window.__BLACKOUT__.tick(Math.min(50, ms - elapsed));
  }, milliseconds);
}
async function ready(page: Page, mode: 'play' | 'demo' = 'play') {
  await page.goto('/');
  await expect(page.locator('#board-canvas canvas')).toBeVisible();
  await page.locator(mode === 'play' ? '#play' : '#demo').click();
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('blackout-online-prompt-v1','seen'));
  const caught: string[] = [];
  errors.set(page, caught);
  page.on('pageerror', error => caught.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') caught.push(msg.text()); });
});
test.afterEach(async ({ page }) => { expect(errors.get(page), 'browser errors').toEqual([]); });

test('menu, fresh game, keyboard movement, soft/hard drop and pause', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#menu-title')).toContainText('Графік');
  const menuX = await page.evaluate(() => window.__BLACKOUT__.engine.active!.x);
  await page.keyboard.press('ArrowLeft');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.x)).toBe(menuX);
  await page.locator('#play').click();
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(Boolean).length)).toBe(0);
  const x = await page.evaluate(() => window.__BLACKOUT__.engine.active!.x);
  await page.keyboard.press('ArrowLeft');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.x)).toBe(x - 1);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowUp');
  const y = await page.evaluate(() => window.__BLACKOUT__.engine.active!.y);
  await page.keyboard.press('ArrowDown');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.y)).toBe(y + 1);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.score)).toBe(1);
  await page.keyboard.press('Space');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(Boolean).length)).toBe(4);
  await page.keyboard.press('KeyP');
  await expect(page.locator('#pause-modal')).toBeVisible();
  const before = await page.evaluate(() => ({ y: window.__BLACKOUT__.engine.active!.y, time: window.__BLACKOUT__.director.gameTimeMs }));
  await advance(page, 10_000);
  expect(await page.evaluate(() => ({ y: window.__BLACKOUT__.engine.active!.y, time: window.__BLACKOUT__.director.gameTimeMs }))).toEqual(before);
  await page.locator('#resume').click();
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('playing');
  await page.keyboard.press('Space');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(Boolean).length)).toBe(8);
});

test('Tab and Shift+Tab keep focus inside the active menu, settings and pause dialog', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('#menu')).toBeVisible();
  await page.locator('#play').focus();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]')?.id)).toBe('menu');
  }
  await page.locator('#play').focus();
  await page.keyboard.press('Shift+Tab');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('menu-settings');
  await page.locator('#menu-settings').click();
  await expect(page.locator('#settings-modal')).toBeVisible();
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]')?.id)).toBe('settings-modal');
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('#menu')).toBeVisible();
  await page.locator('#play').click();
  await page.keyboard.press('KeyP');
  await expect(page.locator('#pause-modal')).toBeVisible();
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.closest('[role="dialog"]')?.id)).toBe('pause-modal');
  }
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('playing');
});

test('scheduled warning, visible dimming, countdown pause, restoration and restart during effect', async ({ page }) => {
  await ready(page, 'demo');
  await page.evaluate(() => window.__BLACKOUT__.debug('scheduled'));
  await advance(page, 100);
  await expect(page.locator('#event-title')).toContainText('через');
  expect(await page.evaluate(() => window.__BLACKOUT__.director.current!.columns.length)).toBe(2);
  await advance(page, 5000);
  await expect(page.locator('body')).toHaveClass(/outage/);
  expect(await page.evaluate(() => window.__BLACKOUT__.director.current!.phase)).toBe('active');
  await page.keyboard.press('KeyP');
  const remaining = await page.evaluate(() => window.__BLACKOUT__.director.current!.remainingMs);
  await advance(page, 20_000);
  expect(await page.evaluate(() => window.__BLACKOUT__.director.current!.remainingMs)).toBe(remaining);
  await page.locator('#resume').click();
  await advance(page, 8100);
  expect(await page.evaluate(() => window.__BLACKOUT__.director.current)).toBeNull();
  await expect(page.locator('body')).not.toHaveClass(/outage/);
  await page.evaluate(() => window.__BLACKOUT__.debug('scheduled'));
  await advance(page, 5100);
  await page.locator('[data-action="restart"]').click();
  expect(await page.evaluate(() => ({ state: window.__BLACKOUT__.state, current: window.__BLACKOUT__.director.current, lines: window.__BLACKOUT__.engine.lines }))).toEqual({ state: 'playing', current: null, lines: 0 });
});

test('emergency cancels schedule styling, increases fall speed and restores it exactly', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.__BLACKOUT__.debug('emergency'));
  await advance(page, 2100);
  await expect(page.locator('body')).toHaveClass(/emergency/);
  await expect(page.locator('.board-topline')).toHaveClass(/crossed/);
  expect(await page.evaluate(() => window.__BLACKOUT__.director.speedMultiplier)).toBe(2);
  await page.evaluate(() => window.__BLACKOUT__.debug('scheduled'));
  expect(await page.evaluate(() => window.__BLACKOUT__.director.current!.kind)).toBe('emergency');
  await advance(page, 6100);
  expect(await page.evaluate(() => window.__BLACKOUT__.director.speedMultiplier)).toBe(1);
  await expect(page.locator('body')).not.toHaveClass(/emergency/);
  await expect(page.locator('.board-topline')).not.toHaveClass(/crossed/);
});

test('repair crew queues exactly one row at a piece boundary', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.__BLACKOUT__.debug('crew'));
  await advance(page, 100);
  await expect(page.locator('#crew-scene')).toBeVisible();
  await advance(page, 7300);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(Boolean).length)).toBe(0);
  await page.locator('[data-action="hard"]').click();
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.at(-1)!.filter(Boolean).length)).toBe(9);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(v => v === 8).length)).toBe(9);
  await page.locator('[data-action="hard"]').click();
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(v => v === 8).length)).toBe(9);
  await advance(page, 800);await expect(page.locator('#crew-scene')).toBeHidden();
});

test('four-line reward counts once, freezes event clock, skips once and resumes the same game', async ({ page }) => {
  await ready(page);
  const prior = await page.evaluate(() => window.__BLACKOUT__.sceneCount);
  await page.evaluate(() => window.__BLACKOUT__.debug('tetris'));
  await page.locator('[data-action="hard"]').click();
  await expect(page.locator('#cutscene')).toBeVisible();
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.lines)).toBe(4);
  const earnedScore = await page.evaluate(() => window.__BLACKOUT__.engine.score);
  expect(earnedScore).toBeGreaterThanOrEqual(1000);expect(earnedScore).toBeLessThanOrEqual(1040);
  expect(await page.evaluate(() => window.__BLACKOUT__.sceneCount)).toBe(prior + 1);
  const before = await page.evaluate(() => ({ time: window.__BLACKOUT__.director.gameTimeMs, active: { ...window.__BLACKOUT__.engine.active } }));
  await advance(page, 1050);
  expect(await page.evaluate(() => ({ time: window.__BLACKOUT__.director.gameTimeMs, active: { ...window.__BLACKOUT__.engine.active } }))).toEqual(before);
  await expect(page.locator('#skip')).toBeVisible();
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('skip');
  await page.keyboard.press('Enter');
  await expect(page.locator('#cutscene')).toBeHidden();
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('playing');
  await advance(page, 1100);
  expect(await page.evaluate(() => window.__BLACKOUT__.sceneCount)).toBe(prior + 1);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.y)).toBeGreaterThan(before.active.y!);
});

test('delivered blackout video finishes naturally and returns to the same party', async ({ page }) => {
  const clip=await page.request.get('/media/blackout_city.webm');expect(clip.ok()).toBe(true);
  // A mobile-sized loading delay must not replace a usable clip with fallback.
  await page.route('**/media/blackout_city.webm',async route=>{
    await new Promise(resolve=>setTimeout(resolve,1800));await route.fulfill({response:clip});
  });
  await ready(page);
  await page.evaluate(()=>{
    const container=document.querySelector('#cutscene-media')!;
    const observer=new MutationObserver(()=>{
      const video=container.querySelector('video');
      if(video&&video.readyState>=2&&video.videoWidth===960){document.body.dataset.qaVideo='ready';observer.disconnect();}
    });
    observer.observe(container,{childList:true});
  });
  await page.evaluate(() => window.__BLACKOUT__.debug('tetris'));
  await page.locator('[data-action="hard"]').click();
  const earnedScore=await page.evaluate(()=>window.__BLACKOUT__.engine.score);
  await expect.poll(()=>page.evaluate(()=>({ready:document.body.dataset.qaVideo==='ready',assets:window.__BLACKOUT__.mediaAssetCount,error:window.__BLACKOUT__.mediaFailureReason})),{timeout:20000}).toMatchObject({ready:true,assets:15});
  await page.screenshot({ path: 'artifacts/screenshots/blackout-scene.png' });
  await expect(page.locator('#cutscene')).toBeHidden({ timeout: 30000 });
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('playing');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.score)).toBe(earnedScore);
  expect(await page.evaluate(() => window.__BLACKOUT__.sceneCount)).toBe(1);
  await page.keyboard.press('Space');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(Boolean).length)).toBe(4);
});

test('natural blackout completion, reduced effects and tab deactivation pause', async ({ page }) => {
  await ready(page);
  await page.locator('#settings-open').click();
  await page.locator('#reduced').check();
  await page.locator('#settings-close').click();
  await page.locator('#resume').click();
  await page.evaluate(() => window.__BLACKOUT__.debug('blackout'));
  await advance(page, 1050);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('paused');
  const sceneCount = await page.evaluate(() => window.__BLACKOUT__.sceneCount);
  await advance(page, 6000);
  await expect(page.locator('#pause-modal')).toBeVisible();
  await page.locator('#resume').click();
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('cutscene');
  await advance(page, 9000);
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('playing');
  expect(await page.evaluate(() => window.__BLACKOUT__.sceneCount)).toBe(sceneCount);
});

test('visibilitychange freezes game time and returning requires an explicit resume', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('paused');
  const before = await page.evaluate(() => ({ time: window.__BLACKOUT__.director.gameTimeMs, active: { ...window.__BLACKOUT__.engine.active } }));
  await advance(page, 100_000);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('paused');
  expect(await page.evaluate(() => ({ time: window.__BLACKOUT__.director.gameTimeMs, active: { ...window.__BLACKOUT__.engine.active } }))).toEqual(before);
  await page.locator('#resume').click();
  await advance(page, 1000);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.y)).toBeGreaterThan(before.active.y!);
});

test('gameover, replay, missing-media fallback and persisted settings and record', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.__BLACKOUT__.debug('tetris'));
  await page.locator('[data-action="hard"]').click();
  const earnedScore=await page.evaluate(()=>window.__BLACKOUT__.engine.score);
  await advance(page, 1100);
  await page.locator('#skip').click();
  await page.evaluate(() => window.__BLACKOUT__.debug('missing'));
  await expect(page.locator('#toast')).toContainText('програмна заміна');
  // Drive the real engine -> gameover event -> screen path, rather than only
  // opening the development gameover modal.
  await page.evaluate(() => {
    const engine = window.__BLACKOUT__.engine;
    for (let x = 3; x <= 6; x++) engine.board[0][x] = 8;
    engine.active = { type: 'O', rotation: 0, x: 0, y: 22 };
    engine.hardDrop();window.__BLACKOUT__.tick(0);
  });
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.gameOver)).toBe(true);
  await expect(page.locator('#over-modal')).toBeVisible();
  await expect(page.locator('#final-score')).toHaveText(earnedScore.toLocaleString('uk-UA'));
  await page.locator('#again').click();
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.board.flat().filter(Boolean).length)).toBe(0);
  await page.locator('#settings-open').click();
  await page.locator('#volume').evaluate((element: HTMLInputElement) => {
    element.value = '0.2'; element.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#voices').uncheck();
  await page.locator('#reduced').check();
  await page.locator('#settings-close').click();
  await page.reload();
  await expect(page.locator('#menu')).toBeVisible();
  await page.locator('#menu-settings').click();
  await expect(page.locator('#volume')).toHaveValue('0.2');
  await expect(page.locator('#voices')).not.toBeChecked();
  await expect(page.locator('#reduced')).toBeChecked();
  expect(await page.evaluate(() => window.__BLACKOUT__.settings.best)).toBe(earnedScore);
});

test('restart cancels a paused cutscene and repeated games keep a single input handler', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.__BLACKOUT__.debug('blackout'));
  await advance(page, 1100);
  await page.keyboard.press('Escape');
  await expect(page.locator('#pause-modal')).toBeVisible();
  await page.locator('#pause-restart').click();
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('playing');
  await expect(page.locator('#cutscene')).toBeHidden();
  const scenes = await page.evaluate(() => window.__BLACKOUT__.sceneCount);
  await advance(page, 6000);
  expect(await page.evaluate(() => window.__BLACKOUT__.state)).toBe('playing');
  expect(await page.evaluate(() => window.__BLACKOUT__.sceneCount)).toBe(scenes);
  for (let i = 0; i < 4; i++) await page.locator('[data-action="restart"]').click();
  const x = await page.evaluate(() => window.__BLACKOUT__.engine.active!.x);
  await page.keyboard.press('ArrowLeft');
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.x)).toBe(x - 1);
});

test('mobile pointer hold, simultaneous rotation, outside release, pointercancel and orientation reset', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await page.evaluate(() => { window.__BLACKOUT__.engine.active = { type: 'T', rotation: 0, x: 4, y: 2 }; });
  await page.locator('[data-action="left"]').dispatchEvent('pointerdown', { pointerId: 41, pointerType: 'touch', button: 0 });
  await advance(page, 300);
  await page.locator('[data-action="rotate"]').dispatchEvent('pointerdown', { pointerId: 42, pointerType: 'touch', button: 0 });
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.rotation)).toBe(1);
  const moved = await page.evaluate(() => window.__BLACKOUT__.engine.active!.x);
  expect(moved).toBeLessThan(3);
  await page.locator('body').dispatchEvent('pointerup', { pointerId: 41, pointerType: 'touch', bubbles: true });
  const releasedX = await page.evaluate(() => window.__BLACKOUT__.engine.active!.x);
  await advance(page, 200);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.x)).toBe(releasedX);
  await page.locator('[data-action="right"]').dispatchEvent('pointerdown', { pointerId: 43, pointerType: 'touch', button: 0 });
  await page.locator('body').dispatchEvent('pointercancel', { pointerId: 43, pointerType: 'touch', bubbles: true });
  const cancelled = await page.evaluate(() => window.__BLACKOUT__.engine.active!.x);
  await advance(page, 250);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.x)).toBe(cancelled);
  await page.locator('[data-action="right"]').dispatchEvent('pointerdown', { pointerId: 44, pointerType: 'touch', button: 0 });
  await page.evaluate(() => window.dispatchEvent(new Event('orientationchange')));
  const oriented = await page.evaluate(() => window.__BLACKOUT__.engine.active!.x);
  await advance(page, 250);
  expect(await page.evaluate(() => window.__BLACKOUT__.engine.active!.x)).toBe(oriented);
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
});

test('resident speech remains visible and readable on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await page.evaluate(() => window.__BLACKOUT__.debug('quote'));
  await expect(page.locator('#resident-bubble')).toBeVisible();
  const rect = await page.locator('#resident-bubble').boundingBox();
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
  expect(rect!.y).toBeGreaterThanOrEqual(0);
  expect(rect!.y + rect!.height).toBeLessThanOrEqual(844);
  expect(await page.locator('#resident-bubble').evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(11);
  await page.screenshot({ path: 'artifacts/screenshots/mobile-resident.png' });
});

for (const viewport of [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 768, height: 1024 }, { width: 1366, height: 768 }]) {
  test(`all 24 rows and controls fit ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await ready(page, 'demo');
    const canvas = await page.locator('#board-canvas canvas').boundingBox();
    const controls = await page.locator('.control-buttons').boundingBox();
    expect(canvas).not.toBeNull(); expect(controls).not.toBeNull();
    expect(canvas!.x).toBeGreaterThanOrEqual(0); expect(canvas!.y).toBeGreaterThanOrEqual(0);
    expect(canvas!.x + canvas!.width).toBeLessThanOrEqual(viewport.width + 1);
    expect(canvas!.y + canvas!.height).toBeLessThanOrEqual(viewport.height + 1);
    expect(controls!.y + controls!.height).toBeLessThanOrEqual(viewport.height + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    if (viewport.width <= 390) {
      for (const button of await page.locator('.control-buttons button').all()) {
        const rect = await button.boundingBox();
        expect(rect!.width).toBeGreaterThanOrEqual(42); expect(rect!.height).toBeGreaterThanOrEqual(42);
      }
    }
    await page.screenshot({ path: `artifacts/screenshots/game-${viewport.width}x${viewport.height}.png` });
  });
}
