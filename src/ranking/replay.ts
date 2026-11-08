import { GameEngine, type GameEngineSnapshot } from '../game/engine';
import { EventDirector, type EventDirectorSnapshot } from '../systems/events';

/** A session is bound to this exact scoring and event implementation. */
export const RULES_VERSION = 'blackout-2.1-replay-2';
/** Finish sessions created before the placement fix with their original rules. */
export const PREVIOUS_RULES_VERSION = 'blackout-2.1-replay-1';
export function isSupportedRulesVersion(version: string): boolean {
  return version === RULES_VERSION || version === PREVIOUS_RULES_VERSION;
}

function replayEngine(seed: number, rulesVersion: string): GameEngine {
  if (!isSupportedRulesVersion(rulesVersion)) throw new ReplayError('invalid_checkpoint');
  return rulesVersion === PREVIOUS_RULES_VERSION
    ? new GameEngine(seed, { lockDelayMs: 450, maxLockResets: 15, softDropLocks: false })
    : new GameEngine(seed);
}
/** A small bounded request fits verification into separate Free-plan invocations. */
export const REPLAY_CHUNK_SIZE = 250;
export const REPLAY_LIMITS = {
  operations: 500_000,
  durationMs: 2 * 60 * 60 * 1000,
  tickMs: 100,
  actionsPerSecond: 100,
  actionBurst: 64,
} as const;

export type ReplayAction = 'left' | 'right' | 'rotate' | 'soft' | 'hard' | 'dismissCrew';
export interface ReplayResult { score: number; lines: number; maxCombo: number; durationMs: number }
/** Persist this object server-side. Never deserialize it from a player's body. */
export interface ReplayCheckpoint {
  rulesVersion: string; seed: number; engine: GameEngineSnapshot; director: EventDirectorSnapshot;
  elapsedMs: number; tokens: number; operationCount: number;
}
const ACTION_CODES: Readonly<Record<ReplayAction, number>> = {
  left: -1, right: -2, rotate: -3, soft: -4, hard: -5, dismissCrew: -6,
};

export class ReplayError extends Error {
  constructor(public readonly code: 'invalid_seed' | 'invalid_tape' | 'invalid_checkpoint' | 'too_complex' | 'too_long' | 'too_fast' | 'after_gameover' | 'unfinished' | 'final_required' | 'result_mismatch') {
    super(code); this.name = 'ReplayError';
  }
}

/**
 * Positive numbers are actual simulation-frame milliseconds; negative numbers
 * are input events. No UI, audio, animation, pause, or gallery time is recorded.
 * A bounded recording never interrupts the local game when its online limit is
 * reached. The caller must stop offering that run for online submission.
 */
export class ReplayRecorder {
  private tape: number[] = [];
  private elapsed = 0;
  valid = true;

  tick(dt: number): void {
    if (!Number.isFinite(dt) || dt <= 0 || dt > REPLAY_LIMITS.tickMs) { this.valid = false; return; }
    this.elapsed += dt;
    if (this.elapsed > REPLAY_LIMITS.durationMs) this.valid = false;
    this.append(dt);
  }

  action(action: ReplayAction): void { this.append(ACTION_CODES[action]); }

  private append(operation: number): void {
    if (!this.valid) return;
    if (this.tape.length >= REPLAY_LIMITS.operations) { this.valid = false; return; }
    this.tape.push(operation);
  }

  snapshot(): number[] { return this.tape.slice(); }
  get durationMs(): number { return this.elapsed; }
}

/** These are the gameplay effects also applied by the browser's event UI. */
function applyDirectorEvents(engine: GameEngine, director: EventDirector): void {
  for (const event of director.drainEvents()) {
    if (engine.gameOver) continue;
    if (event.type === 'begin' && event.kind === 'scheduled') engine.beginColumnOutage(director.current?.columns ?? []);
    if (event.type === 'begin' && event.kind === 'forecast') engine.armNextSwap();
    if (event.type === 'garbage') engine.queueGarbage();
    if (event.type === 'end' && event.kind === 'scheduled') engine.endColumnOutage();
    if (event.type === 'end' && event.kind === 'forecast') engine.cancelNextSwap();
  }
}

function resolveEngineEvents(engine: GameEngine, director: EventDirector): void {
  for (const event of engine.drainEvents()) if (event.type === 'nextChanged') director.resolveForecast();
  applyDirectorEvents(engine, director);
}

function assertSeed(seed: number): void {
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff) throw new ReplayError('invalid_seed');
}

function validateTape(tape: unknown, elapsed: number, tokens: number, operationCount: number, maximum: number) {
  if (!Array.isArray(tape) || !tape.length) throw new ReplayError('invalid_tape');
  if (tape.length > maximum || operationCount + tape.length > REPLAY_LIMITS.operations) throw new ReplayError('too_complex');
  for (const operation of tape) {
    if (typeof operation !== 'number' || !Number.isFinite(operation)) throw new ReplayError('invalid_tape');
    if (operation > 0) {
      if (operation > REPLAY_LIMITS.tickMs) throw new ReplayError('invalid_tape');
      elapsed += operation;
      if (elapsed > REPLAY_LIMITS.durationMs) throw new ReplayError('too_long');
      tokens = Math.min(REPLAY_LIMITS.actionBurst, tokens + operation / 1000 * REPLAY_LIMITS.actionsPerSecond);
    } else {
      if (!Number.isInteger(operation) || operation > -1 || operation < -6) throw new ReplayError('invalid_tape');
      if (tokens < 1) throw new ReplayError('too_fast');
      tokens--;
    }
  }
  return { tape: tape as number[], elapsedMs: elapsed, tokens, operationCount: operationCount + tape.length };
}

