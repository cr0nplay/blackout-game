import { describe, expect, it } from 'vitest';
import { UI_BALANCE } from '../src/game/config';
import { defaultProgress, defaultSettings, getBestAttempts, loadProgress, loadSettings, markGalleryViewed, PROGRESS_KEY, recordAttempt, saveProgress, saveSettings, SETTINGS_KEY, type Attempt } from '../src/systems/storage';

function storage() {
  const values = new Map<string, string>();
  return { values, getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value); } };
}
function attempt(id: string, score = 100): Attempt {
  return { id, score, lines: 2, maxCombo: 3, durationMs: 64000, dateISO: '2026-11-08T10:30:00.000Z', mode: 'play', outcome: 'gameover' };
}

describe('versioned local history and compatible settings', () => {
  it('loads the original record without altering or fabricating old attempts', () => {
    const fake = storage();
    const old = JSON.stringify({ best: 840, volume: .2, voices: false, reducedEffects: true });
    fake.values.set(SETTINGS_KEY, old);
    expect(loadSettings(fake)).toEqual({ best: 840, volume: .2, voices: false, reducedEffects: true, textSpeed: 22, controlMode: 'buttons' });
    expect(loadProgress(fake)).toEqual(defaultProgress());
    expect(fake.values.get(SETTINGS_KEY)).toBe(old);
  });

  it('preserves the old best when an older tab saves lower preferences', () => {
    const fake = storage();
    fake.values.set(SETTINGS_KEY, JSON.stringify({ best: 12000, volume: .5 }));
    expect(saveSettings({ ...defaultSettings, best: 200, textSpeed: 15 }, fake)).toBe(true);
    expect(loadSettings(fake)).toMatchObject({ best: 12000, textSpeed: 15 });
  });

  it('round-trips gesture preference while unknown or old modes safely use buttons', () => {
    const fake = storage();
    fake.values.set(SETTINGS_KEY, JSON.stringify({ best: 12000, controlMode: 'unknown-mode' }));
    expect(loadSettings(fake)).toMatchObject({ best: 12000, controlMode: 'buttons' });
    expect(saveSettings({ ...defaultSettings, best: 200, controlMode: 'gestures' }, fake)).toBe(true);
    expect(loadSettings(fake)).toMatchObject({ best: 12000, controlMode: 'gestures' });
  });

  it('clamps text speed and tolerates null, arrays and invalid JSON', () => {
    for (const raw of ['null', '[]', '{broken']) expect(loadSettings({ getItem: () => raw })).toEqual(defaultSettings);
    expect(loadSettings({ getItem: () => JSON.stringify({ textSpeed: 1 }) }).textSpeed).toBe(UI_BALANCE.textSpeedMin);
    expect(loadSettings({ getItem: () => JSON.stringify({ textSpeed: 999 }) }).textSpeed).toBe(UI_BALANCE.textSpeedMax);
  });

  it('records every attempt field once and round-trips totals and gallery progress', () => {
    const fake = storage();
    const progress = defaultProgress();
    const input = attempt('run-one', 3400);
    expect(recordAttempt(progress, input)).toEqual(input);
    expect(recordAttempt(progress, input)).toBeNull();
    expect(markGalleryViewed(progress, 'blackout_city')).toBe(true);
    expect(markGalleryViewed(progress, 'blackout_city')).toBe(false);
    expect(saveProgress(progress, fake)).toBe(true);
    const loaded = loadProgress(fake);
    expect(loaded.attempts).toEqual([input]);
    expect(loaded.totals).toEqual({ games: 1, score: 3400, lines: 2, durationMs: 64000, maxCombo: 3 });
    expect(loaded.galleryViewed).toEqual(['blackout_city']);
    expect(recordAttempt(loaded, input)).toBeNull();
  });

  it('keeps a bounded recent history while lifetime totals and old best remain valid', () => {
    const progress = defaultProgress();
    for (let i = 0; i < UI_BALANCE.historyLimit + 20; i++) recordAttempt(progress, { ...attempt(`run-${i}`, i), dateISO: new Date(1000000 + i * 1000).toISOString() });
    expect(progress.attempts).toHaveLength(UI_BALANCE.historyLimit);
    expect(progress.totals.games).toBe(UI_BALANCE.historyLimit + 20);
    expect(progress.attempts[0]!.id).toBe(`run-${UI_BALANCE.historyLimit + 19}`);
    expect(recordAttempt(progress, attempt('run-0'))).toBeNull();
    expect(getBestAttempts(progress, 3).map(a => a.score)).toEqual([119, 118, 117]);
    const fake = storage(); saveProgress(progress, fake);
    expect(loadProgress(fake).totals).toEqual(progress.totals);
  });

  it('filters malformed records, deduplicates ids and ranks ties deterministically', () => {
    const valid = attempt('valid', 500);
    const fake = storage();
    fake.values.set(PROGRESS_KEY, JSON.stringify({ version: 2, attempts: [null, {}, { ...valid, dateISO: 'nonsense' }, valid, valid], galleryViewed: ['x', 'x', null] }));
    const progress = loadProgress(fake);
    expect(progress.attempts).toEqual([valid]);
    expect(progress.galleryViewed).toEqual(['x']);
    expect(progress.totals.games).toBe(1);
    recordAttempt(progress, { ...attempt('more-lines', 500), lines: 3 });
    expect(getBestAttempts(progress, 1)[0]!.id).toBe('more-lines');
  });

  it('keeps an all-time leaderboard entry after it leaves recent history', () => {
    const progress = defaultProgress();
    recordAttempt(progress, { ...attempt('old-record', 90000), dateISO: '2020-01-01T00:00:00.000Z' });
    for (let i = 0; i < UI_BALANCE.historyLimit + 2; i++) recordAttempt(progress, attempt(`recent-${i}`, 100));
    expect(progress.attempts.some(a => a.id === 'old-record')).toBe(false);
    expect(getBestAttempts(progress, 1)[0]!.id).toBe('old-record');
    const fake = storage(); saveProgress(progress, fake);
    expect(getBestAttempts(loadProgress(fake), 1)[0]!.score).toBe(90000);
  });

  it('never overwrites a future save schema, including a schema changed by another tab', () => {
    const fake = storage();
    const future = JSON.stringify({ version: 99, attempts: [{ secret: 'future-format' }] });
    fake.values.set(PROGRESS_KEY, future);
    const loaded = loadProgress(fake);
    expect(loaded.readOnly).toBe(true);
    expect(recordAttempt(loaded, attempt('new'))).toBeNull();
    expect(saveProgress(loaded, fake)).toBe(false);
    expect(saveProgress(defaultProgress(), fake)).toBe(false);
    expect(fake.values.get(PROGRESS_KEY)).toBe(future);
    fake.values.set(SETTINGS_KEY, JSON.stringify({ version: 2, best: 9000 }));
    expect(saveSettings(defaultSettings, fake)).toBe(false);
  });

  it('treats denied storage as optional and rejects invalid attempts', () => {
    const denied = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('quota'); } };
    expect(loadProgress(denied)).toEqual(defaultProgress());
    expect(saveProgress(defaultProgress(), denied)).toBe(false);
    expect(saveSettings(defaultSettings, denied)).toBe(false);
    const progress = defaultProgress();
    expect(recordAttempt(progress, { ...attempt('bad'), score: NaN })).toBeNull();
    expect(progress.totals.games).toBe(0);
  });
});
