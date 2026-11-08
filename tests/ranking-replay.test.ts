import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/game/engine';
import { EventDirector } from '../src/systems/events';
import { seededRandom, SevenBag } from '../src/game/pieces';
import { createReplayCheckpoint, ReplayError, ReplayRecorder, REPLAY_CHUNK_SIZE, REPLAY_LIMITS, RULES_VERSION, PREVIOUS_RULES_VERSION, verifyReplay, verifyReplayChunk, type ReplayCheckpoint, type ReplayResult } from '../src/ranking/replay';

/** Independent browser-style driver: it never invokes verifier helpers. */
function completedRun(seed = 42, options: { natural?: boolean; dismiss?: boolean; dt?: number } = {}) {
  const engine = new GameEngine(seed), director = new EventDirector(seed), tape: number[] = [];
  const events = new Set<string>(); let durationMs = 0, frames = 0, dismissals = 0;
  engine.drainEvents();
  const directorEvents = () => {
    for (const event of director.drainEvents()) {
      events.add(`${event.type}:${event.kind}`);
      if (engine.gameOver) continue;
      if (event.type === 'begin' && event.kind === 'forecast') engine.armNextSwap();
      if (event.type === 'begin' && event.kind === 'scheduled') engine.beginColumnOutage(director.current?.columns ?? []);
      if (event.type === 'garbage') engine.queueGarbage();
      if (event.type === 'end' && event.kind === 'forecast') engine.cancelNextSwap();
      if (event.type === 'end' && event.kind === 'scheduled') engine.endColumnOutage();
    }
  };
  const engineEvents = () => {
    for (const event of engine.drainEvents()) {
      events.add(event.type);
      if (event.type === 'nextChanged') director.resolveForecast();
    }
    directorEvents();
  };
  while (!engine.gameOver && frames < 25_000) {
    const dt = options.dt ?? 100;
    frames++; tape.push(dt); durationMs += dt;
    director.update(dt, !engine.hasPendingGarbage); directorEvents();
    engine.update(dt, director.speedMultiplier); engineEvents();
    if (engine.gameOver) break;
    if (options.dismiss && director.canDismissCrew) {
      tape.push(-6); director.dismissCrew(); dismissals++; directorEvents();
    }
    if (!options.natural && frames % 5 === 0) {
      // Include unsuccessful moves, rotation, a soft drop, and scored hard drops.
      const operation = frames % 10 === 0 ? -1 : -2;
      tape.push(operation); engine.move(operation === -1 ? -1 : 1); engineEvents();
      tape.push(-3); engine.rotate(); engineEvents();
      tape.push(-4); engine.softDrop(); engineEvents();
      if (engine.gameOver) break;
      tape.push(-5); engine.hardDrop(); engineEvents();
    }
  }
  expect(engine.gameOver).toBe(true);
  return { tape, events, dismissals, result: { score: engine.score, lines: engine.lines, maxCombo: engine.maxCombo, durationMs } satisfies ReplayResult };
}

function rejects(seed: number, tape: unknown, code: ReplayError['code'], result?: ReplayResult) {
  try { verifyReplay(seed, tape, result); throw new Error('unexpected acceptance'); }
  catch (error) { expect(error).toBeInstanceOf(ReplayError); expect((error as ReplayError).code).toBe(code); }
}

