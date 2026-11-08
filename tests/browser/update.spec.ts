import { test, expect, type Page } from '@playwright/test';
import type { GameEngine } from '../../src/game/engine';
import type { EventDirector } from '../../src/systems/events';
import type { Progress } from '../../src/systems/storage';

interface UpdateApi {
  engine: GameEngine; director: EventDirector; progress: Progress; state: string;
  start(mode?: 'play' | 'demo'): void; debug(command: string): void; tick(ms: number): void;
}
type UpdateWindow = Window & { __BLACKOUT__: UpdateApi };
const errorLists = new WeakMap<Page, string[]>();

async function ready(page: Page) {
  await page.goto('/');
  await expect(page.locator('#board-canvas canvas')).toBeVisible();
  await page.locator('#play').click();
}
async function advance(page: Page, milliseconds: number) {
  await page.evaluate(ms => {
    const api = (window as unknown as UpdateWindow).__BLACKOUT__;
    for (let used = 0; used < ms; used += 50) api.tick(Math.min(50, ms - used));
  }, milliseconds);
}
async function command(page: Page, name: string) {
  await page.evaluate(value => (window as unknown as UpdateWindow).__BLACKOUT__.debug(value), name);
}
async function saved(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('blackout-history-v2') ?? '{}') as Progress);
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('blackout-online-prompt-v1','seen'));
  errorLists.set(page, []);
  page.on('pageerror', error => errorLists.get(page)?.push(error.message));
  page.on('console', msg => { if (msg.type() === 'error') errorLists.get(page)?.push(msg.text()); });
});
test.afterEach(async ({ page }) => { expect(errorLists.get(page) ?? [], 'update browser errors').toEqual([]); });

test('column outage changes collisions, restores cells and protects an endangered stack', async ({ page }) => {
  await ready(page);
  await command(page, 'scheduled');
  await page.evaluate(() => {
    const api = (window as unknown as UpdateWindow).__BLACKOUT__;
    api.engine.active = { type: 'O', rotation: 0, x: api.director.current!.columns[0], y: 2 };
  });
  const landingBefore = await page.evaluate(() => Math.max(...(window as unknown as UpdateWindow).__BLACKOUT__.engine.ghostCells().map(cell => cell.y)));
  await advance(page, 5050);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.outageCellCount)).toBe(6);
  await page.screenshot({path:'artifacts/screenshots/update-column-outage.png'});
  expect(await page.evaluate(() => Math.max(...(window as unknown as UpdateWindow).__BLACKOUT__.engine.ghostCells().map(cell => cell.y)))).toBe(landingBefore - 3);
  expect(await page.evaluate(() => {
    const g = (window as unknown as UpdateWindow).__BLACKOUT__.engine;return g.fits(g.active!);
  })).toBe(true);
  await page.keyboard.press('KeyP');
  const paused = await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.current!.remainingMs);
  await advance(page, 20_000);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.current!.remainingMs)).toBe(paused);
  await page.locator('#resume').click();
  await advance(page, 8100);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.outageCellCount)).toBe(0);
  await page.evaluate(() => { (window as unknown as UpdateWindow).__BLACKOUT__.engine.board[0][0] = 8; });
  await command(page, 'scheduled');await advance(page, 5050);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.outageCellCount)).toBe(0);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.gameOver)).toBe(false);
});

test('emergency begins without warning, doubles gravity and eases back without another penalty', async ({ page }) => {
  await ready(page);await command(page, 'emergency');await advance(page, 50);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.current!.phase)).toBe('active');
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.speedMultiplier)).toBe(2);
  await expect(page.locator('body')).toHaveClass(/emergency/);
  await advance(page, 6050);
  const returning = await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.speedMultiplier);
  expect(returning).toBeGreaterThan(1);expect(returning).toBeLessThan(2);
  await command(page, 'scheduled');
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.current)).toBeNull();
  await advance(page, 1600);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.speedMultiplier)).toBe(1);
});

test('false NEXT is consumed once and spawns the genuine bag piece', async ({ page }) => {
  await ready(page);
  const real = await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.next[0]);
  await command(page, 'forecast');await advance(page, 50);
  const promised = await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.nextPreview);
  expect(promised).not.toBe(real);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.next[0])).toBe(real);
  await page.locator('[data-action="hard"]').click();
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.active!.type)).toBe(real);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.previewDeceived)).toBe(false);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.current)).toBeNull();
});