function simulate(engine: GameEngine, director: EventDirector, tape: readonly number[]): void {
  for (const operation of tape) {
    if (engine.gameOver) throw new ReplayError('after_gameover');
    if (operation > 0) {
      director.update(operation, !engine.hasPendingGarbage);
      applyDirectorEvents(engine, director);
      engine.update(operation, director.speedMultiplier);
    } else {
      switch (operation) {
        case -1: engine.move(-1); break;
        case -2: engine.move(1); break;
        case -3: engine.rotate(); break;
        case -4: engine.softDrop(); break;
        case -5: engine.hardDrop(); break;
        case -6:
          if (!director.dismissCrew()) throw new ReplayError('invalid_tape');
          applyDirectorEvents(engine, director); break;
      }
    }
    resolveEngineEvents(engine, director);
  }
}

function completedResult(engine: GameEngine, elapsedMs: number, claimed?: ReplayResult): ReplayResult {
  if (!engine.gameOver) throw new ReplayError('unfinished');
  const result: ReplayResult = { score: engine.score, lines: engine.lines, maxCombo: engine.maxCombo, durationMs: elapsedMs };
  if (claimed && (
    !Number.isSafeInteger(claimed.score) || !Number.isSafeInteger(claimed.lines) || !Number.isSafeInteger(claimed.maxCombo)
    || !Number.isFinite(claimed.durationMs) || claimed.durationMs < 0
    || claimed.score !== result.score || claimed.lines !== result.lines || claimed.maxCombo !== result.maxCombo
    || Math.abs(claimed.durationMs - result.durationMs) > 0.01
  )) throw new ReplayError('result_mismatch');
  return result;
}

export function createReplayCheckpoint(seed: number, rulesVersion: string = RULES_VERSION): ReplayCheckpoint {
  assertSeed(seed);
  const engine = replayEngine(seed, rulesVersion), director = new EventDirector(seed);
  engine.drainEvents();
  return {
    rulesVersion, seed, engine: engine.snapshot(), director: director.snapshot(),
    elapsedMs: 0, tokens: REPLAY_LIMITS.actionBurst, operationCount: 0,
  };
}

/**
 * Incrementally replays a maximum of 250 operations from a server-owned state.
 * The HTTP layer must read the previous checkpoint from D1 and atomically save
 * this returned one with an expected sequence number. Client-supplied board/RNG/
 * checkpoint data must never reach this function. Reusing a checkpoint or racing
 * two chunks must be rejected by that database compare-and-swap.
 */
export function verifyReplayChunk(seed: number, checkpoint: ReplayCheckpoint, tape: unknown, final: boolean, claimed?: ReplayResult): { checkpoint: ReplayCheckpoint; result: ReplayResult | null } {
  assertSeed(seed);
  if (!checkpoint || !isSupportedRulesVersion(checkpoint.rulesVersion) || checkpoint.seed !== seed
    || checkpoint.engine.seed !== seed || !Number.isFinite(checkpoint.elapsedMs)
    || !Number.isFinite(checkpoint.tokens) || !Number.isSafeInteger(checkpoint.operationCount)) throw new ReplayError('invalid_checkpoint');
  if (checkpoint.engine.gameOver) throw new ReplayError('after_gameover');
  const validated = validateTape(tape, checkpoint.elapsedMs, checkpoint.tokens, checkpoint.operationCount, REPLAY_CHUNK_SIZE);
  const engine = replayEngine(seed, checkpoint.rulesVersion), director = new EventDirector(seed);
  engine.restore(checkpoint.engine); director.restore(checkpoint.director);
  simulate(engine, director, validated.tape);
  const result = final ? completedResult(engine, validated.elapsedMs, claimed) : null;
  if (!final && engine.gameOver) throw new ReplayError('final_required');
  return {
    checkpoint: {
      rulesVersion: checkpoint.rulesVersion, seed, engine: engine.snapshot(), director: director.snapshot(),
      elapsedMs: validated.elapsedMs, tokens: validated.tokens, operationCount: validated.operationCount,
    }, result,
  };
}

/**
 * Recomputes the complete board, bag, drops, score, combos, scheduled obstacles,
 * emergency speed, crew garbage and forecast swaps from the server's seed.
 * Claimed totals are compared only after a real simulated top-out. This rejects
 * forged numbers and illegal state changes; it cannot prove a human played or
 * prevent an automated player from producing a legal input sequence.
 *
 * The API must authenticate/rate-limit BEFORE calling this CPU-bound function,
 * cap its request body, and independently compare active time to session age.
 */
export function verifyReplay(seed: number, tape: unknown, claimed?: ReplayResult): ReplayResult {
  assertSeed(seed);
  const validated = validateTape(tape, 0, REPLAY_LIMITS.actionBurst, 0, REPLAY_LIMITS.operations);
  const engine = new GameEngine(seed);
  const director = new EventDirector(seed);
  engine.start('play', seed); engine.drainEvents();
  simulate(engine, director, validated.tape);
  return completedResult(engine, validated.elapsedMs, claimed);
}
