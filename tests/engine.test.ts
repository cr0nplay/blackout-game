import { describe, expect, it } from 'vitest';
import { GameEngine } from '../src/game/engine';
import { BALANCE, EVENT_BALANCE, gravityInterval } from '../src/game/config';
import { cells, matrix, PIECE_TYPES, seededRandom, SevenBag } from '../src/game/pieces';
import type { ActivePiece } from '../src/game/types';

function game(): GameEngine { const g = new GameEngine(42); g.drainEvents(); return g; }
function occupied(g: GameEngine): number { return g.board.flat().filter(Boolean).length; }

describe('seven-bag and pieces', () => {
  it('each consecutive bag contains all seven exactly once', () => {
    const bag = new SevenBag(seededRandom(87));
    for (let i = 0; i < 30; i++) expect(Array.from({ length: 7 }, () => bag.take()).sort()).toEqual([...PIECE_TYPES].sort());
  });
  it('seed reproduces the whole sequence', () => {
    const a = new SevenBag(seededRandom(74)), b = new SevenBag(seededRandom(74));
    expect(Array.from({ length: 100 }, () => a.take())).toEqual(Array.from({ length: 100 }, () => b.take()));
  });
  it('all seven tetrominoes have four cells in every rotation', () => {
    for (const type of PIECE_TYPES) for (let r = 0; r < 4; r++) expect(matrix(type, r).flat().filter(Boolean)).toHaveLength(4);
  });
});

describe('collisions, movement and SRS', () => {
  it('rejects both walls, the floor, stacked blocks and the hidden ceiling', () => {
    const g = game();
    const p: ActivePiece = { type: 'O', rotation: 0, x: 4, y: 5 };
    expect(g.fits(p)).toBe(true);
    expect(g.fits({ ...p, x: -1 })).toBe(false);
    expect(g.fits({ ...p, x: 9 })).toBe(false);
    expect(g.fits({ ...p, y: 23 })).toBe(false);
    expect(g.fits({ ...p, y: -3 })).toBe(false);
    g.board[5][4] = 8;
    expect(g.fits(p)).toBe(false);
  });
  it('moves up to a wall and does not enter it', () => {
    const g = game(); g.active = { type: 'O', rotation: 0, x: 4, y: 0 };
    for (let i = 0; i < 20; i++) g.move(-1);
    expect(g.active.x).toBe(0); expect(g.move(-1)).toBe(false);
    for (let i = 0; i < 20; i++) g.move(1);
    expect(g.active.x).toBe(8); expect(g.move(1)).toBe(false);
  });
  it('kicks a T away from the right wall', () => {
    const g = game(); g.active = { type: 'T', rotation: 3, x: 8, y: 6 };
    expect(g.fits(g.active)).toBe(true);
    expect(g.rotate()).toBe(true);
    expect(g.active.rotation).toBe(0); expect(g.active.x).toBe(7);
    expect(g.fits(g.active)).toBe(true);
  });
  it('uses the I-specific two-cell kick at the left wall', () => {
    const g = game(); g.active = { type: 'I', rotation: 1, x: -2, y: 6 };
    expect(g.fits(g.active)).toBe(true);
    expect(g.rotate()).toBe(true);
    expect(g.active.rotation).toBe(2); expect(g.active.x).toBe(0);
  });
  it('rotates at the floor using an upward kick', () => {
    const g = game(); g.active = { type: 'T', rotation: 0, x: 4, y: 22 };
    expect(g.rotate()).toBe(true);
    expect(g.active.y).toBeLessThan(22); expect(g.fits(g.active)).toBe(true);
  });
  it('rejects rotation when all kick positions are blocked and preserves position', () => {
    const g = game(); g.active = { type: 'T', rotation: 0, x: 4, y: 6 };
    for (let y = 2; y < 13; y++) g.board[y].fill(8);
    for (const c of g.activeCells()) g.board[c.y][c.x] = 0;
    const previous = { ...g.active };
    expect(g.rotate()).toBe(false); expect(g.active).toEqual(previous);
    expect(g.move(-1)).toBe(false);
  });
  it('ghost lands at the exact hard-drop position', () => {
    const g = game(); g.active = { type: 'O', rotation: 0, x: 4, y: 2 };
    g.board[22][4] = 8;
    const ghost = g.ghostCells();
    expect(Math.max(...ghost.map(c => c.y))).toBe(21);
    g.hardDrop();
    expect(ghost.every(({ x, y }) => !!g.board[y][x])).toBe(true);
  });
});

