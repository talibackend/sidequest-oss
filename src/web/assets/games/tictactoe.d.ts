import type { GameHandle } from "./arcade.js";

export interface TicTacToeState {
  board: string[];
  turn: "X" | "O";
  status: string;
  winner: string | null;
  draws: number;
  games: number;
}

export interface TicTacToeGame extends GameHandle<TicTacToeState> {
  move(index: number): unknown;
  getDimensions(): { size: number };
}

export function createTicTacToeGame(options?: { startingPlayer?: "X" | "O" }): TicTacToeGame;
