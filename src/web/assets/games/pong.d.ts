import type { GameHandle } from "./arcade.js";

export interface PongState {
  width: number;
  height: number;
  playerY: number;
  aiY: number;
  ball: { x: number; y: number; vx: number; vy: number };
  score: { player: number; ai: number };
  rally: number;
  status: string;
  seed: number;
}

export interface PongGame extends GameHandle<PongState> {
  step(): unknown;
  movePlayer(direction: "up" | "down"): unknown;
  getDimensions(): {
    width: number;
    height: number;
    paddleWidth: number;
    paddleHeight: number;
    ballSize: number;
  };
}

export function createPongGame(options?: {
  seed?: number;
  difficulty?: "easy" | "normal";
}): PongGame;