test('one, two and three rows award distinct rewards and consecutive clears form a bounded series', async ({ page }) => {
  await ready(page);
  for (const [count, points] of [[1, 100], [2, 350], [3, 650]]) {
    await page.locator('[data-action="restart"]').click();
    await command(page, `clear${count}`);await page.locator('[data-action="hard"]').click();
    const score=await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.score);
    expect(score).toBeGreaterThanOrEqual(points);expect(score).toBeLessThanOrEqual(points+40);
    expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.lines)).toBe(count);
    await expect(page.locator('.board-frame')).toHaveAttribute('data-last-clear', String(count));
    await expect(page.locator('#cutscene')).toBeHidden();
  }
  await page.locator('[data-action="restart"]').click();
  for (let i = 0; i < 8; i++) { await command(page, 'clear1');await page.locator('[data-action="hard"]').click(); }
  await expect(page.locator('#combo')).toHaveText('8');
  await expect(page.locator('#combo-multiplier')).toContainText('1.75');
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.maxCombo)).toBe(8);
  await page.locator('[data-action="hard"]').click();
  await expect(page.locator('#combo')).toHaveText('0');
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.maxCombo)).toBe(8);
});

test('old preferences survive migration and history records restart/gameover exactly once', async ({ page }) => {
  await page.addInitScript(() => {
    if (!localStorage.getItem('blackout-schedule-v1')) localStorage.setItem('blackout-schedule-v1', JSON.stringify({ best: 98765, volume: .2, voices: false, reducedEffects: true }));
  });
  await ready(page);await advance(page, 1250);
  await page.locator('[data-action="hard"]').click();
  const firstScore = await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.score);
  await page.locator('[data-action="restart"]').click();
  let progress = await saved(page);
  expect(progress.attempts).toHaveLength(1);expect(progress.attempts[0].score).toBe(firstScore);
  expect(progress.attempts[0].durationMs).toBeGreaterThanOrEqual(1250);
  expect(progress.attempts[0].outcome).toBe('restart');
  expect(Number.isFinite(Date.parse(progress.attempts[0].dateISO))).toBe(true);
  await command(page, 'clear2');await page.locator('[data-action="hard"]').click();
  const secondScore=await page.evaluate(()=>(window as unknown as UpdateWindow).__BLACKOUT__.engine.score);
  await command(page, 'over');await command(page, 'over');
  await expect(page.locator('#over-reason')).toHaveText('Місця для нових відключень вже нема.');
  progress = await saved(page);
  expect(progress.attempts).toHaveLength(2);expect(progress.totals.games).toBe(2);
  expect(progress.attempts[0]).toMatchObject({ score: secondScore, lines: 2, maxCombo: 1, outcome: 'gameover' });
  await page.reload();await page.locator('#menu-settings').click();
  await expect(page.locator('#volume')).toHaveValue('0.2');
  await expect(page.locator('#voices')).not.toBeChecked();
  await expect(page.locator('#reduced')).toBeChecked();
  await expect(page.locator('#text-speed')).toHaveValue('22');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('blackout-schedule-v1')!).best)).toBe(98765);
  expect((await saved(page)).attempts).toHaveLength(2);
  await page.locator('#settings-close').click();await page.locator('#menu-records').click();
  await expect(page.locator('#records-modal')).toBeVisible();
  await expect(page.locator('#records-modal tr[data-attempt-id]')).toHaveCount(2);
  await expect(page.locator('#records-modal tr[data-attempt-id]').first().locator('td').nth(1)).toHaveText(secondScore.toLocaleString('uk-UA'));
  await expect(page.locator('#records-modal table th')).toHaveCount(6);
  await page.screenshot({path:'artifacts/screenshots/update-records-desktop.png'});
  await page.locator('[data-records-tab="history"]').click();
  await expect(page.locator('#records-modal tr[data-attempt-id]')).toHaveCount(2);
  await page.locator('#records-modal .library-close').click();await expect(page.locator('#menu')).toBeVisible();
});

