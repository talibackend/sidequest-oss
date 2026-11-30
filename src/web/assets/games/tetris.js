import { createRng } from "./rng.js";

const COLS = 10;
const ROWS = 20;

const SHAPES = {
  I: [[1, 1, 1, 1]],
  O: [
    [1, 1],
    [1, 1],
  ],
  T: [
    [0, 1, 0],
    [1, 1, 1],
  ],
  S: [
    [0, 1, 1],
    [1, 1, 0],
  ],
  Z: [
    [1, 1, 0],
    [0, 1, 1],
  ],
  J: [
    [1, 0, 0],
    [1, 1, 1],
  ],
  L: [
    [0, 0, 1],
    [1, 1, 1],
  ],
};

const TYPES = Object.keys(SHAPES);
const COLORS = { I: 1, O: 2, T: 3, S: 4, Z: 5, J: 6, L: 7 };

export function createTetrisGame(options = {}) {
  const seed = options.seed ?? 1;
  let rng = createRng(seed);
  let state = initialState();

  function emptyBoard() {
    return Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => 0));
  }

  function initialState() {
    return {
      board: emptyBoard(),
      active: null,
      next: TYPES[0],
      score: 0,
      lines: 0,
      status: "ready",
      tick: 0,
      rngState: rng.save(),
    };
  }

  function randomType() {
    return TYPES[rng.int(TYPES.length)] ?? "T";
  }

  function spawn() {
    const type = state.next;
    const shape = SHAPES[type];
    const matrix = shape.map((row) => [...row]);
    const next = randomType();
    const x = Math.floor((COLS - matrix[0].length) / 2);
    const active = { type, matrix, x, y: 0 };
    state.next = next;
    state.rngState = rng.save();
    if (collides(active.matrix, active.x, active.y)) {
      state.active = active;
      state.status = "ended";
      return;
    }
    state.active = active;
  }

  function collides(matrix, offsetX, offsetY) {
    for (let row = 0; row < matrix.length; row += 1) {
      for (let col = 0; col < matrix[row].length; col += 1) {
        if (!matrix[row][col]) continue;
        const x = offsetX + col;
        const y = offsetY + row;
        if (x < 0 || x >= COLS || y >= ROWS) return true;
        if (y >= 0 && state.board[y][x]) return true;
      }
    }
    return false;
  }

  function merge() {
    const active = state.active;
    if (!active) return;
    for (let row = 0; row < active.matrix.length; row += 1) {
      for (let col = 0; col < active.matrix[row].length; col += 1) {
        if (!active.matrix[row][col]) continue;
        const y = active.y + row;
        const x = active.x + col;
        if (y >= 0) state.board[y][x] = COLORS[active.type] ?? 1;
      }
    }
    clearLines();
    spawn();
  }

  function clearLines() {
    let cleared = 0;
    state.board = state.board.filter((row) => {
      if (row.every((cell) => cell !== 0)) {
        cleared += 1;
        return false;
      }
      return true;
    });
    while (state.board.length < ROWS) {
      state.board.unshift(Array.from({ length: COLS }, () => 0));
    }
    if (cleared > 0) {
      state.lines += cleared;
      state.score += [0, 100, 300, 500, 800][cleared] ?? 800;
    }
  }

  function reset() {
    rng = createRng(seed);
    state = initialState();
    state.next = randomType();
    spawn();
    state.rngState = rng.save();
    return snapshot();
  }

  function start() {
    if (state.status === "ready" || state.status === "ended") reset();
    state.status = "playing";
    return snapshot();
  }

  function pause() {
    if (state.status === "playing") state.status = "paused";
    return snapshot();
  }

  function resume() {
    if (state.status === "paused") state.status = "playing";
    return snapshot();
  }

  function move(dx) {
    if (state.status !== "playing" || !state.active) return snapshot();
    if (!collides(state.active.matrix, state.active.x + dx, state.active.y)) {
      state.active.x += dx;
    }
    return snapshot();
  }

  function rotate() {
    if (state.status !== "playing" || !state.active) return snapshot();
    const matrix = state.active.matrix;
    const rotated = matrix[0].map((_, index) => matrix.map((row) => row[index]).reverse());
    for (const kick of [0, -1, 1, -2, 2]) {
      if (!collides(rotated, state.active.x + kick, state.active.y)) {
        state.active.matrix = rotated;
        state.active.x += kick;
        return snapshot();
      }
    }
    return snapshot();
  }

  function softDrop() {
    if (state.status !== "playing" || !state.active) return snapshot();
    if (!collides(state.active.matrix, state.active.x, state.active.y + 1)) {
      state.active.y += 1;
    } else {
      merge();
    }
    return snapshot();
  }

  function hardDrop() {
    if (state.status !== "playing" || !state.active) return snapshot();
    while (!collides(state.active.matrix, state.active.x, state.active.y + 1)) {
      state.active.y += 1;
      state.score += 2;
    }
    merge();
    return snapshot();
  }

  function tick() {
    if (state.status !== "playing") return snapshot();
    state.tick += 1;
    softDrop();
    return snapshot();
  }

  function saveState() {
    return snapshot();
  }

  function restoreState(saved) {
    if (!saved || saved.gameId !== "tetris" || !Array.isArray(saved.state?.board)) {
      throw new Error("Tetris snapshot is invalid.");
    }
    state = structuredClone(saved.state);
    state.status = "paused";
    rng.restore(state.rngState ?? seed);
  }

  function snapshot() {
    return {
      gameId: "tetris",
      version: "1",
      capturedAt: new Date().toISOString(),
      state: structuredClone(state),
    };
  }

  reset();

  return {
    id: "tetris",
    version: "1",
    start,
    pause,
    resume,
    reset,
    move,
    rotate,
    softDrop,
    hardDrop,
    tick,
    saveState,
    restoreState,
    snapshot,
    getStatus: () => state.status,
    getScore: () => state.score,
    getState: () => structuredClone(state),
    getDimensions: () => ({ cols: COLS, rows: ROWS }),
    getColors: () => ({ ...COLORS }),
  };
}
