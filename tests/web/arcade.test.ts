import { describe, expect, it } from "vitest";
import {
  ArcadeController,
  GAME_FACTORIES,
  shouldPauseForAlert,
} from "../../src/web/assets/games/arcade.js";
import { createSnakeGame } from "../../src/web/assets/games/snake.js";
import { create2048Game } from "../../src/web/assets/games/game2048.js";
import { createTetrisGame } from "../../src/web/assets/games/tetris.js";
import { createPongGame } from "../../src/web/assets/games/pong.js";
import { createBreakoutGame } from "../../src/web/assets/games/breakout.js";
import { createTicTacToeGame } from "../../src/web/assets/games/tictactoe.js";

const preferences = {
  autoPauseEnabled: true,
  criticalAlwaysInterrupts: true,
  pauseCategories: {
    clarification_required: true,
    approval_required: true,
    recoverable_error: true,
    agent_failed: true,
    agent_completed: false,
    progress: false,
  },
};

interface RoundTripGame {
  start(): unknown;
  saveState(): { state: object };
  getStatus(): string;
  getState(): object;
  restoreState(snapshot: unknown): void;
}

function assertRoundTrip(
  game: {
    start(): unknown;
    saveState(): { state: object };
    getStatus(): string;
    getState(): object;
    restoreState(snapshot: never): void;
  },
  factory: () => RoundTripGame,
): void {
  game.start();
  const saved = game.saveState();
  const restored = factory();
  restored.restoreState(saved);
  expect(restored.getStatus()).toBe("paused");
  const expected = JSON.parse(JSON.stringify(saved.state)) as { status?: string };
  expected.status = "paused";
  expect(restored.getState()).toEqual(expected);
}

function alert(overrides: Record<string, unknown> = {}) {
  return {
    id: "alert-1",
    eventId: "event-1",
    type: "approval_required",
    priority: "critical" as const,
    title: "Approve deploy",
    summary: "The agent needs approval.",
    createdAt: "2026-11-30T10:00:00.000Z",
    ...overrides,
  };
}

describe("arcade pause policy", () => {
  it("matches the domain policy", () => {
    expect(shouldPauseForAlert(alert(), preferences)).toBe(true);
    expect(shouldPauseForAlert(alert({ type: "progress" }), preferences)).toBe(false);
    expect(
      shouldPauseForAlert(alert({ priority: "attention", type: "agent_completed" }), preferences),
    ).toBe(false);
    expect(
      shouldPauseForAlert(alert({ priority: "critical", type: "agent_completed" }), preferences),
    ).toBe(true);
    expect(
      shouldPauseForAlert(alert({ priority: "attention" }), {
        ...preferences,
        autoPauseEnabled: false,
      }),
    ).toBe(false);
  });
});

describe("game conformance", () => {
  it("pauses idempotently and stops state changes while paused", () => {
    const snake = createSnakeGame({ seed: 7 });
    snake.start();
    snake.step();
    const before = snake.getState();
    snake.pause();
    snake.pause();
    expect(snake.getStatus()).toBe("paused");
    snake.step();
    snake.step();
    expect(snake.getState().snake).toEqual(before.snake);
    expect(snake.getState().tick).toBe(before.tick);
  });

  it("round-trips a snake snapshot and leaves it paused", () => {
    const snake = createSnakeGame({ seed: 11 });
    snake.start();
    snake.step();
    snake.step();
    const saved = snake.saveState();
    const restored = createSnakeGame({ seed: 11 });
    restored.restoreState(saved);
    expect(restored.getStatus()).toBe("paused");
    const { status: _savedStatus, ...savedData } = saved.state;
    const { status: _restoredStatus, ...restoredData } = restored.getState();
    expect(restoredData).toEqual(savedData);
    const frozen = restored.getState();
    restored.step();
    expect(restored.getState().snake).toEqual(frozen.snake);
    restored.resume();
    restored.step();
    expect(restored.getState().snake).not.toEqual(frozen.snake);
  });

  it("round-trips a 2048 snapshot and ignores moves while paused", () => {
    const game = create2048Game({ seed: 3 });
    game.start();
    game.move("left");
    game.move("up");
    const saved = game.saveState();
    const restored = create2048Game({ seed: 3 });
    restored.restoreState(saved);
    expect(restored.getStatus()).toBe("paused");
    expect(restored.getState().board).toEqual(saved.state.board);
    const board = JSON.stringify(restored.getState().board);
    restored.move("down");
    expect(JSON.stringify(restored.getState().board)).toBe(board);
    restored.resume();
    restored.move("down");
    expect(JSON.stringify(restored.getState().board)).not.toBe(board);
  });

  it("rejects an invalid snapshot instead of silently resetting", () => {
    const game = create2048Game();
    expect(() => game.restoreState({ gameId: "snake", state: {} } as never)).toThrow();
    expect(() => game.restoreState(null as never)).toThrow();
  });

  it("pauses Tetris without gravity or input while paused", () => {
    const game = createTetrisGame({ seed: 2 });
    game.start();
    game.tick();
    const before = game.getState();
    game.pause();
    game.pause();
    game.tick();
    game.move(1);
    game.rotate();
    expect(game.getStatus()).toBe("paused");
    expect(game.getState().board).toEqual(before.board);
    expect(game.getState().active).toEqual(before.active);
  });

  it("round-trips Tetris, Pong, Breakout, and Tic-Tac-Toe snapshots", () => {
    const tetris = createTetrisGame({ seed: 4 });
    tetris.start();
    tetris.hardDrop();
    assertRoundTrip(tetris, () => createTetrisGame({ seed: 4 }));

    const pong = createPongGame({ seed: 4 });
    pong.start();
    pong.step();
    assertRoundTrip(pong, () => createPongGame({ seed: 4 }));

    const breakout = createBreakoutGame({ seed: 4 });
    breakout.start();
    breakout.step();
    assertRoundTrip(breakout, () => createBreakoutGame({ seed: 4 }));

    const tictactoe = createTicTacToeGame();
    tictactoe.start();
    tictactoe.move(0);
    assertRoundTrip(tictactoe, () => createTicTacToeGame());
  });

  it("moves the Pong ball and Breakout ball only while playing", () => {
    const pong = createPongGame({ seed: 1 });
    pong.start();
    const pongBefore = JSON.stringify(pong.getState().ball);
    pong.step();
    expect(JSON.stringify(pong.getState().ball)).not.toBe(pongBefore);
    pong.pause();
    const frozenPong = JSON.stringify(pong.getState().ball);
    pong.step();
    expect(JSON.stringify(pong.getState().ball)).toBe(frozenPong);

    const breakout = createBreakoutGame({ seed: 1 });
    breakout.start();
    const breakoutBefore = JSON.stringify(breakout.getState().ball);
    breakout.step();
    expect(JSON.stringify(breakout.getState().ball)).not.toBe(breakoutBefore);
    breakout.pause();
    const frozenBall = JSON.stringify(breakout.getState().ball);
    breakout.step();
    expect(JSON.stringify(breakout.getState().ball)).toBe(frozenBall);
  });

  it("plays a deterministic Tic-Tac-Toe turn pair and ignores moves while paused", () => {
    const game = createTicTacToeGame();
    game.start();
    game.move(0);
    expect(game.getState().board[0]).toBe("X");
    expect(game.getState().board.filter(Boolean)).toHaveLength(2);
    game.pause();
    const board = JSON.stringify(game.getState().board);
    game.move(1);
    expect(JSON.stringify(game.getState().board)).toBe(board);
    game.resume();
    expect(game.getStatus()).toBe("playing");
  });

  it("exposes deterministic game factories with stable seeded starts", () => {
    const left = GAME_FACTORIES["2048"]({ seed: 42 });
    const right = GAME_FACTORIES["2048"]({ seed: 42 });
    expect(left.getState()).toEqual(right.getState());
  });
});

