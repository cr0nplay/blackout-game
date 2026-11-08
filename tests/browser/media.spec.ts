import { test, expect } from '@playwright/test';

test('real video scene decodes, pauses, resumes and completes only once', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/systems/media.ts';
    const { MediaPlayer, loadManifest } = await import(modulePath);
    const container = document.createElement('div');
    container.style.cssText = 'position:fixed;inset:0;width:640px;height:360px';
    document.body.append(container);
    const player = new MediaPlayer(container, await loadManifest());
    let completions = 0;
    const started = await player.play('blackout_city', () => { completions++; });
    const duration = player.durationMs;
    await new Promise(resolve => setTimeout(resolve, 300));
    player.pause();
    const pausedAt = player.playbackTimeMs;
    await new Promise(resolve => setTimeout(resolve, 300));
    const pauseDrift = Math.abs(player.playbackTimeMs - pausedAt);
    player.resume();
    const deadline = performance.now() + 8000;
    while (completions === 0 && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    player.skip();
    const remainingElements = container.children.length;
    player.dispose();container.remove();
    return { started, duration, pausedAt, pauseDrift, completions, remainingElements, failure:player.failureReason };
  });
  expect(result.started,JSON.stringify(result)).toBe(true);
  expect(result.duration).toBe(5000);
  expect(result.pausedAt).toBeGreaterThan(0);
  expect(result.pauseDrift).toBeLessThan(35);
  expect(result.completions).toBe(1);
  expect(result.remainingElements).toBe(0);
});

test('real transparent frame sequence decodes and releases; absent file falls back', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/systems/media.ts';
    const { MediaPlayer, loadManifest } = await import(modulePath);
    const manifest = await loadManifest();
    const container = document.createElement('div');
    document.body.append(container);
    const player = new MediaPlayer(container, manifest);
    const started = await player.play('repair_crew');
    await new Promise(resolve => setTimeout(resolve, 200));
    player.pause();
    const before = player.playbackTimeMs;
    await new Promise(resolve => setTimeout(resolve, 200));
    const after = player.playbackTimeMs;
    const decoded = (container.querySelector('img') as HTMLImageElement | null)?.naturalWidth ?? 0;
    player.stop();
    const remainingElements = container.children.length;
    const template = manifest.assets.find((asset: { id: string }) => asset.id === 'blackout_city');
    player.setManifest({ version: 1, assets: [{ ...template, id: 'missing-qa', path: '/media/intentionally-absent-qa.webm', sources: [] }] });
    const missingStarted = await player.play('missing-qa');
    player.dispose();container.remove();
    return { started, before, after, decoded, remainingElements, missingStarted,assetCount:manifest.assets.length };
  });
  expect(result.started,JSON.stringify(result)).toBe(true);
  expect(result.before).toBeGreaterThan(0);
  expect(result.after).toBe(result.before);
  expect(result.decoded).toBe(640);
  expect(result.remainingElements).toBe(0);
  expect(result.missingStarted).toBe(false);
});
