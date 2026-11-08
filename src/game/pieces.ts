import type { ActivePiece, Cell, PieceType } from './types';

export const PIECE_TYPES: PieceType[] = ['I', 'J', 'L', 'O', 'S', 'T', 'Z'];
const BASE: Record<PieceType, number[][]> = {
  I: [[0, 0, 0, 0], [1, 1, 1, 1], [0, 0, 0, 0], [0, 0, 0, 0]],
  J: [[1, 0, 0], [1, 1, 1], [0, 0, 0]],
  L: [[0, 0, 1], [1, 1, 1], [0, 0, 0]],
  O: [[1, 1], [1, 1]],
  S: [[0, 1, 1], [1, 1, 0], [0, 0, 0]],
  T: [[0, 1, 0], [1, 1, 1], [0, 0, 0]],
  Z: [[1, 1, 0], [0, 1, 1], [0, 0, 0]],
};

export function matrix(type: PieceType, rotation = 0): number[][] {
  let result = BASE[type].map(row => [...row]);
  for (let i = 0; i < ((rotation % 4) + 4) % 4; i++) {
    result = result[0].map((_, x) => result.map(row => row[x]).reverse());
  }
  return result;
}

export function cells(piece: ActivePiece): Cell[] {
  return matrix(piece.type, piece.rotation).flatMap((row, y) => row.flatMap((v, x) => v ? [{ x: piece.x + x, y: piece.y + y }] : []));
}

/** SRS kick offsets, converted here from the reference's upward Y to screen Y. */
const NORMAL_KICKS: Record<string, [number, number][]> = {
  '0>1': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '1>0': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '1>2': [[0, 0], [1, 0], [1, -1], [0, 2], [1, 2]],
  '2>1': [[0, 0], [-1, 0], [-1, 1], [0, -2], [-1, -2]],
  '2>3': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
  '3>2': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '3>0': [[0, 0], [-1, 0], [-1, -1], [0, 2], [-1, 2]],
  '0>3': [[0, 0], [1, 0], [1, 1], [0, -2], [1, -2]],
};
const I_KICKS: Record<string, [number, number][]> = {
  '0>1': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '1>0': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '1>2': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
  '2>1': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '2>3': [[0, 0], [2, 0], [-1, 0], [2, 1], [-1, -2]],
  '3>2': [[0, 0], [-2, 0], [1, 0], [-2, -1], [1, 2]],
  '3>0': [[0, 0], [1, 0], [-2, 0], [1, -2], [-2, 1]],
  '0>3': [[0, 0], [-1, 0], [2, 0], [-1, 2], [2, -1]],
};
export function kicks(type: PieceType, from: number, to: number): [number, number][] {
  return (type === 'O' ? [[0, 0]] as [number, number][] : (type === 'I' ? I_KICKS : NORMAL_KICKS)[`${from}>${to}`]).map(([x, y]) => [x, -y]);
}

export interface StatefulRandom {
  (): number;
  snapshot(): number;
  /** Restore a trusted snapshot without normalizing away the original state. */
  restore(state: number): void;
}

export function seededRandom(seed: number): StatefulRandom {
  let state = seed >>> 0;
  const random = () => {
    state += 0x6D2B79F5;
    let t = state;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
  random.snapshot = () => state;
  random.restore = (value: number) => { state = value; };
  return random;
}

export class SevenBag {
  private bag: PieceType[] = [];
  constructor(private random: () => number) {}
  snapshot(): PieceType[] { return [...this.bag]; }
  restore(snapshot: readonly PieceType[]): void { this.bag = [...snapshot]; }
  take(): PieceType {
    if (!this.bag.length) {
      this.bag = [...PIECE_TYPES];
      for (let i = this.bag.length - 1; i > 0; i--) {
        const j = Math.floor(this.random() * (i + 1));
        [this.bag[i], this.bag[j]] = [this.bag[j], this.bag[i]];
      }
    }
    return this.bag.pop()!;
  }
}
