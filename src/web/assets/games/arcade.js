import { createSnakeGame } from "./snake.js";
import { create2048Game } from "./game2048.js";
import { createTetrisGame } from "./tetris.js";
import { createPongGame } from "./pong.js";
import { createBreakoutGame } from "./breakout.js";
import { createTicTacToeGame } from "./tictactoe.js";

export const GAME_FACTORIES = {
  snake: (options) => createSnakeGame(options),
  2048: (options) => create2048Game(options),
  tetris: (options) => createTetrisGame(options),
  pong: (options) => createPongGame(options),
  breakout: (options) => createBreakoutGame(options),
  tictactoe: (options) => createTicTacToeGame(options),
};

export const GAME_LABELS = {
  snake: "Snake",
  2048: "2048",
  tetris: "Tetris",
  pong: "Pong",
  breakout: "Breakout",
  tictactoe: "Tic-Tac-Toe",
};

/** Same pause policy as the domain, evaluated in the web view. */
export function shouldPauseForAlert(alert, preferences) {
  if (!alert || !preferences) return false;
  if (alert.type === "progress") return false;
  if (alert.priority === "critical" && preferences.criticalAlwaysInterrupts) return true;
  if (!preferences.autoPauseEnabled) return false;
  return Boolean(preferences.pauseCategories?.[alert.type]);
}

/**
 * Owns the active game, the event snapshot, and the alert queue. Pause is
 * idempotent; restore leaves the game paused; only an explicit resume runs.
 */
export class ArcadeController {
  constructor() {
    this.game = null;
    this.gameId = null;
    this.status = "idle";
    this.snapshotState = null;
    this.overlay = null;
    this.queue = [];
    this.seenEvents = new Set();
    this.pausedByUser = false;
    this.pausedByAlert = false;
    this.restoreFailed = false;
    this.dismissedOverlay = false;
    this.lastEventAt = null;
  }

  start(gameId, options = {}) {
    const factory = GAME_FACTORIES[gameId];
    if (!factory) throw new Error(`Unknown game: ${gameId}`);
    this.game = factory(options);
    this.gameId = gameId;
    this.game.start();
    this.status = "playing";
    this.snapshotState = null;
    this.overlay = null;
    this.queue = [];
    this.pausedByUser = false;
    this.pausedByAlert = false;
    this.restoreFailed = false;
    this.dismissedOverlay = false;
    return this.state();
  }

  pauseByUser() {
    if (!this.game || this.status === "idle") return this.state();
    if (this.game.getStatus() === "playing") this.game.pause("user");
    this.pausedByUser = true;
    if (!this.pausedByAlert && this.queue.length === 0) this.status = "paused";
    return this.state();
  }

  /**
   * Handle an actionable agent event. Returns whether the event paused the
   * game and whether the overlay changed. Duplicate event ids are ignored.
   */
  handleAlert(alert, preferences) {
    if (!alert || this.seenEvents.has(alert.eventId)) {
      return { paused: false, duplicate: true };
    }
    this.seenEvents.add(alert.eventId);
    if (!this.game || !shouldPauseForAlert(alert, preferences)) {
      return { paused: false, duplicate: false };
    }

    if (this.game.getStatus() === "playing") {
      this.game.pause("agent_event");
      this.snapshotState = this.game.saveState();
      this.pausedByAlert = true;
      this.status = "paused";
    } else if (this.snapshotState === null) {
      this.snapshotState = this.game.saveState();
      this.pausedByAlert = true;
    }

    this.queue.push(alert);
    this.queue.sort((left, right) => priorityRank(right.priority) - priorityRank(left.priority));
    const lead = this.queue[0] ?? alert;
    // Critical events re-open a dismissed overlay; attention events update the
    // indicator only after the engineer has dismissed the overlay once.
    if (lead.priority === "critical" || !this.dismissedOverlay) {
      this.overlay = lead;
    }
    this.lastEventAt = alert.createdAt ?? new Date().toISOString();
    return { paused: true, duplicate: false, critical: lead.priority === "critical" };
  }

  dismissOverlay() {
    // Dismissal hides the overlay only. The game stays paused and the alert
    // remains unresolved until another view resolves it.
    this.overlay = null;
    this.dismissedOverlay = true;
    this.queue = this.queue.slice(1);
    return this.state();
  }

  resume() {
    if (!this.game) return { ok: false, reason: "no_game", state: this.state() };
    if (this.pausedByAlert && this.snapshotState) {
      try {
        this.game.restoreState(this.snapshotState);
      } catch {
        this.restoreFailed = true;
        return { ok: false, reason: "restore_failed", state: this.state() };
      }
    }
    this.game.resume();
    this.status = "playing";
    this.snapshotState = null;
    this.pausedByAlert = false;
    this.pausedByUser = false;
    this.overlay = null;
    this.dismissedOverlay = false;
    this.restoreFailed = false;
    return { ok: true, state: this.state() };
  }

  restart() {
    if (!this.game || !this.gameId) return this.state();
    this.game.reset();
    this.game.start();
    this.status = "playing";
    this.snapshotState = null;
    this.pausedByAlert = false;
    this.pausedByUser = false;
    this.overlay = null;
    this.queue = [];
    this.restoreFailed = false;
    this.dismissedOverlay = false;
    return this.state();
  }

  stop() {
    this.game?.dispose?.();
    this.game = null;
    this.gameId = null;
    this.status = "idle";
    this.snapshotState = null;
    this.overlay = null;
    this.queue = [];
    this.pausedByUser = false;
    this.pausedByAlert = false;
    return this.state();
  }

  state() {
    return {
      gameId: this.gameId,
      status: this.status,
      score: this.game?.getScore?.() ?? 0,
      overlay: this.overlay,
      queue: [...this.queue],
      pausedByUser: this.pausedByUser,
      pausedByAlert: this.pausedByAlert,
      restoreFailed: this.restoreFailed,
      gameState: this.game?.getState?.() ?? null,
    };
  }
}

function priorityRank(priority) {
  return priority === "critical" ? 2 : priority === "attention" ? 1 : 0;
}