describe("arcade controller", () => {
  it("pauses once per event, keeps the game paused after dismissal, and resumes explicitly", () => {
    const controller = new ArcadeController();
    controller.start("snake", { seed: 5 });
    const before = controller.state();
    const outcome = controller.handleAlert(alert(), preferences);
    expect(outcome.paused).toBe(true);
    expect(controller.state().status).toBe("paused");
    expect(controller.state().overlay?.eventId).toBe("event-1");

    const duplicate = controller.handleAlert(alert(), preferences);
    expect(duplicate.duplicate).toBe(true);
    expect(controller.state().queue).toHaveLength(1);

    controller.dismissOverlay();
    expect(controller.state().overlay).toBeNull();
    expect(controller.state().status).toBe("paused");

    const resumed = controller.resume();
    expect(resumed.ok).toBe(true);
    expect(controller.state().status).toBe("playing");
    expect(controller.state().score).toBeGreaterThanOrEqual(before.score);
  });

  it("preserves a manual pause and does not require an alert to resume", () => {
    const controller = new ArcadeController();
    controller.start("2048", { seed: 9 });
    controller.pauseByUser();
    expect(controller.state().pausedByUser).toBe(true);
    expect(controller.state().status).toBe("paused");
    const resumed = controller.resume();
    expect(resumed.ok).toBe(true);
    expect(controller.state().status).toBe("playing");
  });

  it("queues multiple alerts and lets critical preempt attention", () => {
    const controller = new ArcadeController();
    controller.start("snake", { seed: 1 });
    controller.handleAlert(alert({ eventId: "attention", priority: "attention" }), preferences);
    controller.handleAlert(alert({ eventId: "critical", priority: "critical" }), preferences);
    expect(controller.state().queue).toHaveLength(2);
    expect(controller.state().queue[0]?.priority).toBe("critical");
    expect(controller.state().overlay?.eventId).toBe("critical");
  });

  it("reopens the overlay for a critical event after dismissal", () => {
    const controller = new ArcadeController();
    controller.start("snake", { seed: 1 });
    controller.handleAlert(alert({ eventId: "first", priority: "attention" }), preferences);
    controller.dismissOverlay();
    controller.handleAlert(alert({ eventId: "second", priority: "attention" }), preferences);
    expect(controller.state().overlay).toBeNull();
    controller.handleAlert(alert({ eventId: "third", priority: "critical" }), preferences);
    expect(controller.state().overlay?.eventId).toBe("third");
  });

  it("reports a restore failure and stays paused", () => {
    const controller = new ArcadeController();
    controller.start("snake", { seed: 1 });
    controller.handleAlert(alert(), preferences);
    const state = controller.state();
    // Corrupt the saved in-memory snapshot to simulate a restore failure.
    controller.snapshotState = { gameId: "snake", version: "1", capturedAt: "", state: {} };
    const resumed = controller.resume();
    expect(resumed.ok).toBe(false);
    expect(resumed.reason).toBe("restore_failed");
    expect(controller.state().restoreFailed).toBe(true);
    expect(controller.state().status).toBe("paused");
    expect(state.gameId).toBe("snake");
  });
});
