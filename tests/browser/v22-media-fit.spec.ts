import { test, expect } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('blackout-online-prompt-v1', 'seen');
    localStorage.setItem('blackout-schedule-v1', JSON.stringify({ version: 1, best: 0, volume: 0, voices: false, reducedEffects: true, textSpeed: 22 }));
  });
});

test('a looping dispatcher asset can finish as a one-shot without leaking its frame elements', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const modulePath = '/src/systems/media.ts';
    const { MediaPlayer, loadManifest } = await import(modulePath);
    const manifest = await loadManifest();
    const layer = document.createElement('div'); document.body.append(layer);
    const player = new MediaPlayer(layer, manifest);
    let completed = 0;
    const started = await player.play('dispatcher_button', () => { completed++; }, { loop: false });
    const deadline = performance.now() + 5000;
    while (!completed && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
    const remaining = layer.children.length;
    const sourceStillLoops = manifest.assets.find((asset: { id: string; loop: boolean }) => asset.id === 'dispatcher_button')?.loop;
    player.dispose(); layer.remove();
    return { started, completed, remaining, sourceStillLoops };
  });
  expect(result).toEqual({ started: true, completed: 1, remaining: 0, sourceStillLoops: true });
});

for (const size of [{ width: 360, height: 640 }, { width: 390, height: 844 }, { width: 1366, height: 768 }]) {
  test(`character viewports preserve proportions and keep the head readable at ${size.width}px`, async ({ page }) => {
    await page.setViewportSize(size);
    await page.goto('/'); await page.locator('#play').click();
    const result = await page.evaluate(async () => {
      const modulePath = '/src/systems/media.ts';
      const { MediaPlayer, loadManifest } = await import(modulePath);
      const manifest = await loadManifest();
      const layer = document.querySelector<HTMLElement>('#dispatcher-media')!;
      const dispatcher = new MediaPlayer(layer, manifest);
      await dispatcher.play('dispatcher_button'); dispatcher.pause();
      layer.parentElement!.classList.add('has-media');
      const image = layer.querySelector<HTMLImageElement>('img')!;
      await image.decode();
      const viewport = layer.getBoundingClientRect(), source = image.getBoundingClientRect();
      const scale = source.width / 320;
      // Bounds of the complete head across the dispatcher reference frames.
      const head = { left: source.left + 78 * scale, top: source.top + 45 * scale, right: source.left + 166 * scale, bottom: source.top + 131 * scale };
      const crewLayer = document.querySelector<HTMLElement>('#crew-media')!;
      document.querySelector<HTMLElement>('#crew-scene')!.hidden = false;
      const crew = new MediaPlayer(crewLayer, manifest);
      await crew.play('repair_crew'); crew.pause();
      const crewImage = crewLayer.querySelector<HTMLImageElement>('img')!;
      await crewImage.decode();
      const data = {
        portraitRatio: viewport.width / viewport.height,
        sourceRatio: source.width / source.height,
        headInside: head.left >= viewport.left - 1 && head.top >= viewport.top - 1 && head.right <= viewport.right + 1 && head.bottom <= viewport.bottom + 1,
        viewportHeight: viewport.height,
        crewSourceRatio: crewImage.naturalWidth / crewImage.naturalHeight,
        crewFit: getComputedStyle(crewImage).objectFit,
        overflow: document.documentElement.scrollWidth > innerWidth,
        ready: layer.dataset.mediaReady,
      };
      dispatcher.dispose(); crew.dispose();
      return data;
    });
    expect(result.ready).toBe('true');
    expect(result.portraitRatio).toBeCloseTo(160 / 112, 2);
    expect(result.sourceRatio).toBeCloseTo(4 / 3, 2);
    expect(result.crewSourceRatio).toBeCloseTo(16 / 9, 2);
    expect(result.crewFit).toBe('contain');
    expect(result.headInside).toBe(true);
    expect(result.viewportHeight).toBeGreaterThanOrEqual(34);
    expect(result.overflow).toBe(false);
  });
}
