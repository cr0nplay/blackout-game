import { BALANCE, EVENT_BALANCE, gravityInterval } from './config';
import { cells, kicks, PIECE_TYPES, seededRandom, SevenBag, type StatefulRandom } from './pieces';
import type { ActivePiece, Board, Cell, EngineEvent, PieceType } from './types';

/** Complete, JSON-serializable state for server-owned replay checkpoints. */
export interface GameEngineSnapshot {
  seed: number; board: Board; active: ActivePiece | null; next: PieceType[];
  score: number; lines: number; level: number; combo: number; maxCombo: number;
  backToBack: number; outageColumns: number[]; gameOver: boolean; lockResets: number;
  randomState: number; eventRandomState: number; bag: PieceType[];
  previewDecoy: PieceType | null; events: EngineEvent[];
  gravityElapsed: number; lockElapsed: number; pendingGarbage: number | null;
}

/** Chosen by the server's rules version, never by a replay's board snapshot. */
export interface GameEngineRules {
  lockDelayMs: number;
  maxLockResets: number;
  softDropLocks: boolean;
}
const CURRENT_RULES: Readonly<GameEngineRules> = {
  lockDelayMs: BALANCE.lockDelayMs, maxLockResets: BALANCE.maxLockResets, softDropLocks: true,
};

export class GameEngine {
  board: Board = this.emptyBoard();
  active: ActivePiece | null = null;
  next: PieceType[] = [];
  score = 0;
  lines = 0;
  level = 1;
  combo = 0;
  maxCombo = 0;
  backToBack = 0;
  outageColumns: number[] = [];
  gameOver = false;
  lockResets = 0;
  private bag!: SevenBag;
  private random!: StatefulRandom;
  private eventRandom!: StatefulRandom;
  private previewDecoy: PieceType | null = null;
  private events: EngineEvent[] = [];
  private gravityElapsed = 0;
  private lockElapsed = 0;
  private pendingGarbage: number | null = null;

  constructor(private seed = Date.now(), private readonly rules: Readonly<GameEngineRules> = CURRENT_RULES) { this.start('play'); }

  snapshot(): GameEngineSnapshot {
    return {
      seed: this.seed, board: this.board.map(row => [...row]), active: this.active ? { ...this.active } : null,
      next: [...this.next], score: this.score, lines: this.lines, level: this.level, combo: this.combo,
      maxCombo: this.maxCombo, backToBack: this.backToBack, outageColumns: [...this.outageColumns],
      gameOver: this.gameOver, lockResets: this.lockResets, randomState: this.random.snapshot(),
      eventRandomState: this.eventRandom.snapshot(), bag: this.bag.snapshot(), previewDecoy: this.previewDecoy,
      events: structuredClone(this.events), gravityElapsed: this.gravityElapsed, lockElapsed: this.lockElapsed,
      pendingGarbage: this.pendingGarbage,
    };
  }

  /** Only restore server-created state; this is never a client score import. */
  restore(snapshot: GameEngineSnapshot): void {
    this.seed = snapshot.seed;
    this.board = snapshot.board.map(row => [...row]); this.active = snapshot.active ? { ...snapshot.active } : null;
    this.next = [...snapshot.next]; this.score = snapshot.score; this.lines = snapshot.lines;
    this.level = snapshot.level; this.combo = snapshot.combo; this.maxCombo = snapshot.maxCombo;
    this.backToBack = snapshot.backToBack; this.outageColumns = [...snapshot.outageColumns];
    this.gameOver = snapshot.gameOver; this.lockResets = snapshot.lockResets;
    this.random = seededRandom(this.seed); this.random.restore(snapshot.randomState);
    this.eventRandom = seededRandom(this.seed ^ 0x4E455854); this.eventRandom.restore(snapshot.eventRandomState);
    this.bag = new SevenBag(this.random); this.bag.restore(snapshot.bag);
    this.previewDecoy = snapshot.previewDecoy; this.events = structuredClone(snapshot.events);
    this.gravityElapsed = snapshot.gravityElapsed; this.lockElapsed = snapshot.lockElapsed;
    this.pendingGarbage = snapshot.pendingGarbage;
  }

