import { describe, expect, it } from 'vitest';
import { EventDirector, EVENT_BALANCE, type EventKind } from '../src/systems/events';
import { defaultSettings, loadSettings, saveSettings } from '../src/systems/storage';
import { DialoguePool, DISPATCHER_LINES, RESIDENT_LINES } from '../src/systems/dialogue';
import { validateManifest } from '../src/systems/media';

function advance(director: EventDirector, ms: number): void {
  for (let remaining = ms; remaining > 0; remaining -= 100) director.update(Math.min(remaining, 100));
}

describe('event game-time clock', () => {
  it('keeps a 30 second grace period and produces deterministic deadlines', () => {
    const a = new EventDirector(314);
    const b = new EventDirector(314);
    advance(a, 30_000);
    expect(a.current).toBeNull();
    advance(b, 30_000);
    const traceA: unknown[] = [];
    const traceB: unknown[] = [];
    for (let i = 0; i < 5_000; i++) {
      a.update(100); b.update(100);
      traceA.push(...a.drainEvents());
      traceB.push(...b.drainEvents());
    }
    expect(traceA).toEqual(traceB);
    expect(traceA.length).toBeGreaterThan(5);
  });

  it('provides a real warning, two adjacent columns and exact duration', () => {
    const director = new EventDirector(2);
    expect(director.force('scheduled')).toBe(true);
    expect(director.current?.columns).toHaveLength(2);
    expect(director.current!.columns[1]! - director.current!.columns[0]!).toBe(1);
    expect(director.current!.columns.every(column => column >= 0 && column < 10)).toBe(true);
    advance(director, EVENT_BALANCE.scheduled.warningMs - 100);
    expect(director.current?.phase).toBe('warning');
    advance(director, 100);
    expect(director.current?.phase).toBe('active');
    advance(director, EVENT_BALANCE.scheduled.durationMs);
    expect(director.current).toBeNull();
    expect(director.drainEvents().map(event => event.type)).toEqual(['warning', 'begin', 'end']);
  });

  it('starts emergency immediately and restores gravity smoothly after the effect', () => {
    const director = new EventDirector(7);
    director.force('emergency');
    expect(director.speedMultiplier).toBe(2);
    expect(director.current?.phase).toBe('active');
    expect(director.drainEvents()).toEqual([{ type: 'begin', kind: 'emergency' }]);
    advance(director, EVENT_BALANCE.emergency.durationMs);
    expect(director.speedMultiplier).toBe(2);
    advance(director, EVENT_BALANCE.emergency.returnMs);
    expect(director.speedMultiplier).toBe(1);
  });

  it('never overlaps penalties or queues debug requests', () => {
    const director = new EventDirector(7);
    expect(director.force('crew')).toBe(true);
    expect(director.force('scheduled')).toBe(false);
    expect(director.force('emergency')).toBe(false);
    advance(director, EVENT_BALANCE.crew.warningMs + EVENT_BALANCE.crew.durationMs);
    expect(director.current).toBeNull();
    advance(director, EVENT_BALANCE.cooldownMs);
    expect(director.current).toBeNull();
  });

  it('emits exactly one garbage row per crew visit', () => {
    const director = new EventDirector(7);
    director.force('crew');
    advance(director, EVENT_BALANCE.crew.warningMs + EVENT_BALANCE.crew.durationMs + 4_000);
    expect(director.drainEvents().filter(event => event.type === 'garbage')).toHaveLength(1);
    expect(director.drainEvents()).toEqual([]);
  });

  it('does not starve rarer events behind scheduled outages', () => {
    const director = new EventDirector(314);
    const seen = new Set<EventKind>();
    for (let i = 0; i < 12_000; i++) {
      director.update(100);
      for (const event of director.drainEvents()) if (event.type === 'begin') seen.add(event.kind);
    }
    expect([...seen].sort()).toEqual(['crew', 'emergency', 'forecast', 'scheduled']);
  });

  it('preserves timers across pause and bounds a wake-up delta', () => {
    const director = new EventDirector(1);
    director.force('emergency');
    advance(director, 500);
    const remaining = director.current!.remainingMs;
    // During pause no update is dispatched; this is the integration contract.
    expect(director.current!.remainingMs).toBe(remaining);
    director.update(90_000);
    expect(director.current!.remainingMs).toBe(remaining - 250);
    director.update(Number.NaN);
    expect(director.current!.remainingMs).toBe(remaining - 250);
  });

  it('restart cancels pending effects, garbage and accelerated gravity', () => {
    const director = new EventDirector(1);
    director.force('emergency');
    advance(director, EVENT_BALANCE.emergency.warningMs);
    expect(director.speedMultiplier).toBe(2);
    director.reset(1);
    expect(director.gameTimeMs).toBe(0);
    expect(director.current).toBeNull();
    expect(director.speedMultiplier).toBe(1);
    expect(director.drainEvents()).toEqual([]);
    director.force('crew');
    director.reset(1);
    advance(director, 10_000);
    expect(director.drainEvents()).toEqual([]);
  });
});

describe('safe settings', () => {
  it('uses defaults when storage is denied or corrupt', () => {
    expect(loadSettings({ getItem() { throw new Error('blocked'); } })).toEqual(defaultSettings);
    expect(loadSettings({ getItem: () => '{broken' })).toEqual(defaultSettings);
    expect(saveSettings(defaultSettings, { setItem() { throw new Error('quota'); } })).toBe(false);
  });
  it('validates stored values and round-trips the requested preferences', () => {
    expect(loadSettings({ getItem: () => JSON.stringify({ best: -2, volume: 6, voices: false, reducedEffects: true }) }))
      .toEqual({ best: 0, volume: 1, voices: false, reducedEffects: true, textSpeed: 22, controlMode: 'buttons' });
    let text = '';
    const settings = { best: 4300, volume: 0.6, voices: false, reducedEffects: true, textSpeed: 22, controlMode: 'buttons' as const };
    expect(saveSettings(settings, { setItem: (_key, value) => { text = value; } })).toBe(true);
    expect(loadSettings({ getItem: () => text })).toEqual(settings);
  });
});

describe('dialogue', () => {
  it('does not immediately repeat even with an adversarial random source', () => {
    const dialogue = new DialoguePool(() => 0);
    for (let i = 0; i < 10; i++) {
      expect(dialogue.nextResident()).toBe(RESIDENT_LINES[0]);
      expect(dialogue.nextResident()).toBe(RESIDENT_LINES[1]);
      expect(dialogue.nextDispatcher()).toBe(DISPATCHER_LINES[0]);
      expect(dialogue.nextDispatcher()).toBe(DISPATCHER_LINES[1]);
    }
    const first = dialogue.nextResident(true);
    const second = dialogue.nextResident(true);
    expect(second).not.toBe(first);
    expect(RESIDENT_LINES.slice(0, 2)).toContain(second);
  });
});

describe('manifest validation', () => {
  it('handles missing and malformed manifests without blocking the game', () => {
    expect(validateManifest(null).assets).toEqual([]);
    expect(validateManifest({ assets: [null, { id: 'bad', type: 'gif' }] }).assets).toEqual([]);
  });
  it('accepts pending assets and controlled frame sequences', () => {
    const asset = { id: 'repair_crew', type: 'frames', path: null, frames: ['/media/crew/01.webp'], width: 240, height: 320, durationMs: 5000 };
    expect(validateManifest({ version: 1, assets: [asset] }).assets[0]).toMatchObject(asset);
    expect(validateManifest({ assets: [{ ...asset, cues: {}, fps: 0 }] }).assets[0]).toMatchObject({ cues: [], fps: 12 });
  });
});
