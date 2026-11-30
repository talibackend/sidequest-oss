import type { GameHandle } from "./arcade.js";

export interface BreakoutState {
  width: number;
  height: number;
  paddleX: number;
  ball: { x: number; y: number; vx: number; vy: number };
  bricks: boolean[][];
  score: number;
  lives: number;
  level: number;
  status: string;
  seed: number;
}

export interface BreakoutGame extends GameHandle<BreakoutState> {
  step(): unknown;
  movePaddle(direction: "left" | "right"): unknown;
  getDimensions(): {
    width: number;
    height: number;
    paddleWidth: number;
    paddleHeight: number;
    ballSize: number;
    cols: number;
    rows: number;
    brickGap: number;
    brickTop: number;
    brickHeight: number;
    brickWidth: number;
  };
}

export function createBreakoutGame(options?: { seed?: number }): BreakoutGame;
