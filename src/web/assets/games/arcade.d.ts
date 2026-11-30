export interface GameSnapshot<TState = unknown> {
  gameId: string;
  version: string;
  capturedAt: string;
  state: TState;
}

export interface GameHandle<TState = unknown> {
  readonly id: string;
  readonly version: string;
  start(): GameSnapshot<TState>;
  pause(reason?: "user" | "agent_event"): GameSnapshot<TState>;
  resume(): GameSnapshot<TState>;
  saveState(): GameSnapshot<TState>;
  restoreState(snapshot: GameSnapshot<TState>): void;
  reset(): GameSnapshot<TState>;
  getStatus(): "ready" | "playing" | "paused" | "ended";
  getScore(): number;
  getState(): TState;
  dispose?(): void;
}

export interface AlertLike {
  eventId: string;
  type: string;
  priority: "info" | "attention" | "critical";
  title: string;
  summary?: string;
  createdAt?: string;
  actionUrl?: string;
  status?: string;
}

export interface PreferencesLike {
  autoPauseEnabled: boolean;
  criticalAlwaysInterrupts: boolean;
  pauseCategories: Record<string, boolean>;
}

export interface ArcadeState {
  gameId: string | null;
  status: string;
  score: number;
  overlay: AlertLike | null;
  queue: AlertLike[];
  pausedByUser: boolean;
  pausedByAlert: boolean;
  restoreFailed: boolean;
  gameState: unknown;
}

export const GAME_FACTORIES: Record<string, (options?: Record<string, unknown>) => GameHandle>;
export const GAME_LABELS: Record<string, string>;
export function shouldPauseForAlert(
  alert: AlertLike | null,
  preferences: PreferencesLike | null,
): boolean;

export class ArcadeController {
  game: GameHandle | null;
  gameId: string | null;
  status: string;
  snapshotState: GameSnapshot | null;
  overlay: AlertLike | null;
  queue: AlertLike[];
  seenEvents: Set<string>;
  pausedByUser: boolean;
  pausedByAlert: boolean;
  restoreFailed: boolean;
  start(gameId: string, options?: Record<string, unknown>): ArcadeState;
  pauseByUser(): ArcadeState;
  handleAlert(
    alert: AlertLike,
    preferences: PreferencesLike,
  ): { paused: boolean; duplicate: boolean; critical?: boolean };
  dismissOverlay(): ArcadeState;
  resume(): { ok: boolean; reason?: string; state: ArcadeState };
  restart(): ArcadeState;
  stop(): ArcadeState;
  state(): ArcadeState;
}