describe('server replay verification', () => {
  it('recomputes scored movement, rotation and drops from a fresh seeded game', () => {
    const run = completedRun();
    expect(run.result.score).toBeGreaterThan(0);
    expect(verifyReplay(42, run.tape, run.result)).toEqual(run.result);
    expect(RULES_VERSION).toBe('blackout-2.1-replay-2');
  });

  it('replays natural scheduled obstacles, emergencies and crew garbage', () => {
    const run = completedRun(42, { natural: true });
    expect(run.events).toContain('begin:scheduled');
    expect(run.events).toContain('begin:emergency');
    expect(run.events).toContain('garbage:crew');
    expect(verifyReplay(42, run.tape, run.result)).toEqual(run.result);
  });

  it('replays a rare forecast and resolves it on the next actual spawn', () => {
    let found = false;
    for (let seed = 1; seed <= 16; seed++) {
      const run = completedRun(seed, { natural: true, dismiss: true });
      if (!run.events.has('nextChanged')) continue;
      expect(run.events).toContain('begin:forecast');
      expect(verifyReplay(seed, run.tape, run.result)).toEqual(run.result);
      found = true; break;
    }
    expect(found).toBe(true);
  });

  it('replays the once-per-game early crew dismissal and rejects an unavailable dismissal', () => {
    const run = completedRun(42, { natural: true, dismiss: true });
    expect(run.dismissals).toBe(1);
    expect(run.events).toContain('dismissed:crew');
    expect(verifyReplay(42, run.tape, run.result)).toEqual(run.result);
    rejects(42, [-6], 'invalid_tape');
  });

  it('rejects forged score, lines, combos and time rather than trusting totals', () => {
    const run = completedRun();
    for (const field of ['score', 'lines', 'maxCombo', 'durationMs'] as const) {
      rejects(42, run.tape, 'result_mismatch', { ...run.result, [field]: run.result[field] + 1 });
    }
    rejects(42, run.tape, 'result_mismatch', { ...run.result, score: Number.NaN });
  });

  it('requires a true top-out and forbids operations after it', () => {
    const run = completedRun();
    rejects(42, run.tape.slice(0, -1), 'unfinished');
    rejects(42, [...run.tape, 16], 'after_gameover');
    rejects(42, [100, -5], 'unfinished');
  });

  it('rejects malformed/nonfinite/unknown operations and non-server seeds', () => {
    for (const tape of [null, {}, [], ['100'], [NaN], [Infinity], [0], [-7], [-1.5], [101], [true]]) {
      rejects(42, tape, 'invalid_tape');
    }
    for (const seed of [-1, 0x100000000, 1.2, NaN]) rejects(seed, [16], 'invalid_seed');
  });

  it('bounds action rate, operation count and active duration before simulation', () => {
    rejects(42, Array(REPLAY_LIMITS.actionBurst + 1).fill(-1), 'too_fast');
    rejects(42, Array(REPLAY_LIMITS.operations + 1).fill(100), 'too_complex');
    rejects(42, Array(REPLAY_LIMITS.durationMs / 100 + 1).fill(100), 'too_long');
  });
});

function chunked(seed: number, tape: number[], claimed?: ReplayResult, size = REPLAY_CHUNK_SIZE) {
  let checkpoint = createReplayCheckpoint(seed), result: ReplayResult | null = null;
  for (let start = 0; start < tape.length; start += size) {
    const final = start + size >= tape.length;
    const response = verifyReplayChunk(seed, checkpoint, tape.slice(start, start + size), final, final ? claimed : undefined);
    checkpoint = JSON.parse(JSON.stringify(response.checkpoint)) as ReplayCheckpoint;
    result = response.result;
  }
  return { checkpoint, result };
}

