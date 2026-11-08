import { test, expect, type Page, type Route } from '@playwright/test';
import { RULES_VERSION } from '../../src/ranking/replay';

const profile = { playerId: '4dc464a1-f22b-42b8-ae29-a27ff01bd983', token: 'a'.repeat(48), nickname: 'ЄСвітло' };
const entry = { rank: 1, playerId: profile.playerId, nickname: profile.nickname, score: 12345, lines: 24, maxCombo: 3, durationMs: 45000, dateISO: '2026-11-08T12:00:00Z' };
const session = { sessionId: 'cc04df1d-09be-4570-977d-2990b0c9259a', seed: 2026, rulesVersion: RULES_VERSION, expiresAt: '2099-11-08T16:00:00Z' };
async function respond(route: Route, body: unknown, status = 200) { await route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) }); }
async function storedProfile(page: Page) {
  await page.addInitScript(value => { localStorage.setItem('blackout-online-player-v1', JSON.stringify(value)); localStorage.setItem('blackout-online-prompt-v1', 'seen'); }, profile);
}
async function mockApi(page: Page, options: { rejectResult?: boolean; challenge?: boolean } = {}) {
  const bodies: Array<Record<string, unknown>> = [];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/config') return respond(route, { rulesVersion: RULES_VERSION, turnstileSiteKey: options.challenge ? 'public-test-sitekey' : null, turnstileRequired: options.challenge ?? false });
    if (url.pathname === '/api/player') {
      const body = route.request().postDataJSON();
      return respond(route, route.request().headers()['authorization'] ? { playerId: profile.playerId, nickname: body.nickname } : { ...profile, nickname: body.nickname }, 201);
    }
    if (url.pathname === '/api/leaderboard') {
      const week = url.searchParams.get('period') === 'week';
      return respond(route, { entries: [{ ...entry, score: week ? 4321 : entry.score }], myRank: { ...entry, rank: week ? 7 : 1 }, personalBest: entry.score, period: week ? 'week' : 'all', weekStart: '2026-11-02T00:00:00Z' });
    }
    if (url.pathname === '/api/attempts') return respond(route, { attempts: [{ id: 'attempt-1', score: entry.score, lines: entry.lines, maxCombo: entry.maxCombo, durationMs: entry.durationMs, dateISO: entry.dateISO }], personalBest: entry.score });
    if (url.pathname === '/api/sessions') { bodies.push(route.request().postDataJSON()); return respond(route, session, 201); }
    if (url.pathname === '/api/results') {
      const body = route.request().postDataJSON(); bodies.push(body);
      if (!body.final) return respond(route, { accepted: false, sequence: body.sequence + 1 });
      if (options.rejectResult) return respond(route, { accepted: false });
      return respond(route, { accepted: true, result: { id: 'confirmed-attempt', score: body.score, lines: body.lines, maxCombo: body.maxCombo, durationMs: body.durationMs, dateISO: '2026-11-08T12:00:00Z' }, rank: 2 }, 201);
    }
    return respond(route, { error: { code: 'NOT_FOUND', message: 'Не знайдено.' } }, 404);
  });
  return bodies;
}
async function finishGame(page: Page) {
  for (let i = 0; i < 40; i++) {
    if (await page.locator('#over-modal').isVisible()) return;
    await page.keyboard.press('Space');
    await page.waitForTimeout(40);
  }
  await expect(page.locator('#over-modal')).toBeVisible();
}

test('first launch offers a nickname and offline continuation preserves existing local saves', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('blackout-schedule-v1', JSON.stringify({ version: 1, best: 777, volume: 0, voices: false, reducedEffects: true, textSpeed: 22 })); });
  await page.goto('/');
  await expect(page.locator('#ranking-modal')).toBeVisible();
  await expect(page.locator('#ranking-modal')).toHaveAttribute('data-profile-only', 'true');
  await expect(page.locator('#ranking-offline')).toHaveText('Повернутися до меню');
  await page.locator('#ranking-offline').click();
  await expect(page.locator('#menu')).toBeVisible();
  await page.locator('#play').click();
  await expect(page.locator('#ranking-run-status')).toHaveText('ЛОКАЛЬНА ЗМІНА');
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('blackout-schedule-v1')!).best)).toBe(777);
  expect(await page.evaluate(() => localStorage.getItem('blackout-online-prompt-v1'))).toBe('seen');
});