describe('falling, scoring and clearing', () => {
  it('falls automatically without earning drop points', () => {
    const g = game(); const startY = g.active!.y;
    g.update(gravityInterval(1));
    expect(g.active!.y).toBe(startY + 1); expect(g.score).toBe(0);
  });
  it('soft drop earns one point only for a traversed cell', () => {
    const g = game(); g.active = { type: 'O', rotation: 0, x: 4, y: 20 };
    expect(g.softDrop()).toBe(true); expect(g.score).toBe(1);
    expect(g.softDrop()).toBe(true); expect(g.score).toBe(2);
    expect(occupied(g)).toBe(4);
    expect(g.drainEvents().filter(e => e.type === 'lock')).toHaveLength(1);
  });
  it('Down fixes a supported piece immediately and later inputs only change the next piece', () => {
    const g = game(); g.active = { type: 'T', rotation: 0, x: 4, y: 22 };
    expect(g.softDrop()).toBe(true); expect(g.score).toBe(0);
    const placed = g.board.map(row => [...row]);
    expect(occupied(g)).toBe(4);
    g.move(1); g.rotate(); g.move(-1);
    expect(g.board).toEqual(placed);
  });
  it('hard drop earns two points per traversed cell and spawns once', () => {
    const g = game(); g.active = { type: 'O', rotation: 0, x: 4, y: 20 };
    const next = g.next[0]; g.hardDrop();
    expect(g.score).toBe(4); expect(occupied(g)).toBe(4); expect(g.active!.type).toBe(next);
    const events = g.drainEvents();
    expect(events.map(e => e.type)).toEqual(['lock', 'spawn']);
  });
  it('clears two rows simultaneously and preserves the order of remaining rows', () => {
    const g = game(); g.active = { type: 'O', rotation: 0, x: 4, y: 22 };
    for (const y of [22, 23]) g.board[y] = Array.from({ length: 10 }, (_, x) => x === 4 || x === 5 ? 0 : 8);
    g.board[20][1] = 2; g.board[21][2] = 3;
    g.hardDrop();
    expect(g.lines).toBe(2); expect(g.score).toBe(350);
    expect(g.board[22][1]).toBe(2); expect(g.board[23][2]).toBe(3);
    expect(occupied(g)).toBe(2); expect(g.board).toHaveLength(24);
    expect(g.drainEvents()[0]).toMatchObject({ type: 'lock', cleared: 2, rows: [22, 23] });
  });
  it('four-row fixture awards 1000 plus exact hard-drop distance', () => {
    const g = game(); g.prepareTetris(); g.hardDrop();
    expect(g.lines).toBe(4); expect(g.score).toBe(1040); expect(occupied(g)).toBe(0);
    expect(g.drainEvents().filter(e => e.type === 'lock')).toHaveLength(1);
  });
  it('scores at the old level before increasing level every ten rows', () => {
    const g = game(); g.lines = 9;
    g.active = { type: 'I', rotation: 0, x: 3, y: 22 };
    g.board[23] = Array.from({ length: 10 }, (_, x) => x >= 3 && x <= 6 ? 0 : 8);
    g.hardDrop();
    expect(g.lines).toBe(10); expect(g.level).toBe(2); expect(g.score).toBe(100);
    expect(gravityInterval(2)).toBeLessThan(gravityInterval(1));
    expect(gravityInterval(100)).toBe(BALANCE.minimumGravityMs);
  });
  it('waits for lock delay then fixes the piece', () => {
    const g = game(); g.active = { type: 'O', rotation: 0, x: 4, y: 22 };
    g.update(BALANCE.lockDelayMs - 1); expect(occupied(g)).toBe(0);
    g.update(1); expect(occupied(g)).toBe(4);
    expect(g.drainEvents().filter(e => e.type === 'lock')).toHaveLength(1);
  });
  it('fixes a grounded piece on time despite repeated side movements', () => {
    const g = game(); g.active = { type: 'T', rotation: 0, x: 4, y: 22 };
    for (let i = 0; i < 5; i++) { g.update(40); g.move(i % 2 ? -1 : 1); }
    expect(occupied(g)).toBe(0);
    g.update(BALANCE.lockDelayMs - 200);
    expect(g.drainEvents().filter(e => e.type === 'lock')).toHaveLength(1);
  });
});

