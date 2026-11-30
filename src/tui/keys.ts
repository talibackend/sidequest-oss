import type { SkipReason } from "../shared/schema.js";
import { SKIP_REASONS, type TuiMode } from "./app.js";

export type TuiCommand =
  | { type: "quit" }
  | { type: "move"; delta: number }
  | { type: "accept" }
  | { type: "skip" }
  | { type: "complete" }
  | { type: "refresh" }
  | { type: "open_web" }
  | { type: "alerts" }
  | { type: "help" }
  | { type: "toggle_quiet" }
  | { type: "cancel" }
  | { type: "skip_reason"; reason: SkipReason }
  | { type: "confirm_complete" }
  | { type: "confirm_resolve" }
  | { type: "dismiss_alert" }
  | { type: "resolve_alert" }
  | { type: "noop" };

const ESC = "\u001b";
const CTRL_C = "\u0003";

/** Pure key mapping so keyboard behaviour is testable without a PTY. */
export function keyToCommand(key: string, mode: TuiMode): TuiCommand {
  if (key === CTRL_C) return { type: "quit" };
  if (key === ESC) return { type: "cancel" };

  if (mode === "skip") {
    const index = Number(key);
    if (Number.isInteger(index) && index >= 1 && index <= SKIP_REASONS.length) {
      const reason = SKIP_REASONS[index - 1];
      return reason ? { type: "skip_reason", reason } : { type: "noop" };
    }
    return { type: "noop" };
  }

  if (mode === "complete") {
    return key === "y" || key === "Y" ? { type: "confirm_complete" } : { type: "noop" };
  }

  if (mode === "resolve") {
    return key === "y" || key === "Y" ? { type: "confirm_resolve" } : { type: "noop" };
  }

  if (mode === "alerts") {
    if (key === "j" || key === "\u001b[B") return { type: "move", delta: 1 };
    if (key === "k" || key === "\u001b[A") return { type: "move", delta: -1 };
    if (key === "d") return { type: "dismiss_alert" };
    if (key === "x") return { type: "resolve_alert" };
    if (key === "!" || key === "q") return { type: "cancel" };
    return { type: "noop" };
  }

  if (mode === "help") {
    return key === "?" || key === "q" ? { type: "cancel" } : { type: "noop" };
  }

  if (key === "q") return { type: "quit" };
  if (key === "j" || key === "\u001b[B") return { type: "move", delta: 1 };
  if (key === "k" || key === "\u001b[A") return { type: "move", delta: -1 };
  if (key === "a" || key === "\r") return { type: "accept" };
  if (key === "s") return { type: "skip" };
  if (key === "c") return { type: "complete" };
  if (key === "r") return { type: "refresh" };
  if (key === "g") return { type: "open_web" };
  if (key === "!") return { type: "alerts" };
  if (key === "?") return { type: "help" };
  if (key === "p") return { type: "toggle_quiet" };
  return { type: "noop" };
}