test('slow dialogue can be revealed by tapping and the setting survives reload', async ({ page }) => {
  await ready(page);await page.locator('#settings-open').click();
  await page.locator('#text-speed').evaluate((input: HTMLInputElement) => { input.value = '10';input.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('#settings-close').click();await page.locator('#resume').click();
  await page.locator('#dispatcher-interact').click();await advance(page, 300);
  const line = page.locator('#dispatcher-line');
  const full = await line.getAttribute('data-full-text');expect(full!.length).toBeGreaterThan(12);
  expect((await line.textContent())!.length).toBeLessThan(full!.length);
  await expect(line).toHaveAttribute('data-typing', 'true');
  await line.click();await expect(line).toHaveText(full!);await expect(line).toHaveAttribute('data-typing', 'false');
  await advance(page, 800);await expect(line).toHaveText(full!);
  await page.reload();await page.locator('#menu-settings').click();
  await expect(page.locator('#text-speed')).toHaveValue('10');
});

test('crew answers a tap and one early dismissal prevents garbage only for that visit', async ({ page }) => {
  await ready(page);await command(page, 'crew');await advance(page, 50);
  await page.locator('#crew-interact').click();await advance(page, 250);
  await expect(page.locator('#crew-reply')).toBeVisible();
  await page.locator('#crew-dismiss').click();await advance(page, 1200);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.crewDismissalsLeft)).toBe(0);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.director.current)).toBeNull();
  await page.locator('[data-action="hard"]').click();
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.board.flat().filter(v => v === 8).length)).toBe(0);
  await command(page, 'crew');await advance(page, 50);
  await expect(page.locator('#crew-dismiss')).toBeDisabled();
  await advance(page, 7400);await page.locator('[data-action="hard"]').click();
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.engine.board.flat().filter(v => v === 8).length)).toBe(9);
});

test('gallery exposes every source scene, baseline dialogue and effect and saves replay progress', async ({ page }) => {
  await page.goto('/');await page.locator('#menu-gallery').click();
  await expect(page.locator('#gallery-modal')).toBeVisible();
  await page.screenshot({path:'artifacts/screenshots/update-gallery-desktop.png'});
  const cards = page.locator('[data-gallery-id]');expect(await cards.count()).toBeGreaterThanOrEqual(40);
  for (const id of ['blackout_city', 'repair_crew', 'angry_resident_gamer', 'angry_resident_man', 'angry_resident_woman', 'dispatcher_coffee', 'dispatcher_shrug', 'dispatcher_button', 'dispatcher_monitor', 'scheduled_outage', 'emergency_outage_transition', 'emergency_outage_loop']) {
    await expect(page.locator(`[data-gallery-id="${id}"]`)).toHaveCount(1);
  }
  await page.locator('[data-library-filter="dialogue"]').click();
  expect(await cards.count()).toBeGreaterThanOrEqual(24);
  await expect(page.locator('[data-gallery-id="resident-line-15"]')).toHaveCount(1);
  await expect(page.locator('[data-gallery-id="dispatcher-line-6"]')).toHaveCount(1);
  await expect(page.locator('[data-gallery-id="restoration-line"]')).toHaveCount(1);
  await page.locator('[data-gallery-id="resident-line-0"]').click();
  const caption = page.locator('#library-caption');
  await expect(caption).toBeVisible();
  await expect(caption).toHaveAttribute('data-full-text', 'ТА БЛЯТЬ, Я ТОЛЬКО КОМП ВКЛЮЧИЛ!');
  await caption.click();await expect(caption).toHaveText('ТА БЛЯТЬ, Я ТОЛЬКО КОМП ВКЛЮЧИЛ!');
  expect((await saved(page)).galleryViewed).toContain('resident-line-0');
  await page.locator('[data-library-filter="effect"]').click();
  for (const id of ['clear-one', 'clear-two', 'clear-three', 'forecast-swap']) await expect(page.locator(`[data-gallery-id="${id}"]`)).toHaveCount(1);
  await page.locator('#gallery-modal .library-close').click();await expect(page.locator('#menu')).toBeVisible();
  await page.reload();await page.locator('#menu-gallery').click();
  expect((await saved(page)).galleryViewed).toContain('resident-line-0');
  expect((await saved(page)).attempts).toHaveLength(0);
});