describe('incremental server-owned replay checkpoints', () => {
  it('finishes replay-1 checkpoints with the original soft drop and 450ms resettable ground delay', () => {
    let checkpoint = createReplayCheckpoint(42, PREVIOUS_RULES_VERSION);
    checkpoint.engine.active = { type: 'O', rotation: 0, x: 4, y: 21 };
    const next = (tape: number[]) => {
      checkpoint = JSON.parse(JSON.stringify(verifyReplayChunk(42, checkpoint, tape, false).checkpoint));
      expect(checkpoint.rulesVersion).toBe(PREVIOUS_RULES_VERSION);
    };
    next([-4]);
    expect(checkpoint.engine.active?.y).toBe(22);
    expect(checkpoint.engine.score).toBe(1);
    expect(checkpoint.engine.board.flat().filter(Boolean)).toHaveLength(0);
    next([-4, 100, 100, 100, 100, 49]);
    expect(checkpoint.engine.lockElapsed).toBe(449);
    expect(checkpoint.engine.board.flat().filter(Boolean)).toHaveLength(0);
    next([-1, 100, 100, 100, 100, 49]);
    expect(checkpoint.engine.lockResets).toBe(1);
    expect(checkpoint.engine.lockElapsed).toBe(449);
    expect(checkpoint.engine.board.flat().filter(Boolean)).toHaveLength(0);
    next([1]);
    expect(checkpoint.engine.board.flat().filter(Boolean)).toHaveLength(4);
    expect(checkpoint.engine.score).toBe(1);

    const current = createReplayCheckpoint(42);
    current.engine.active = { type: 'O', rotation: 0, x: 4, y: 21 };
    expect(verifyReplayChunk(42, current, [-4], false).checkpoint.engine.board.flat().filter(Boolean)).toHaveLength(4);
    expect(() => createReplayCheckpoint(42, 'unknown')).toThrow('invalid_checkpoint');
  });

  it('matches a full replay across JSON round trips and arbitrary chunk boundaries', () => {
    for (const size of [1, 7, 250]) {
      const run = completedRun();
      const incremental = chunked(42, run.tape, run.result, size);
      expect(incremental.result).toEqual(verifyReplay(42, run.tape, run.result));
      expect(incremental.checkpoint.operationCount).toBe(run.tape.length);
      expect(incremental.checkpoint.engine.gameOver).toBe(true);
    }
  });

  it('preserves all natural event transitions, garbage RNG and fractional clocks', () => {
    const run = completedRun(42, { natural: true, dt: 16.6666666667 });
    expect(run.events).toContain('begin:emergency');
    expect(run.events).toContain('garbage:crew');
    expect(chunked(42, run.tape, run.result, 173).result).toEqual(verifyReplay(42, run.tape));
  });

  it('preserves forecast randomness and crew dismissal across checkpoints', () => {
    let found = false;
    for (let seed = 1; seed <= 16; seed++) {
      const run = completedRun(seed, { natural: true, dismiss: true });
      if (!run.events.has('nextChanged')) continue;
      expect(run.dismissals).toBe(1);
      expect(chunked(seed, run.tape, run.result, 137).result).toEqual(run.result);
      found = true; break;
    }
    expect(found).toBe(true);
  });

  it('does not mutate previous server state on success or failure', () => {
    const checkpoint = createReplayCheckpoint(42), before = JSON.stringify(checkpoint);
    verifyReplayChunk(42, checkpoint, [100, -1, -3], false);
    expect(JSON.stringify(checkpoint)).toBe(before);
    expect(() => verifyReplayChunk(42, checkpoint, [-6], false)).toThrow(ReplayError);
    expect(JSON.stringify(checkpoint)).toBe(before);
  });

  it('rejects forged final totals, unfinished finalization and an unmarked final chunk', () => {
    const run = completedRun();
    expect(() => chunked(42, run.tape, { ...run.result, score: run.result.score + 1 })).toThrow('result_mismatch');
    expect(() => verifyReplayChunk(42, createReplayCheckpoint(42), [100], true)).toThrow('unfinished');
    expect(run.tape.length).toBeLessThanOrEqual(REPLAY_CHUNK_SIZE);
    expect(() => verifyReplayChunk(42, createReplayCheckpoint(42), run.tape, false)).toThrow('final_required');
  });

  it('does not refill the action burst at a checkpoint boundary', () => {
    const first = verifyReplayChunk(42, createReplayCheckpoint(42), Array(64).fill(-1), false).checkpoint;
    expect(first.tokens).toBe(0);
    expect(() => verifyReplayChunk(42, first, [-1], false)).toThrow('too_fast');
    expect(verifyReplayChunk(42, first, [10, -1], false).checkpoint.tokens).toBe(0);
  });

  it('enforces cumulative duration and operation budgets across persisted chunks', () => {
    const checkpoint = createReplayCheckpoint(42);
    checkpoint.operationCount = REPLAY_LIMITS.operations;
    expect(() => verifyReplayChunk(42, checkpoint, [16], false)).toThrow('too_complex');
    checkpoint.operationCount = 1; checkpoint.elapsedMs = REPLAY_LIMITS.durationMs;
    expect(() => verifyReplayChunk(42, checkpoint, [16], false)).toThrow('too_long');
    expect(() => verifyReplayChunk(42, createReplayCheckpoint(42), Array(251).fill(16), false)).toThrow('too_complex');
  });

  it('rejects wrong seed/rules and any request after accepted game over', () => {
    expect(() => verifyReplayChunk(43, createReplayCheckpoint(42), [16], false)).toThrow('invalid_checkpoint');
    const checkpoint = createReplayCheckpoint(42); checkpoint.rulesVersion = 'old';
    expect(() => verifyReplayChunk(42, checkpoint, [16], false)).toThrow('invalid_checkpoint');
    const run = completedRun(), completed = chunked(42, run.tape, run.result).checkpoint;
    expect(() => verifyReplayChunk(42, completed, [16], true)).toThrow('after_gameover');
  });
});

