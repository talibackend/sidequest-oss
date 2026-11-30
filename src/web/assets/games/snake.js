import { createRng } from "./rng.js";

const DIRECTION = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};

export function createSnakeGame(options = {}) {
  const cols = options.cols ?? 16;
  const rows = options.rows ?? 16;
  const seed = options.seed ?? 1;
  let rng = createRng(seed);
  let state = initialState();

  function initialState() {
    const snake = [{ x: Math.floor(cols / 2), y: Math.floor(rows / 2) }];
    return {
      snake,
      direction: "right",
      pendingDirection: "right",
      food: { x: 2, y: 2 },
      score: 0,
      tick: 0,
      status: "ready",
      rngState: rng.save(),
    };
  }

  function placeFood() {
    for (let attempt = 0; attempt < cols * rows; attempt += 1) {
      const candidate = { x: rng.int(cols), y: rng.int(rows) };
      if (!state.snake.some((part) => part.x === candidate.x && part.y === candidate.y)) {
        return candidate;
      }
    }
    return { x: 0, y: 0 };
  }

  function reset() {
    rng = createRng(seed);
    state = initialState();
    state.food = placeFood();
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

  function setDirection(direction) {
    if (!DIRECTION[direction] || state.status !== "playing") return;
    const current = DIRECTION[state.direction];
    const next = DIRECTION[direction];
    if (current.x + next.x === 0 && current.y + next.y === 0) return;
    state.pendingDirection = direction;
  }

  function step() {
    if (state.status !== "playing") return snapshot();
    state.direction = state.pendingDirection;
    const delta = DIRECTION[state.direction];
    const head = state.snake[0];
    if (!head) return snapshot();
    const next = {
      x: (head.x + delta.x + cols) % cols,
      y: (head.y + delta.y + rows) % rows,
    };
    const ate = next.x === state.food.x && next.y === state.food.y;
    const body = ate ? state.snake : state.snake.slice(0, -1);
    if (body.some((part) => part.x === next.x && part.y === next.y)) {
      state.status = "ended";
      state.rngState = rng.save();
      return snapshot();
    }
    state.snake = [next, ...body];
    state.tick += 1;
    if (ate) {
      state.score += 1;
      state.food = placeFood();
    }
    state.rngState = rng.save();
    return snapshot();
  }

  function saveState() {
    return snapshot();
  }

  function restoreState(snapshot) {
    if (!snapshot || snapshot.gameId !== "snake" || !Array.isArray(snapshot.state?.snake)) {
      throw new Error("Snake snapshot is invalid.");
    }
    state = structuredClone(snapshot.state);
    state.status = "paused";
    rng.restore(state.rngState ?? seed);
  }

  function snapshot() {
    return {
      gameId: "snake",
      version: "1",
      capturedAt: new Date().toISOString(),
      state: structuredClone(state),
    };
  }

  reset();

  return {
    id: "snake",
    version: "1",
    start,
    pause,
    resume,
    step,
    setDirection,
    saveState,
    restoreState,
    reset,
    snapshot,
    getStatus: () => state.status,
    getScore: () => state.score,
    getState: () => structuredClone(state),
    getDimensions: () => ({ cols, rows }),
  };
}
