import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/game/engine';
import { BALANCE } from '../src/game/config';
import { cells } from '../src/game/pieces';
import type { ActivePiece, Board } from '../src/game/types';

interface SimulationResult { pieces: number; lines: number; score: number; topout: boolean; maxCombo: number; protectedOutages: number }

function boardCost(board: Board, cleared: number): number {
  const heights: number[] = [];
  let holes = 0;
  for (let x = 0; x < BALANCE.columns; x++) {
    let seen = false;
    let height = 0;
    for (let y = 0; y < BALANCE.rows; y++) {
      if (board[y][x]) { if (!seen) height = BALANCE.rows - y;seen = true; }
      else if (seen) holes++;
    }
    heights.push(height);
  }
  const bumpiness = heights.slice(1).reduce((total, height, i) => total + Math.abs(height - heights[i]), 0);
  return heights.reduce((total, height) => total + height, 0) * .51 + holes * .9 + bumpiness * .18 - cleared * .76;
}

/** A deterministic single-piece placement planner; it does not manufacture clears. */
function choosePlacement(g: GameEngine): ActivePiece | null {
  if (!g.active) return null;
  let best: ActivePiece | null = null;
  let cost = Infinity;
  for (let rotation = 0; rotation < 4; rotation++) for (let x = -2; x < BALANCE.columns; x++) {
    let candidate: ActivePiece = { type: g.active.type, rotation, x, y: g.active.y };
    if (!g.fits(candidate)) continue;
    while (g.fits({ ...candidate, y: candidate.y + 1 })) candidate = { ...candidate, y: candidate.y + 1 };
    const occupied = cells(candidate);
    if (occupied.some(cell => cell.y < 0)) continue;
    const board = g.board.map(row => [...row]);
    for (const cell of occupied) board[cell.y][cell.x] = 1;
    const kept = board.filter(row => !row.every(Boolean));
    const cleared = BALANCE.rows - kept.length;
    while (kept.length < BALANCE.rows) kept.unshift(Array<number>(BALANCE.columns).fill(0));
    const score = boardCost(kept, cleared);
    if (score < cost) { cost = score;best = candidate; }
  }
  return best;
}

function run(seed: number, hazards: boolean, limit = 200): SimulationResult {
  const g = new GameEngine(seed);
  let pieces = 0, protectedOutages = 0;
  g.drainEvents();
  for (; pieces < limit && !g.gameOver; pieces++) {
    if (hazards) {
      if (pieces % 23 === 0) protectedOutages += Number(g.beginColumnOutage([pieces % 9, pieces % 9 + 1]).protected);
      if (pieces % 23 === 6) g.endColumnOutage();
      if (pieces % 31 === 9) g.armNextSwap();
      if (pieces % 47 === 25) g.queueGarbage((pieces + seed) % 10);
      g.update(475, pieces % 29 < 4 ? 2 : 1);
    }
    const placement = choosePlacement(g);
    if (!placement) { g.hardDrop(); break; }
    // This selects a reachable vertical placement, then uses the real lock/clear/
    // spawn pipeline and scores the actual distance rather than synthetic points.
    g.active = { ...placement, y: g.active!.y };
    expect(g.fits(g.active)).toBe(true);
    g.hardDrop();
    const events = g.drainEvents();
    expect(events.filter(e => e.type === 'lock').length).toBeLessThanOrEqual(1);
    expect(g.board).toHaveLength(24);
    expect(g.board.every(row => row.length === 10 && row.every(value => Number.isInteger(value) && value >= 0 && value <= 9))).toBe(true);
    expect(Number.isFinite(g.score) && Number.isInteger(g.score) && g.score >= 0).toBe(true);
    expect(g.comboMultiplier).toBeLessThanOrEqual(BALANCE.maximumComboMultiplier);
    expect(g.level).toBe(Math.floor(g.lines / 10) + 1);
    if (g.active) expect(g.fits(g.active)).toBe(true);
  }
  return { pieces, lines: g.lines, score: g.score, topout: g.gameOver, maxCombo: g.maxCombo, protectedOutages };
}

describe('seeded automatic playthroughs', () => {
  it('plays 24 baseline/eventful games through actual placements without state corruption', async () => {
    const baseline: SimulationResult[] = [];
    const eventful: SimulationResult[] = [];
    for (let seed = 1; seed <= 12; seed++) {
      baseline.push(run(seed, false));eventful.push(run(seed, true));
      // Let the runner receive worker messages during a CPU-heavy simulation.
      await new Promise<void>(resolve=>setTimeout(resolve,0));
    }
    const total = (games: SimulationResult[], key: 'pieces' | 'lines') => games.reduce((value, game) => value + game[key], 0);
    expect(total(baseline, 'pieces')).toBeGreaterThan(1200);
    expect(total(eventful, 'pieces')).toBeGreaterThan(1000);
    expect(total(baseline, 'lines')).toBeGreaterThan(100);
    expect(total(eventful, 'lines')).toBeGreaterThan(50);
    console.info('Simulation summary', JSON.stringify({
      seeds: 12, games: 24,
      baseline: { pieces: total(baseline, 'pieces'), lines: total(baseline, 'lines'), topouts: baseline.filter(game => game.topout).length },
      eventful: { pieces: total(eventful, 'pieces'), lines: total(eventful, 'lines'), topouts: eventful.filter(game => game.topout).length },
    }));
  }, 120_000);

  it('reproduces outcomes from a fixed seed including event decisions', () => {
    expect(run(804, true, 90)).toEqual(run(804, true, 90));
  }, 10_000);
});