describe('combination rewards and bounded successful series', () => {
  function clear(g: GameEngine, count: 1 | 2 | 3 | 4) {
    g.prepareClear(count); g.hardDrop();
    const event = g.drainEvents().find(e => e.type === 'lock');
    if (!event || event.type !== 'lock') throw new Error('Expected a real placement');
    return event;
  }

  it.each([1, 2, 3, 4] as const)('awards a %i-row combination at the current level with exact distance points', count => {
    const g = game();g.level = 3;g.lines = 20;
    const event = clear(g, count);
    expect(event.lineScore).toBe(BALANCE.lineScores[count] * 3);
    expect(event.comboBonus).toBe(0);expect(event.significantBonus).toBe(0);
    expect(g.score).toBe(event.lineScore + 40);
    expect(g.lines).toBe(20 + count);expect(g.combo).toBe(1);expect(g.maxCombo).toBe(1);
    expect(occupied(g)).toBe(4 - count);
  });

  it('counts only consecutive clearing placements and keeps a maximum across a break', () => {
    const g = game();
    expect(clear(g, 1)).toMatchObject({ combo: 1, comboBonus: 0 });
    expect(clear(g, 2)).toMatchObject({ combo: 2, comboBonus: 53 });
    expect(clear(g, 3)).toMatchObject({ combo: 3, comboBonus: 195 });
    expect(g.maxCombo).toBe(3);
    g.hardDrop();
    expect(g.drainEvents().find(e => e.type === 'lock')).toMatchObject({ cleared: 0, combo: 0, comboBonus: 0, significantBonus: 0 });
    expect(g.maxCombo).toBe(3);
    expect(clear(g, 1)).toMatchObject({ combo: 1, maxCombo: 3, comboBonus: 0 });
  });

  it('caps the combo multiplier even after a long run', () => {
    const g = game();
    for (let i = 0; i < 18; i++) {
      const event = clear(g, 1);
      expect(event.combo).toBe(i + 1);
      expect(event.comboBonus).toBeLessThanOrEqual(Math.round(event.lineScore * .75));
      if (i >= 5) expect(event.comboBonus).toBe(Math.round(event.lineScore * .75));
      expect(g.comboMultiplier).toBeLessThanOrEqual(1.75);
    }
    expect(g.maxCombo).toBe(18);
  });

  it('rewards back-to-back four-row clears without growing an unlimited multiplier', () => {
    const g = game();
    expect(clear(g, 4)).toMatchObject({ backToBack: 1, significantBonus: 0, comboBonus: 0 });
    expect(clear(g, 4)).toMatchObject({ backToBack: 2, significantBonus: 250, comboBonus: 150 });
    g.hardDrop();g.drainEvents();
    expect(g.combo).toBe(0);expect(g.backToBack).toBe(2);
    expect(clear(g, 4)).toMatchObject({ backToBack: 3, significantBonus: 250, comboBonus: 0 });
    expect(clear(g, 2)).toMatchObject({ backToBack: 0, significantBonus: 0 });
    expect(clear(g, 4)).toMatchObject({ backToBack: 1, significantBonus: 0 });
  });

  it('resets all series, temporary obstacles and the false preview for a new game', () => {
    const g = game();clear(g, 4);clear(g, 4);
    g.beginColumnOutage([1, 2]);g.armNextSwap();
    g.start('play');
    expect(g.combo).toBe(0);expect(g.maxCombo).toBe(0);expect(g.backToBack).toBe(0);
    expect(g.outageColumns).toEqual([]);expect(g.outageCellCount).toBe(0);
    expect(g.previewDeceived).toBe(false);expect(g.nextPreview).toBe(g.next[0]);
  });

  it('makes emergency gravity stronger, clamps the fastest cadence, and leaves lock delay intact', () => {
    const normal = game(), fast = game();
    normal.update(475);fast.update(475, 2);
    expect(normal.active!.y).toBe(-1);expect(fast.active!.y).toBe(0);
    const late = game();late.level = 100;
    late.update(EVENT_BALANCE.emergency.minimumGravityMs - 1, 2);expect(late.active!.y).toBe(-1);
    late.update(1, 2);expect(late.active!.y).toBe(0);
    late.active = { type: 'O', rotation: 0, x: 0, y: 22 };
    late.update(BALANCE.lockDelayMs - 1, 2);expect(occupied(late)).toBe(0);
    late.update(1, 2);expect(occupied(late)).toBe(4);
  });
});