  private emptyBoard(): Board {
    return Array.from({ length: BALANCE.rows }, () => Array<number>(BALANCE.columns).fill(0));
  }

  start(mode: 'play' | 'demo' = 'play', seed = this.seed): void {
    this.seed = seed;
    this.board = this.emptyBoard();
    this.random = seededRandom(this.seed);
    this.eventRandom = seededRandom(this.seed ^ 0x4E455854);
    this.bag = new SevenBag(this.random);
    this.next = Array.from({ length: 5 }, () => this.bag.take());
    this.score = 0;
    this.lines = 0;
    this.level = 1;
    this.combo = 0;
    this.maxCombo = 0;
    this.backToBack = 0;
    this.outageColumns = [];
    this.previewDecoy = null;
    this.gameOver = false;
    this.pendingGarbage = null;
    this.events = [];
    this.active = null;
    if (mode === 'demo') {
      // A low stepped stack, a clear vertical channel, and no sealed holes.
      const heights = [3, 3, 2, 1, 0, 0, 2, 4, 4, 3];
      for (let x = 0; x < BALANCE.columns; x++) {
        for (let h = 0; h < heights[x]; h++) this.board[BALANCE.rows - 1 - h][x] = 8;
      }
    }
    this.spawn();
  }

  activeCells(): Cell[] { return this.active ? cells(this.active) : []; }
  get nextPreview(): PieceType { return this.previewDecoy ?? this.next[0] ?? 'T'; }
  get previewDeceived(): boolean { return this.previewDecoy !== null; }
  get hasPendingGarbage(): boolean { return this.pendingGarbage !== null; }
  get comboMultiplier(): number {
    return Math.min(BALANCE.maximumComboMultiplier, 1 + Math.max(0, this.combo - 1) * BALANCE.comboStep);
  }
  get outageCellCount(): number { return this.board.flat().filter(cell => cell === BALANCE.outageCellValue).length; }

  /** Only the displayed promise changes. Bag draws and the real NEXT queue never do. */
  armNextSwap(): boolean {
    if (this.gameOver || this.previewDecoy !== null || !this.next.length) return false;
    const alternatives = PIECE_TYPES.filter(type => type !== this.next[0]);
    this.previewDecoy = alternatives[Math.floor(this.eventRandom() * alternatives.length)];
    return true;
  }
  cancelNextSwap(): void { this.previewDecoy = null; }

  /** Temporary lower-board obstacles. Never overwrite pieces, move the stack or top out. */
  beginColumnOutage(columns: number[]): { added: number; protected: boolean } {
    this.endColumnOutage();
    const chosen = [...new Set(columns.filter(Number.isInteger))]
      .filter(column => column >= 0 && column < BALANCE.columns)
      .sort((a, b) => a - b).slice(0, BALANCE.outageColumns);
    this.outageColumns = chosen;
    if (this.gameOver || !chosen.length || this.board.slice(0, BALANCE.outageSafetyRows).some(row => row.some(Boolean))) {
      return { added: 0, protected: true };
    }
    // Keep two empty rows below the moving piece before an obstacle can appear.
    const activeBottom = Math.max(-BALANCE.hiddenRows, ...this.activeCells().map(cell => cell.y));
    let added = 0;
    for (let y = BALANCE.rows - BALANCE.outageDepth; y < BALANCE.rows; y++) {
      if (y <= activeBottom + BALANCE.outageActiveClearance) continue;
      let gaps = this.board[y].filter(value => !value).length;
      for (const x of chosen) {
        if (this.board[y][x] || gaps <= BALANCE.outageMinimumRowGaps) continue;
        this.board[y][x] = BALANCE.outageCellValue;
        gaps--; added++;
      }
    }
    return { added, protected: added === 0 };
  }

  endColumnOutage(): void {
    for (const row of this.board) for (let x = 0; x < row.length; x++) {
      if (row[x] === BALANCE.outageCellValue) row[x] = 0;
    }
    this.outageColumns = [];
  }
  ghostCells(): Cell[] {
    if (!this.active || this.gameOver) return [];
    const ghost = { ...this.active };
    while (this.fits({ ...ghost, y: ghost.y + 1 })) ghost.y++;
    return cells(ghost);
  }