test('nickname onboarding creates an independent profile and the three ranking tabs show server data', async ({ page }) => {
  await mockApi(page);
  await page.goto('/');
  await page.locator('#ranking-nickname').fill('  Сусід  ');
  await page.locator('#ranking-save-name').click();
  await expect(page.locator('#ranking-modal')).toBeHidden();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem('blackout-online-player-v1')!).nickname)).toBe('Сусід');
  await page.locator('#menu-ranking').click();
  await expect(page.locator('#ranking-rows')).toContainText('12');
  await expect(page.locator('#ranking-my-place')).toHaveText('#1');
  await page.locator('#ranking-tab-week').click();
  await expect(page.locator('#ranking-my-place')).toHaveText('#7');
  await expect(page.locator('#ranking-period')).toContainText('UTC');
  await page.locator('#ranking-tab-attempts').click();
  await expect(page.locator('#ranking-rows')).toContainText('24 рядів');
  await page.locator('#ranking-edit-name').click();
  await page.locator('#ranking-nickname').fill('Новий сусід');
  await page.locator('#ranking-save-name').click();
  await expect(page.locator('#ranking-current-nick')).toHaveText('Новий сусід');
  expect(await page.locator('#ranking-modal').textContent()).not.toContain(profile.token);
});

test('ranking renders hostile response names as text and supports keyboard tab navigation', async ({ page }) => {
  await storedProfile(page); await mockApi(page);
  await page.route('**/api/leaderboard?**', async route => respond(route, { entries: [{ ...entry, nickname: '<img src=x onerror=alert(1)>' }], myRank: entry, personalBest: entry.score, period: 'all', weekStart: '' }));
  await page.goto('/'); await page.locator('#menu-ranking').click();
  await expect(page.locator('#ranking-rows')).toContainText('<img src=x onerror=alert(1)>');
  await expect(page.locator('#ranking-rows img')).toHaveCount(0);
  await page.locator('#ranking-tab-all').focus(); await page.keyboard.press('ArrowRight');
  await expect(page.locator('#ranking-tab-week')).toBeFocused();
  await expect(page.locator('#ranking-tab-week')).toHaveAttribute('aria-selected', 'true');
});

test('DTEK stays outside player ranks on both global tabs and is absent from attempts or errors', async ({ page }) => {
  await storedProfile(page); await mockApi(page);
  await page.goto('/'); await page.locator('#menu-ranking').click();
  const joke = page.locator('#ranking-rows .ranking-joke');
  await expect(joke).toContainText('ДТЕК'); await expect(joke).toContainText('#0');
  await expect(joke.locator('td').nth(2)).toHaveText('∞');
  await expect(joke).toContainText('Завтра*'); await expect(page.locator('#ranking-joke-explainer')).toHaveText('*Завтра оновлюється щодня.');
  await expect(page.locator('#ranking-rows tr').first()).toHaveClass('ranking-joke');
  await expect(page.locator('#ranking-my-place')).toHaveText('#1');
  await expect(page.locator('#ranking-rows tr[data-me=true] td').first()).toHaveText('#1');
  await page.locator('#ranking-tab-week').click();
  await expect(joke).toHaveCount(1); await expect(page.locator('#ranking-my-place')).toHaveText('#7');
  await page.locator('#ranking-tab-attempts').click();
  await expect(joke).toHaveCount(0); await expect(page.locator('#ranking-rows')).toContainText('24 рядів');
  await page.route('**/api/leaderboard?**', route => respond(route, { entries: [], myRank: null, personalBest: 0, period: 'all', weekStart: '' }));
  await page.locator('#ranking-tab-all').click();
  await expect(joke).toHaveCount(1); await expect(page.locator('.ranking-empty')).toContainText('рекордів ще немає');
  await page.route('**/api/leaderboard?**', route => route.abort('internetdisconnected'));
  await page.locator('#ranking-refresh').click();
  await expect(joke).toHaveCount(0); await expect(page.locator('.ranking-empty')).toContainText('Рейтинг зараз недоступний');
});