describe('temporary column outage hazards', () => {
  it('adds solid obstacles only in the bottom three rows and changes the landing position', () => {
    const g = game();g.active = { type: 'O', rotation: 0, x: 4, y: 3 };
    const before = g.ghostCells();
    expect(g.beginColumnOutage([4, 5])).toEqual({ added: 6, protected: false });
    expect(g.outageColumns).toEqual([4, 5]);expect(g.outageCellCount).toBe(6);
    expect(g.board.slice(0, 21).flat().some(Boolean)).toBe(false);
    expect(Math.max(...g.ghostCells().map(cell => cell.y))).toBe(Math.max(...before.map(cell => cell.y)) - 3);
    expect(g.fits(g.active!)).toBe(true);expect(g.gameOver).toBe(false);
    g.endColumnOutage();expect(g.ghostCells()).toEqual(before);expect(g.outageCellCount).toBe(0);
  });

  it('preserves original blocks and at least two gaps instead of completing rows by itself', () => {
    const g = game();
    for (let y = 21; y <= 23; y++) g.board[y] = [8, 8, 8, 8, 0, 0, 0, 0, 8, 8];
    g.board[21][4] = 7;
    const previous = g.board.map(row => [...row]);
    expect(g.beginColumnOutage([4, 5]).added).toBe(5);
    for (let y = 21; y < 24; y++) {
      expect(g.board[y].filter(value => !value).length).toBeGreaterThanOrEqual(2);
      expect(g.board[y].every(Boolean)).toBe(false);
    }
    g.endColumnOutage();expect(g.board).toEqual(previous);expect(g.lines).toBe(0);expect(g.score).toBe(0);
  });

  it('does not overwrite or catch the moving piece when it is already near the floor', () => {
    const g = game();g.active = { type: 'O', rotation: 0, x: 4, y: 20 };
    const active = { ...g.active };
    expect(g.beginColumnOutage([4, 5])).toEqual({ added: 0, protected: true });
    expect(g.active).toEqual(active);expect(g.fits(g.active!)).toBe(true);expect(g.gameOver).toBe(false);
    expect(occupied(g)).toBe(0);
  });

  it('protects a tall stack from added cells and handles invalid or repeated requests safely', () => {
    const g = game();g.board[5][0] = 8;
    expect(g.beginColumnOutage([4, 5])).toEqual({ added: 0, protected: true });
    expect(g.gameOver).toBe(false);g.board[5][0] = 0;
    expect(g.beginColumnOutage([NaN, -1, 10])).toEqual({ added: 0, protected: true });
    expect(g.beginColumnOutage([4, 4, 5, 6]).added).toBe(6);
    expect(g.beginColumnOutage([4, 5]).added).toBe(6);expect(g.outageCellCount).toBe(6);
    expect(g.beginColumnOutage([0, 1]).added).toBe(6);
    expect(g.board[23][4]).toBe(0);expect(g.board[23][0]).toBe(9);
  });

  it('can clear temporary cells normally and removes the survivors after rows have moved', () => {
    const g = game();g.beginColumnOutage([0, 1]);
    // A legal horizontal I completes row23, including the outage cells.
    for (let x = 2; x <= 5; x++) g.board[23][x] = 8;
    g.active = { type: 'I', rotation: 0, x: 6, y: 22 };
    g.hardDrop();
    expect(g.lines).toBe(1);expect(g.outageCellCount).toBe(4);
    expect(g.board[22][0]).toBe(9);expect(g.board[23][0]).toBe(9);
    g.endColumnOutage();expect(g.outageCellCount).toBe(0);
    expect(g.board.flat().some(value => value === 9)).toBe(false);
  });

  it('safely removes temporary cells after an ordinary garbage insertion', () => {
    const g = game();g.beginColumnOutage([0, 1]);
    g.queueGarbage(3);g.hardDrop();
    expect(g.outageCellCount).toBe(6);g.endColumnOutage();
    expect(g.outageCellCount).toBe(0);
    expect(g.board[23].filter(value => value === 8)).toHaveLength(9);
    expect(g.gameOver).toBe(false);
  });
});