  fits(piece: ActivePiece): boolean {
    return cells(piece).every(({ x, y }) => x >= 0 && x < BALANCE.columns && y >= -BALANCE.hiddenRows && y < BALANCE.rows && (y < 0 || !this.board[y][x]));
  }

  private grounded(): boolean { return !!this.active && !this.fits({ ...this.active, y: this.active.y + 1 }); }
  private resetLock(wasGrounded: boolean): void {
    if (wasGrounded && this.lockResets < this.rules.maxLockResets) {
      this.lockElapsed = 0;
      this.lockResets++;
    }
  }

  move(dx: number): boolean {
    if (!this.active || this.gameOver) return false;
    const wasGrounded = this.grounded();
    const candidate = { ...this.active, x: this.active.x + Math.sign(dx) };
    if (!dx || !this.fits(candidate)) return false;
    this.active = candidate;
    this.resetLock(wasGrounded);
    return true;
  }

  rotate(direction: 1 | -1 = 1): boolean {
    if (!this.active || this.gameOver) return false;
    if (this.active.type === 'O') return true;
    const wasGrounded = this.grounded();
    const rotation = (this.active.rotation + direction + 4) % 4;
    for (const [dx, dy] of kicks(this.active.type, this.active.rotation, rotation)) {
      const candidate = { ...this.active, rotation, x: this.active.x + dx, y: this.active.y + dy };
      if (this.fits(candidate)) {
        this.active = candidate;
        this.resetLock(wasGrounded);
        return true;
      }
    }
    return false;
  }

  softDrop(): boolean {
    if (!this.active || this.gameOver) return false;
    // Down is an explicit placement: once supported, the piece is fixed.
    if (!this.stepDown()) {
      if (!this.rules.softDropLocks) return false;
      this.lock(); return true;
    }
    this.score += BALANCE.softDropScore;
    this.gravityElapsed = 0;
    if (this.rules.softDropLocks && this.grounded()) this.lock();
    return true;
  }

  private stepDown(): boolean {
    if (!this.active) return false;
    const candidate = { ...this.active, y: this.active.y + 1 };
    if (!this.fits(candidate)) return false;
    this.active = candidate;
    return true;
  }

  hardDrop(): void {
    if (!this.active || this.gameOver) return;
    while (this.stepDown()) this.score += BALANCE.hardDropScore;
    this.lock();
  }

  update(deltaMs: number, speedMultiplier = 1): void {
    if (!this.active || this.gameOver || !Number.isFinite(deltaMs) || deltaMs <= 0) return;
    let remaining = deltaMs;
    const multiplier = Number.isFinite(speedMultiplier) ? Math.max(0.1, speedMultiplier) : 1;
    const normalInterval = gravityInterval(this.level);
    // Emergency never asks for a faster-than-100ms input cadence, while the lock
    // delay remains unchanged. At high levels a slower cap must not slow the game.
    const interval = Math.max(Math.min(normalInterval, EVENT_BALANCE.emergency.minimumGravityMs), normalInterval / multiplier);
    // Small deterministic slices make lock timing independent of rendering FPS.
    while (remaining > 0 && this.active && !this.gameOver) {
      const step = Math.min(16, remaining);
      remaining -= step;
      this.gravityElapsed += step;
      while (this.gravityElapsed >= interval) {
        this.gravityElapsed -= interval;
        if (!this.stepDown()) break;
      }
      if (this.grounded()) {
        this.lockElapsed += step;
        if (this.lockElapsed >= this.rules.lockDelayMs) this.lock();
      } else if (this.lockResets < this.rules.maxLockResets) {
        this.lockElapsed = 0;
      }
    }
  }

  private spawn(): void {
    const promised = this.previewDecoy;
    this.previewDecoy = null;
    const type = this.next.shift()!;
    this.next.push(this.bag.take());
    this.active = { type, rotation: 0, x: type === 'O' ? 4 : 3, y: -1 };
    this.gravityElapsed = 0;
    this.lockElapsed = 0;
    this.lockResets = 0;
    if (!this.fits(this.active)) { this.lose('spawn'); return; }
    if (promised) this.events.push({ type: 'nextChanged', expected: promised, actual: type });
    this.events.push({ type: 'spawn', piece: type });
  }

