import type { GameHandle } from "./arcade.js";

export interface Game2048State {
  board: number[][];
  score: number;
  status: string;
  rngState: number;
  moves: number;
}

export interface Game2048 extends GameHandle<Game2048State> {
  move(direction: "up" | "down" | "left" | "right"): unknown;
  getSize(): number;
}

export function create2048Game(options?: { seed?: number }): Game2048;