describe('additive deterministic state snapshots', () => {
  it('preserves the original unbounded RNG state and remaining bag after JSON serialization', () => {
    const random = seededRandom(42); let state = 42;
    for (let i = 0; i < 10_000; i++) {
      // Original generator, intentionally no uint32 reduction of closure state.
      state += 0x6D2B79F5; let t = state;
      t = Math.imul(t ^ t >>> 15, t | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61);
      expect(random()).toBe(((t ^ t >>> 14) >>> 0) / 4294967296);
    }
    const bag = new SevenBag(random); bag.take(); bag.take();
    const cloneRandom = seededRandom(0); cloneRandom.restore(JSON.parse(JSON.stringify(random.snapshot())));
    const clone = new SevenBag(cloneRandom); clone.restore(JSON.parse(JSON.stringify(bag.snapshot())));
    for (let i = 0; i < 100; i++) expect(clone.take()).toBe(bag.take());
  });

  it('restores engine timers, pending events, garbage, preview and future bag draws exactly', () => {
    const engine = new GameEngine(42);
    engine.move(-1); engine.rotate(); engine.update(333); engine.queueGarbage();
    engine.armNextSwap(); engine.beginColumnOutage([1, 2]);
    const copy = new GameEngine(1); copy.restore(JSON.parse(JSON.stringify(engine.snapshot())));
    expect(copy.snapshot()).toEqual(engine.snapshot());
    const detached = copy.snapshot(); detached.board[23][0] = 99; detached.next.length = 0;
    expect(copy.snapshot()).toEqual(engine.snapshot());
    for (let i = 0; i < 15; i++) {
      for (const instance of [engine, copy]) {
        instance.update(101); instance.rotate(); instance.move(i % 2 ? -1 : 1); instance.hardDrop();
      }
      expect(copy.snapshot()).toEqual(engine.snapshot());
    }
  });

  it('restores director warning, return timers, deadlines, pending events and RNG exactly', () => {
    const director = new EventDirector(42);
    director.force('crew'); director.update(200);
    const clone = new EventDirector(1); clone.restore(JSON.parse(JSON.stringify(director.snapshot())));
    for (let i = 0; i < 2000; i++) {
      director.update(100); clone.update(100);
      expect(clone.snapshot()).toEqual(director.snapshot());
      expect(clone.drainEvents()).toEqual(director.drainEvents());
    }
  });
});

describe('bounded client replay recorder', () => {
  it('records exact simulation time and inputs without exposing its mutable tape', () => {
    const recorder = new ReplayRecorder();
    recorder.tick(16.6666666667); recorder.action('left'); recorder.action('dismissCrew'); recorder.tick(10);
    expect(recorder.snapshot()).toEqual([16.6666666667, -1, -6, 10]);
    expect(recorder.durationMs).toBe(26.6666666667);
    recorder.snapshot().push(-5);
    expect(recorder.snapshot()).toHaveLength(4);
    expect(recorder.valid).toBe(true);
  });

  it('stops recording invalid frames and oversized runs without throwing into the game', () => {
    for (const dt of [0, -1, Infinity, 101]) {
      const recorder = new ReplayRecorder(); recorder.tick(dt); recorder.action('hard');
      expect(recorder.valid).toBe(false); expect(recorder.snapshot()).toEqual([]);
    }
    const recorder = new ReplayRecorder();
    for (let i = 0; i <= REPLAY_LIMITS.operations; i++) recorder.action('left');
    expect(recorder.valid).toBe(false);
    expect(recorder.snapshot()).toHaveLength(REPLAY_LIMITS.operations);
  });
});
