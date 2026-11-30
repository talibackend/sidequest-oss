/**
 * Deterministic clock for domain and daemon tests.
 */
export class ManualClock {
  private current: number;

  constructor(start: Date | number = new Date("2026-11-30T10:00:00.000Z")) {
    this.current = typeof start === "number" ? start : start.getTime();
  }

  readonly now = (): Date => new Date(this.current);

  advance(ms: number): void {
    this.current += ms;
  }
}