for (const width of [360, 390]) {
  test(`global ranking fits ${width}px mobile without horizontal overflow`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 360 ? 640 : 844 });
    await storedProfile(page); await mockApi(page);
    await page.goto('/'); await page.locator('#menu-ranking').click();
    await expect(page.locator('#ranking-my-place')).toHaveText('#1');
    const bounds = await page.locator('#ranking-modal').boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0); expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(bounds!.y).toBeGreaterThanOrEqual(0); expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(width === 360 ? 640 : 844);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect(await page.locator('#ranking-modal').evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: `artifacts/screenshots/ranking-mobile-${width}.png` });
    await page.locator('.ranking-close').click(); await expect(page.locator('#menu')).toBeVisible();
  });
}

test('network failure blocks gameplay and allows a ranked retry when the service returns', async ({ page }) => {
  await storedProfile(page);
  await page.route('**/api/**', route => route.abort('internetdisconnected'));
  await page.goto('/'); await page.locator('#play').click();
  await expect(page.locator('#toast')).toContainText('Партію не розпочато');
  await expect(page.locator('#menu')).toBeVisible();
  await page.route('**/api/config', route => respond(route, {rulesVersion:RULES_VERSION,turnstileSiteKey:null,turnstileRequired:false}));
  await page.route('**/api/sessions', route => respond(route, session, 201));
  await page.locator('#play').click();
  await expect(page.locator('#ranking-run-status')).toContainText('ОНЛАЙН');
  await page.locator('#header-ranking').click();
  await expect(page.locator('#ranking-status')).toContainText('З’єднання з рейтингом втрачено');
  await expect(page.locator('#ranking-status')).toHaveAttribute('data-error', 'true');
  await page.locator('.ranking-close').click();
  await expect(page.locator('#pause-modal')).toBeVisible();
  await page.locator('#resume').click();
  await expect(page.locator('#pause-modal')).toBeHidden();
  await page.locator('[data-action=hard]').click();
  await expect(page.locator('#score')).not.toHaveText('0');
});

for (const rejectResult of [true, false]) {
  test(`finished ranked game ${rejectResult ? 'keeps an unconfirmed score local' : 'shows only final server acceptance'}`, async ({ page }) => {
    await storedProfile(page); const bodies = await mockApi(page, { rejectResult });
    await page.goto('/'); await page.locator('#play').click();
    await expect(page.locator('#ranking-run-status')).toHaveText('ОНЛАЙН · ПАРТІЯ НА ПЕРЕВІРКУ');
    await finishGame(page);
    await expect(page.locator('#ranking-result-status')).toContainText(rejectResult ? 'Сервер не підтвердив' : 'Сервер прийняв результат');
    if (rejectResult) await expect(page.locator('#ranking-result-status')).not.toContainText('Сервер прийняв');
    expect(bodies.some(body => body.final === true && Array.isArray(body.tape))).toBe(true);
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('blackout-history-v2')!).attempts.length)).toBe(1);
  });
}

test('closing a Turnstile check cancels ranked start without starting gameplay', async ({ page }) => {
  await storedProfile(page); const bodies = await mockApi(page, { challenge: true });
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', route => route.fulfill({ contentType: 'application/javascript', body: "window.turnstile={render:function(element,options){element.textContent='Тестова перевірка';window.__turnstileAction=options.action;return 'challenge';},remove:function(){}};" }));
  await page.goto('/'); await page.locator('#play').click();
  await expect(page.locator('#ranking-challenge')).toContainText('Тестова перевірка');
  expect(await page.evaluate(() => (window as unknown as { __turnstileAction: string }).__turnstileAction)).toBe('ranked_session');
  await page.locator('.ranking-close').click();
  await expect(page.locator('#menu')).toBeVisible();
  await expect(page.locator('#toast')).toContainText('Партію не розпочато');
  expect(bodies).toHaveLength(0);
});

test('closing Turnstile while its script is loading cancels ranked start immediately', async ({ page }) => {
  await storedProfile(page); const bodies = await mockApi(page, { challenge: true });
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let requested = false;
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async route => { requested = true; await held; await route.abort('failed'); });
  await page.goto('/'); await page.locator('#play').click();
  await expect.poll(() => requested).toBe(true);
  await page.locator('.ranking-close').click();
  await expect(page.locator('#menu')).toBeVisible({ timeout: 3000 });
  await expect(page.locator('#toast')).toContainText('Партію не розпочато');
  expect(bodies).toHaveLength(0);
  release();
});
