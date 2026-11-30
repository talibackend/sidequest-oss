import type { GameHandle } from "./arcade.js";

export interface SnakeState {
  snake: Array<{ x: number; y: number }>;
  direction: string;
  pendingDirection: string;
  food: { x: number; y: number };
  score: number;
  tick: number;
  status: string;
  rngState: number;
}

export interface SnakeGame extends GameHandle<SnakeState> {
  step(): unknown;
  setDirection(direction: "up" | "down" | "left" | "right"): void;
  getDimensions(): { cols: number; rows: number };
}

export function createSnakeGame(options?: {
  cols?: number;
  rows?: number;
  seed?: number;
}): SnakeGame;