describe('unreliable NEXT without corrupting the seven-bag', () => {
  it('lies once then spawns the real queued piece and emits exactly one reaction', () => {
    const g = game();const real = g.next[0];const queue = [...g.next];
    expect(g.armNextSwap()).toBe(true);const expected = g.nextPreview;
    expect(expected).not.toBe(real);expect(g.next).toEqual(queue);expect(g.armNextSwap()).toBe(false);
    g.hardDrop();
    expect(g.active!.type).toBe(real);expect(g.previewDeceived).toBe(false);
    expect(g.drainEvents().filter(e => e.type === 'nextChanged')).toEqual([{ type: 'nextChanged', expected, actual: real }]);
    g.hardDrop();expect(g.drainEvents().filter(e => e.type === 'nextChanged')).toEqual([]);
  });

  it('does not consume the bag RNG, change queue contents or change consecutive true bags', () => {
    const a = game(), b = game();const seen: string[] = [];
    for (let i = 0; i < 140; i++) {
      expect(a.active!.type).toBe(b.active!.type);seen.push(a.active!.type);
      expect(a.next).toEqual(b.next);
      a.armNextSwap();
      a.board = a.board.map(row => row.map(() => 0));b.board = b.board.map(row => row.map(() => 0));
      a.hardDrop();b.hardDrop();a.drainEvents();b.drainEvents();
    }
    for (let i = 0; i < seen.length; i += 7) expect(seen.slice(i, i + 7).sort()).toEqual([...PIECE_TYPES].sort());
  });

  it('can cancel before the next spawn and reproduces false previews with a fixed seed', () => {
    const a = game(), b = game();
    a.armNextSwap();b.armNextSwap();expect(a.nextPreview).toBe(b.nextPreview);
    a.cancelNextSwap();expect(a.nextPreview).toBe(a.next[0]);
    a.hardDrop();expect(a.drainEvents().some(e => e.type === 'nextChanged')).toBe(false);
    a.gameOver = true;expect(a.armNextSwap()).toBe(false);
  });
});

describe('garbage, topout and restarting', () => {
  it('inserts a nine-cell row with one gap and raises the existing stack', () => {
    const g = game(); g.active = null; g.board[23][2] = 3;
    expect(g.addGarbage(6)).toBe(true);
    expect(g.board[22][2]).toBe(3); expect(g.board[23][6]).toBe(0);
    expect(g.board[23].filter(Boolean)).toHaveLength(9);
  });
  it('queues only one row and waits until after locking', () => {
    const g = game(); g.active = { type: 'O', rotation: 0, x: 4, y: 22 };
    g.queueGarbage(0); g.queueGarbage(8);
    expect(occupied(g)).toBe(0); g.hardDrop();
    expect(occupied(g)).toBe(13); expect(g.board[23][0]).toBe(0);
    g.hardDrop(); expect(g.board.filter(row => row.filter(v => v === 8).length === 9)).toHaveLength(1);
  });
  it('garbage overflow ends the game once and never truncates occupied top cells', () => {
    const g = game(); g.active = null; g.board[0][0] = 8;
    expect(g.addGarbage(3)).toBe(false); expect(g.gameOver).toBe(true);
    expect(g.board[0][0]).toBe(8); expect(g.addGarbage(3)).toBe(false);
    expect(g.drainEvents()).toEqual([{ type: 'gameover', reason: 'overflow' }]);
  });
  it('occupied spawn area ends the game', () => {
    const g = game(); g.active = { type: 'O', rotation: 0, x: 0, y: 22 };
    for (let x = 3; x <= 6; x++) g.board[0][x] = 8;
    g.hardDrop(); expect(g.gameOver).toBe(true); expect(g.active).toBeNull();
    expect(g.drainEvents().some(e => e.type === 'gameover' && e.reason === 'spawn')).toBe(true);
  });
  it('locking partly above the visible board causes topout', () => {
    const g = game(); g.active = { type: 'O', rotation: 0, x: 4, y: -1 };
    g.board[1][4] = 8; g.hardDrop();
    expect(g.gameOver).toBe(true);
    expect(g.drainEvents()).toEqual([{ type: 'gameover', reason: 'lock' }]);
  });
  it('restart clears the stack, points, timers, pending garbage and stale events', () => {
    const g = game(); g.prepareTetris(); g.hardDrop(); g.queueGarbage(3); g.update(400);
    g.start('play'); expect(occupied(g)).toBe(0); expect(g.score).toBe(0);
    expect(g.lines).toBe(0); expect(g.level).toBe(1); expect(g.gameOver).toBe(false);
    expect(g.lockResets).toBe(0); expect(g.drainEvents().map(e => e.type)).toEqual(['spawn']);
    g.hardDrop(); expect(g.board.flat().includes(8)).toBe(false);
  });
  it('demo has a low playable stack, and normal play starts empty', () => {
    const g = game(); g.start('demo'); expect(occupied(g)).toBeGreaterThan(0);
    expect(g.board.slice(0, 20).flat().some(Boolean)).toBe(false); expect(g.gameOver).toBe(false);
    g.hardDrop(); expect(g.gameOver).toBe(false);
    g.start('play'); expect(occupied(g)).toBe(0);
  });
  it('ignores nonpositive and nonfinite time', () => {
    const g = game(); const before = cells(g.active!);
    for (const t of [0, -1, NaN, Infinity]) g.update(t);
    expect(g.activeCells()).toEqual(before);
  });
});