test('replaying gallery video freezes the current game and restores its pause screen', async ({ page }) => {
  await ready(page);await page.locator('[data-action="hard"]').click();
  await page.locator('#header-gallery').click();await expect(page.locator('#gallery-modal')).toBeVisible();
  const snapshot = await page.evaluate(() => {
    const a = (window as unknown as UpdateWindow).__BLACKOUT__;
    return { board: a.engine.board, active: a.engine.active, score: a.engine.score, time: a.director.gameTimeMs };
  });
  await page.locator('[data-gallery-id="blackout_city"]').click();
  await expect(page.locator('#library-media video')).toBeVisible({timeout:20000});
  await advance(page, 5000);await page.keyboard.press('ArrowLeft');await page.keyboard.press('KeyP');
  expect(await page.evaluate(() => {
    const a = (window as unknown as UpdateWindow).__BLACKOUT__;
    return { board: a.engine.board, active: a.engine.active, score: a.engine.score, time: a.director.gameTimeMs };
  })).toEqual(snapshot);
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.state)).toBe('paused');
  await page.locator('#gallery-modal .library-close').click();await expect(page.locator('#pause-modal')).toBeVisible();
  await page.locator('#resume').click();
  expect(await page.evaluate(() => (window as unknown as UpdateWindow).__BLACKOUT__.state)).toBe('playing');
  expect((await saved(page)).attempts).toHaveLength(0);
});

test('gallery and combo controls fit a phone without a page scroll trap', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');await page.locator('#menu-gallery').click();
  await page.locator('[data-library-filter="effect"]').click();
  await page.locator('[data-gallery-id="clear-three"]').click();
  await expect(page.locator('#library-stage .library-effect-clear-3')).toBeVisible();
  const modal = await page.locator('#gallery-modal').boundingBox();
  expect(modal!.x).toBeGreaterThanOrEqual(0);expect(modal!.x + modal!.width).toBeLessThanOrEqual(390);
  expect(modal!.y).toBeGreaterThanOrEqual(0);expect(modal!.y + modal!.height).toBeLessThanOrEqual(844);
  const close = await page.locator('#gallery-modal .library-close').boundingBox();
  expect(close!.height).toBeGreaterThanOrEqual(40);expect(close!.y + close!.height).toBeLessThanOrEqual(844);
  await page.screenshot({ path: 'artifacts/screenshots/update-gallery-mobile.png' });
  await page.locator('#gallery-modal .library-close').click();await page.locator('#play').click();
  await command(page, 'clear2');await page.locator('[data-action="hard"]').click();
  await expect(page.locator('#combo')).toHaveText('1');
  const controls = await page.locator('.control-buttons').boundingBox();
  expect(controls!.y + controls!.height).toBeLessThanOrEqual(844);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: 'artifacts/screenshots/update-game-mobile.png' });
});

test('BFCache pagehide preserves the attempt until explicit restart', async ({page})=>{
  await ready(page);await advance(page,1200);
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true})));
  expect(await page.evaluate(()=>(window as unknown as UpdateWindow).__BLACKOUT__.state)).toBe('paused');
  expect((await saved(page)).attempts??[]).toHaveLength(0);
  await advance(page,10000);
  await page.locator('#resume').click();await advance(page,800);
  await page.locator('[data-action="restart"]').click();
  const attempts=(await saved(page)).attempts;
  expect(attempts).toHaveLength(1);expect(attempts[0].durationMs).toBeGreaterThanOrEqual(2000);
  expect(attempts[0].durationMs).toBeLessThan(4000);
});

test('record recovery includes an archived best beyond recent history',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('blackout-history-v2',JSON.stringify({
    version:2,attempts:[],bestAttempts:[{id:'archived',score:99999,lines:20,maxCombo:4,durationMs:120000,dateISO:'2026-11-07T18:00:00.000Z',mode:'play',outcome:'gameover'}],
    galleryViewed:[],recentAttemptIds:['archived'],totals:{games:101,score:99999,lines:20,durationMs:120000,maxCombo:4}
  })));
  await ready(page);await expect(page.locator('#best')).toHaveText('99 999');
});
