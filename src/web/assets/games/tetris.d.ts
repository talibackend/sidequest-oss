import type { GameHandle } from "./arcade.js";

export interface TetrisState {
  board: number[][];
  active: { type: string; matrix: number[][]; x: number; y: number } | null;
  next: string;
  score: number;
  lines: number;
  status: string;
  tick: number;
  rngState: number;
}

export interface TetrisGame extends GameHandle<TetrisState> {
  move(dx: number): unknown;
  rotate(): unknown;
  softDrop(): unknown;
  hardDrop(): unknown;
  tick(): unknown;
  getDimensions(): { cols: number; rows: number };
  getColors(): Record<string, number>;
}

export function createTetrisGame(options?: { seed?: number }): TetrisGame;
