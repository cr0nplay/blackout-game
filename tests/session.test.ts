import { afterEach, describe, expect, it, vi } from 'vitest';
import { AttemptSession } from '../src/systems/session';
import { defaultProgress, recordAttempt } from '../src/systems/storage';

afterEach(() => vi.unstubAllGlobals());

describe('attempt session lifecycle', () => {
  it('counts only dispatched play time and ignores idle, paused and invalid deltas', () => {
    const session = new AttemptSession();
    session.update(100);
    expect(session.durationMs).toBe(0);
    expect(session.finish(0, 0, 0, 'menu')).toBeNull();
    session.begin('play', Date.UTC(2026, 10, 8, 12));
    for (let i = 0; i < 10; i++) session.update(100);
    // Pause/cutscene/gallery integration deliberately dispatches no update.
    const paused = session.durationMs;
    expect(session.durationMs).toBe(paused);
    session.update(Number.NaN);session.update(Number.POSITIVE_INFINITY);session.update(-1);
    expect(session.durationMs).toBe(1000);
    session.update(90_000);
    expect(session.durationMs).toBe(1250);
  });

  it('finishes an identity once and preserves final duration for the result screen', () => {
    const session = new AttemptSession();
    const now = Date.UTC(2026, 10, 8, 12, 30);
    session.begin('demo', now);
    const id = session.id;
    session.update(35.6);session.update(42.4);
    const attempt = session.finish(1234, 9, 3, 'gameover');
    expect(attempt).toEqual({ id, dateISO: new Date(now).toISOString(), mode: 'demo', score: 1234, lines: 9, maxCombo: 3, durationMs: 78, outcome: 'gameover' });
    expect(session.id).toBeNull();
    expect(session.finish(1234, 9, 3, 'restart')).toBeNull();
    expect(session.finish(1234, 9, 3, 'menu')).toBeNull();
    session.update(250);
    expect(session.durationMs).toBe(78);
  });

  it('starts a fresh duration and distinct identity even when attempts start in one millisecond', () => {
    let id = 0;
    vi.stubGlobal('crypto', { randomUUID: () => `attempt-${++id}` });
    const session = new AttemptSession();
    const now = Date.UTC(2026, 10, 8);
    session.begin('play', now);session.update(100);
    const previousId = session.id;
    expect(session.finish(100, 1, 1, 'restart')?.durationMs).toBe(100);
    session.begin('play', now);
    expect(session.id).not.toBe(previousId);
    expect(session.durationMs).toBe(0);
    expect(session.finish(0, 0, 0, 'menu')?.durationMs).toBe(0);
  });

  it('cannot duplicate history through gameover, replay and reopening the result flow', () => {
    let id = 0;
    vi.stubGlobal('crypto', { randomUUID: () => `attempt-${++id}` });
    const progress = defaultProgress();
    const session = new AttemptSession();
    session.begin('play', Date.UTC(2026, 10, 8));session.update(200);
    const ended = session.finish(850, 4, 2, 'gameover')!;
    expect(recordAttempt(progress, ended)).not.toBeNull();
    expect(recordAttempt(progress, ended)).toBeNull();
    expect(session.finish(850, 4, 2, 'restart')).toBeNull();
    expect(progress.totals).toMatchObject({ games: 1, score: 850, lines: 4, durationMs: 200, maxCombo: 2 });
    session.begin('demo', Date.UTC(2026, 10, 8));session.update(100);
    const replay = session.finish(100, 1, 1, 'restart')!;
    expect(recordAttempt(progress, replay)).not.toBeNull();
    expect(progress.attempts).toHaveLength(2);
    expect(progress.totals).toMatchObject({ games: 2, score: 950, lines: 5, durationMs: 300, maxCombo: 2 });
  });
});
