export type PieceType = 'I' | 'J' | 'L' | 'O' | 'S' | 'T' | 'Z';
export interface Cell { x: number; y: number }
export interface ActivePiece { type: PieceType; rotation: number; x: number; y: number }
export type Board = number[][];
export type EngineEvent =
  | { type: 'lock'; cleared: number; rows: number[]; score: number; combo: number; maxCombo: number; lineScore: number; comboBonus: number; significantBonus: number; backToBack: number }
  | { type: 'spawn'; piece: PieceType }
  | { type: 'nextChanged'; expected: PieceType; actual: PieceType }
  | { type: 'gameover'; reason: 'spawn' | 'overflow' | 'lock' };