  private lock(): void {
    if (!this.active || this.gameOver) return;
    const pieceCells = this.activeCells();
    if (pieceCells.some(c => c.y < 0)) { this.lose('lock'); return; }
    const value = PIECE_TYPES.indexOf(this.active.type) + 1;
    for (const { x, y } of pieceCells) this.board[y][x] = value;
    this.active = null;
    const rows = this.board.flatMap((row, y) => row.every(Boolean) ? [y] : []);
    let lineScore = 0, comboBonus = 0, significantBonus = 0;
    if (rows.length) {
      this.combo++;
      this.maxCombo = Math.max(this.maxCombo, this.combo);
      lineScore = BALANCE.lineScores[Math.min(4, rows.length)] * this.level;
      const bonusRate = Math.min(BALANCE.maximumComboMultiplier - 1, Math.max(0, this.combo - 1) * BALANCE.comboStep);
      comboBonus = Math.round(lineScore * bonusRate + 1e-8);
      if (rows.length === 4) {
        this.backToBack++;
        if (this.backToBack > 1) significantBonus = BALANCE.backToBackBonus * this.level;
      } else this.backToBack = 0;
      this.score += lineScore + comboBonus + significantBonus;
      this.lines += rows.length;
      this.level = Math.floor(this.lines / BALANCE.linesPerLevel) + 1;
      this.board = this.board.filter((_, y) => !rows.includes(y));
      while (this.board.length < BALANCE.rows) this.board.unshift(Array<number>(BALANCE.columns).fill(0));
    } else this.combo = 0;
    this.events.push({ type: 'lock', cleared: rows.length, rows, score: this.score,
      combo: this.combo, maxCombo: this.maxCombo, lineScore, comboBonus, significantBonus, backToBack: this.backToBack });
    if (this.pendingGarbage !== null) {
      const hole = this.pendingGarbage;
      this.pendingGarbage = null;
      if (!this.addGarbage(hole)) return;
    }
    this.spawn();
  }

  /** Queue at most one row. Consumed after the active piece locks and rows clear. */
  queueGarbage(hole?: number): void {
    if (this.gameOver || this.pendingGarbage !== null) return;
    this.pendingGarbage = this.hole(hole);
  }

  private hole(value?: number): number {
    return value === undefined ? Math.floor(this.random() * BALANCE.columns) : Math.max(0, Math.min(BALANCE.columns - 1, Math.floor(value)));
  }

  /** Direct insertion; prefer queueGarbage during play for a safe piece boundary. */
  addGarbage(hole?: number): boolean {
    if (this.gameOver) return false;
    if (this.board[0].some(Boolean)) { this.lose('overflow'); return false; }
    const gap = this.hole(hole);
    this.board.shift();
    this.board.push(Array.from({ length: BALANCE.columns }, (_, x) => x === gap ? 0 : 8));
    if (this.active) {
      this.active = { ...this.active, y: this.active.y - 1 };
      if (!this.fits(this.active)) { this.lose('overflow'); return false; }
    }
    return true;
  }

  private lose(reason: 'spawn' | 'overflow' | 'lock'): void {
    if (this.gameOver) return;
    this.gameOver = true;
    this.active = null;
    this.pendingGarbage = null;
    this.previewDecoy = null;
    this.events.push({ type: 'gameover', reason });
  }

  drainEvents(): EngineEvent[] {
    const result = this.events;
    this.events = [];
    return result;
  }

  /** Deterministic development fixture. One vertical I clears the selected rows. */
  prepareClear(rowCount: 1 | 2 | 3 | 4): void {
    this.board = this.emptyBoard();
    this.outageColumns = [];
    for (let y = BALANCE.rows - rowCount; y < BALANCE.rows; y++) this.board[y] = Array.from({ length: BALANCE.columns }, (_, x) => x === 5 ? 0 : 8);
    this.active = { type: 'I', rotation: 1, x: 3, y: 0 };
    this.gameOver = false;
    this.pendingGarbage = null;
    this.gravityElapsed = 0;
    this.lockElapsed = 0;
    this.lockResets = 0;
    this.events = [];
  }
  prepareTetris(): void { this.prepareClear(4); }
}
