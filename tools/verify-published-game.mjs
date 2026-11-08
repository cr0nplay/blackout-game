import assert from 'node:assert/strict';
import { randomBytes, createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

// Real production UI and HTTP only. No routing, mocked APIs, debug hooks,
// storageState exports, request headers, tokens, or browser profiles are saved.
const workspace = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
let baseURL = 'https://blackout-game.pages.dev';
let reportPath = resolve(workspace, 'outputs/published-browser.json');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--base-url') baseURL = args[++i];
  else if (args[i] === '--report') reportPath = resolve(workspace, args[++i]);
  else if (!args[i].startsWith('-')) baseURL = args[i];
  else throw new Error(`Unknown option: ${args[i]}`);
}
const base = new URL(baseURL);
assert(['http:', 'https:'].includes(base.protocol) && !base.username && !base.password, 'Use an HTTP(S) game URL without credentials.');
const reportRelative = relative(resolve(workspace, 'outputs'), reportPath);
assert(reportRelative && !reportRelative.startsWith('..') && !isAbsolute(reportRelative), '--report must point to the ignored outputs directory.');
const screenshotDirectory = resolve(workspace, 'artifacts/screenshots');
await mkdir(dirname(reportPath), { recursive: true });
await mkdir(screenshotDirectory, { recursive: true });

const report = {
  baseURL: `${base.origin}${base.pathname}`,
  startedAt: new Date().toISOString(),
  passed: false,
  checks: [],
  cleanupPlayerIds: [],
  screenshots: [],
  pageErrors: [],
  result: null,
  error: null,
};
const nickname = `QA-Browser-${randomBytes(3).toString('hex')}`;
const legacyId = 'published-browser-legacy-attempt';
const numberText = value => Number(String(value ?? '').replace(/\D/g, '') || 0);
const checked = name => { report.checks.push(name); console.log(`OK: ${name}`); };
const screenshot = async (page, name) => {
  const path = resolve(screenshotDirectory, name);
  await page.screenshot({ path, fullPage: false });
  report.screenshots.push(relative(workspace, path).replaceAll('\\', '/'));
};

async function installLegacySave(context) {
  await context.addInitScript(({ legacyId }) => {
    if (!localStorage.getItem('blackout-schedule-v1')) localStorage.setItem('blackout-schedule-v1', JSON.stringify({ version: 1, best: 777, volume: 0, voices: false, reducedEffects: true, textSpeed: 22 }));
    if (!localStorage.getItem('blackout-history-v2')) {
      const attempt = { id: legacyId, score: 321, lines: 2, maxCombo: 1, durationMs: 12345, dateISO: '2026-11-07T12:00:00Z', mode: 'play', outcome: 'gameover' };
      localStorage.setItem('blackout-history-v2', JSON.stringify({ version: 2, attempts: [attempt], bestAttempts: [attempt], totals: { games: 1, score: 321, lines: 2, durationMs: 12345, maxCombo: 1 }, galleryViewed: ['restoration-line'], recentAttemptIds: [legacyId] }));
    }
  }, { legacyId });
}

async function assertLegacySave(page) {
  // Return just booleans/counts; never read or serialize the bearer credential.
  const preserved = await page.evaluate(id => {
    const settings = JSON.parse(localStorage.getItem('blackout-schedule-v1') ?? '{}');
    const progress = JSON.parse(localStorage.getItem('blackout-history-v2') ?? '{}');
    return {
      settings: settings.best >= 777 && settings.volume === 0 && settings.voices === false && settings.reducedEffects === true && settings.textSpeed === 22,
      legacyAttempt: progress.attempts?.some(attempt => attempt.id === id && attempt.score === 321) === true,
      legacyGallery: progress.galleryViewed?.includes('restoration-line') === true,
      count: progress.attempts?.length ?? 0,
    };
  }, legacyId);
  assert(preserved.settings && preserved.legacyAttempt && preserved.legacyGallery, 'An existing local save changed or disappeared.');
  return preserved.count;
}

async function waitText(page, selector, predicate, description, timeout = 15_000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await page.locator(selector).textContent();
    if (predicate(value ?? '')) return value;
    await page.waitForTimeout(100);
  }
  throw new Error(description);
}

function collectPageErrors(page, label) {
  // Expected offline browser console errors are deliberately not test failures.
  page.on('pageerror', error => report.pageErrors.push({ context: label, message: error.message.slice(0, 500) }));
}

