import { createRng } from "./rng.js";

const SIZE = 4;

export function create2048Game(options = {}) {
  const seed = options.seed ?? 1;
  let rng = createRng(seed);
  let state = {
    board: emptyBoard(),
    score: 0,
    status: "ready",
    rngState: rng.save(),
    moves: 0,
  };

  function emptyBoard() {
    return Array.from({ length: SIZE }, () => Array.from({ length: SIZE }, () => 0));
  }

  function addRandomTile() {
    const empty = [];
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        if (state.board[row][col] === 0) empty.push({ row, col });
      }
    }
    if (empty.length === 0) return;
    const slot = empty[rng.int(empty.length)];
    if (!slot) return;
    state.board[slot.row][slot.col] = rng.next() < 0.9 ? 2 : 4;
  }

  function reset() {
    rng = createRng(seed);
    state = {
      board: emptyBoard(),
      score: 0,
      status: "ready",
      rngState: rng.save(),
      moves: 0,
    };
    addRandomTile();
    addRandomTile();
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

  function move(direction) {
    if (state.status !== "playing") return snapshot();
    const before = JSON.stringify(state.board);
    const vector =
      direction === "left"
        ? { row: 0, col: -1 }
        : direction === "right"
          ? { row: 0, col: 1 }
          : direction === "up"
            ? { row: -1, col: 0 }
            : direction === "down"
              ? { row: 1, col: 0 }
              : null;
    if (!vector) return snapshot();

    const next = emptyBoard();
    let gained = 0;
    for (let line = 0; line < SIZE; line += 1) {
      const values = readLine(line, direction).filter((value) => value !== 0);
      const merged = [];
      for (let index = 0; index < values.length; index += 1) {
        const value = values[index];
        if (value !== undefined && value === values[index + 1]) {
          merged.push(value * 2);
          gained += value * 2;
          index += 1;
        } else if (value !== undefined) {
          merged.push(value);
        }
      }
      while (merged.length < SIZE) merged.push(0);
      writeLine(next, line, direction, merged);
    }
    state.board = next;
    state.score += gained;
    if (JSON.stringify(state.board) !== before) {
      state.moves += 1;
      addRandomTile();
      if (!hasMoves()) state.status = "ended";
    }
    state.rngState = rng.save();
    return snapshot();
  }

  function readLine(line, direction) {
    const values = [];
    for (let index = 0; index < SIZE; index += 1) {
      if (direction === "left") values.push(state.board[line][index]);
      else if (direction === "right") values.push(state.board[line][SIZE - 1 - index]);
      else if (direction === "up") values.push(state.board[index][line]);
      else values.push(state.board[SIZE - 1 - index][line]);
    }
    return values;
  }

  function writeLine(board, line, direction, values) {
    for (let index = 0; index < SIZE; index += 1) {
      if (direction === "left") board[line][index] = values[index];
      else if (direction === "right") board[line][SIZE - 1 - index] = values[index];
      else if (direction === "up") board[index][line] = values[index];
      else board[SIZE - 1 - index][line] = values[index];
    }
  }

  function hasMoves() {
    for (let row = 0; row < SIZE; row += 1) {
      for (let col = 0; col < SIZE; col += 1) {
        const value = state.board[row][col];
        if (value === 0) return true;
        if (col + 1 < SIZE && state.board[row][col + 1] === value) return true;
        if (row + 1 < SIZE && state.board[row + 1][col] === value) return true;
      }
    }
    return false;
  }

  function saveState() {
    return snapshot();
  }

  function restoreState(snapshot) {
    if (!snapshot || snapshot.gameId !== "2048" || !Array.isArray(snapshot.state?.board)) {
      throw new Error("2048 snapshot is invalid.");
    }
    state = structuredClone(snapshot.state);
    state.status = "paused";
    rng.restore(state.rngState ?? seed);
  }

  function snapshot() {
    return {
      gameId: "2048",
      version: "1",
      capturedAt: new Date().toISOString(),
      state: structuredClone(state),
    };
  }

  reset();

  return {
    id: "2048",
    version: "1",
    start,
    pause,
    resume,
    move,
    saveState,
    restoreState,
    reset,
    snapshot,
    getStatus: () => state.status,
    getScore: () => state.score,
    getState: () => structuredClone(state),
    getSize: () => SIZE,
  };
}