let browser;
try {
  browser = await chromium.launch({ headless: true, args: ['--disable-gpu'] });
  const desktop = await browser.newContext({ viewport: { width: 1366, height: 900 }, deviceScaleFactor: 1 });
  await installLegacySave(desktop);
  const page = await desktop.newPage();
  page.setDefaultTimeout(20_000);
  collectPageErrors(page, 'desktop');
  let finalAcknowledgement = null;
  let responseError = null;
  const responses = new Set();
  page.on('response', response => {
    if (new URL(response.url()).pathname !== '/api/results' || !response.ok()) return;
    const reading = response.json().then(value => { if (value?.accepted === true) finalAcknowledgement = value; }).catch(() => { responseError = 'Could not read the final result acknowledgement.'; }).finally(() => responses.delete(reading));
    responses.add(reading);
  });
  await page.goto(base.href, { waitUntil: 'domcontentloaded' });
  await page.locator('#board-canvas canvas').waitFor({ state: 'visible' });
  assert(await page.evaluate(() => typeof window.__BLACKOUT__ === 'undefined'), 'A development-only game API is exposed in production.');
  const health = await page.request.get(new URL('/api/health', base).href);
  assert(health.ok() && (await health.json()).ok === true, 'Production API or migrated D1 is unavailable.');
  checked('production game, canvas, migrated D1 and absence of development hooks');

  await page.locator('#ranking-modal[data-profile-only=true]').waitFor({ state: 'visible' });
  await page.locator('#ranking-nickname').fill(nickname);
  await page.locator('#ranking-save-name').click();
  await page.locator('#ranking-modal').waitFor({ state: 'hidden' });
  const playerId = await page.evaluate(() => {
    const value = JSON.parse(localStorage.getItem('blackout-online-player-v1') ?? 'null');
    return value?.playerId ?? null;
  });
  assert(typeof playerId === 'string' && /^[a-f0-9-]{36}$/i.test(playerId), 'Nickname onboarding did not create a local player ID.');
  report.cleanupPlayerIds.push(playerId);
  await assertLegacySave(page);
  checked('real nickname onboarding and preserved old local settings/history');

  await page.locator('#play').click();
  await waitText(page, '#ranking-run-status', text => text.includes('ОНЛАЙН'), 'The real server did not create an online session. If Turnstile is enabled, complete its normal human verification manually; this smoke does not bypass it.', 30_000);
  await page.locator('#board-canvas canvas').click();
  await page.waitForTimeout(100);
  const before = createHash('sha256').update(await page.locator('#board-canvas canvas').screenshot()).digest('hex');
  await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(100);
  const after = createHash('sha256').update(await page.locator('#board-canvas canvas').screenshot()).digest('hex');
  assert.notEqual(before, after, 'The board did not react to a keyboard move.');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Space');
  await waitText(page, '#score', text => numberText(text) > 0, 'Keyboard hard drop did not earn points.');
  checked('real keyboard movement, rotation and hard drop');

  await page.waitForTimeout(1100);
  await page.keyboard.press('KeyP');
  await page.locator('#pause-modal').waitFor({ state: 'visible' });
  const pausedScore = await page.locator('#score').textContent();
  const pausedTime = await page.locator('#game-duration').textContent();
  await page.locator('#pause-gallery').click();
  await page.locator('#gallery-modal').waitFor({ state: 'visible' });
  await page.locator('[data-gallery-id]').first().click();
  await page.waitForTimeout(1200);
  assert.equal(await page.locator('#score').textContent(), pausedScore, 'The party score advanced inside the gallery.');
  assert.equal(await page.locator('#game-duration').textContent(), pausedTime, 'The party clock advanced inside the gallery.');
  await page.locator('#gallery-modal .library-close').click();
  await page.locator('#pause-modal').waitFor({ state: 'visible' });
  await page.locator('#resume').click();
  await page.locator('#board-canvas canvas').click();
  checked('pause and independent gallery preserve the active ranked party');

  let drops = 1;
  for (; drops < 30 && !await page.locator('#over-modal').isVisible(); drops++) {
    if (drops % 2) await page.keyboard.press('Space');
    else await page.locator('[data-action=hard]').click();
    await page.waitForTimeout(90);
  }
  await page.locator('#over-modal').waitFor({ state: 'visible' });
  await waitText(page, '#ranking-result-status', text => text.includes('Сервер прийняв результат'), 'The real server did not accept the naturally finished browser party.', 60_000);
  await Promise.allSettled([...responses]);
  assert.equal(responseError, null);
  assert(finalAcknowledgement?.accepted === true, 'The UI accepted a result without a final API acknowledgement.');
  const finalScore = numberText(await page.locator('#final-score').textContent());
  assert.equal(finalAcknowledgement.result.score, finalScore, 'The server-verified score differs from the actual finished party.');
  assert((await assertLegacySave(page)) >= 2, 'The new browser attempt was not saved beside the legacy attempt.');
  report.result = { score: finalScore, lines: finalAcknowledgement.result.lines, maxCombo: finalAcknowledgement.result.maxCombo, durationMs: finalAcknowledgement.result.durationMs, rankOnAcceptance: finalAcknowledgement.rank, drops };
  checked('legal UI top-out, real replay verification, final acceptance and local persistence');

  const leaderboardResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/leaderboard' && new URL(response.url()).searchParams.get('period') === 'all' && response.ok());
  await page.locator('#over-ranking').click();
  const leaderboard = await (await leaderboardResponse).json();
  assert.equal(leaderboard.myRank?.playerId, playerId, 'The live ranking returned a different player.');
  assert(leaderboard.myRank.score >= finalScore, 'The confirmed result is absent from the live personal record.');
  await waitText(page, '#ranking-my-place', text => text === `#${leaderboard.myRank.rank}`, 'The displayed place differs from D1.');
  assert.equal(numberText(await page.locator('#ranking-personal-best').textContent()), leaderboard.personalBest);
  const personalAttemptsResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/api/attempts' && response.ok());
  await page.locator('#ranking-tab-attempts').click();
  const attempts = await (await personalAttemptsResponse).json();
  assert(attempts.attempts.some(attempt => attempt.id === finalAcknowledgement.result.id && attempt.score === finalScore), 'The confirmed attempt is absent from the separate server history.');
  await waitText(page, '#ranking-rows', text => text.includes('рядів'), 'The personal server history did not render.');
  await screenshot(page, 'published-desktop.png');
  checked('real global place, personal record and separate attempts match server data');
  await desktop.close();

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await installLegacySave(mobile);
  const phone = await mobile.newPage();
  phone.setDefaultTimeout(20_000);
  collectPageErrors(phone, 'mobile');
  await phone.goto(base.href, { waitUntil: 'domcontentloaded' });
  await phone.locator('#ranking-offline').tap();
  await phone.locator('#play').tap();
  await phone.locator('#board-canvas canvas').waitFor({ state: 'visible' });
  await waitText(phone, '#ranking-run-status', text => text.includes('ЛОКАЛЬНА'), 'The mobile guest party did not start.');
  await phone.locator('[data-action=left]').tap();
  await phone.locator('[data-action=rotate]').tap();
  await phone.locator('[data-action=hard]').tap();
  await waitText(phone, '#score', text => numberText(text) > 0, 'Mobile touch controls did not move/drop a piece.');
  checked('390px real touch controls and profile-free local play');

  await mobile.setOffline(true);
  await phone.locator('#header-ranking').tap();
  await phone.locator('#ranking-status[data-error=true]').waitFor({ state: 'visible' });
  await waitText(phone, '#ranking-status', text => /Немає інтернету|З’єднання|Локальна гра/.test(text), 'The offline rating error is not understandable.');
  assert(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'The mobile document overflows horizontally.');
  assert(await phone.locator('#ranking-modal').evaluate(element => element.scrollWidth <= element.clientWidth), 'The mobile ranking overflows horizontally.');
  await screenshot(phone, 'published-offline.png');
  await phone.locator('.ranking-close').tap();
  await phone.locator('#pause-modal').waitFor({ state: 'visible' });
  await phone.locator('#resume').tap();
  const offlineScore = numberText(await phone.locator('#score').textContent());
  await phone.locator('[data-action=hard]').tap();
  await waitText(phone, '#score', text => numberText(text) > offlineScore, 'The loaded mobile game stopped working offline.');
  await assertLegacySave(phone);
  await screenshot(phone, 'published-mobile.png');
  checked('offline rating error, resumed touch gameplay, mobile layout and preserved saves');
  await mobile.close();

  assert.deepEqual(report.pageErrors, [], 'The production browser raised an uncaught page error.');
  report.passed = true;
} catch (error) {
  report.error = { message: error instanceof Error ? error.message.slice(0, 1500) : 'Unknown production browser failure.' };
  process.exitCode = 1;
} finally {
  await browser?.close();
  report.finishedAt = new Date().toISOString();
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(`Published browser smoke: ${report.passed ? 'passed' : 'failed'}; ${report.checks.length} checks; report ${reportPath}`);
  if (report.error) console.error(report.error.message);
}
