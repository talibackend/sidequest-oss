const WIDTH = 640;
const HEIGHT = 420;
const PADDLE_WIDTH = 96;
const PADDLE_HEIGHT = 12;
const BALL_SIZE = 10;
const COLS = 8;
const ROWS = 5;
const BRICK_GAP = 4;
const BRICK_TOP = 48;
const BRICK_HEIGHT = 22;
const PADDLE_SPEED = 32;

export function createBreakoutGame(options = {}) {
  const seed = options.seed ?? 1;
  const brickWidth = (WIDTH - BRICK_GAP * (COLS + 1)) / COLS;
  let state = initialState();

  function initialState() {
    return {
      width: WIDTH,
      height: HEIGHT,
      paddleX: WIDTH / 2 - PADDLE_WIDTH / 2,
      ball: { x: WIDTH / 2, y: HEIGHT - 70, vx: seed % 2 === 0 ? 3.6 : -3.6, vy: -4.2 },
      bricks: Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => true)),
      score: 0,
      lives: 3,
      level: 1,
      status: "ready",
      seed,
    };
  }

  function reset() {
    state = initialState();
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

  function movePaddle(direction) {
    if (state.status !== "playing") return snapshot();
    const delta = direction === "left" ? -PADDLE_SPEED : direction === "right" ? PADDLE_SPEED : 0;
    state.paddleX = clamp(state.paddleX + delta, 0, WIDTH - PADDLE_WIDTH);
    return snapshot();
  }

  function step() {
    if (state.status !== "playing") return snapshot();
    const ball = state.ball;
    ball.x += ball.vx;
    ball.y += ball.vy;

    if (ball.x <= BALL_SIZE / 2) {
      ball.x = BALL_SIZE / 2;
      ball.vx = Math.abs(ball.vx);
    } else if (ball.x >= WIDTH - BALL_SIZE / 2) {
      ball.x = WIDTH - BALL_SIZE / 2;
      ball.vx = -Math.abs(ball.vx);
    }
    if (ball.y <= BALL_SIZE / 2) {
      ball.y = BALL_SIZE / 2;
      ball.vy = Math.abs(ball.vy);
    }

    if (
      ball.vy > 0 &&
      ball.y >= HEIGHT - 30 - BALL_SIZE / 2 &&
      ball.y <= HEIGHT - 18 + BALL_SIZE / 2
    ) {
      if (ball.x >= state.paddleX && ball.x <= state.paddleX + PADDLE_WIDTH) {
        ball.y = HEIGHT - 30 - BALL_SIZE / 2;
        ball.vy = -Math.abs(ball.vy);
        ball.vx += (ball.x - (state.paddleX + PADDLE_WIDTH / 2)) / 20;
      }
    }

    hitBrick(ball);

    if (ball.y > HEIGHT + BALL_SIZE) {
      state.lives -= 1;
      if (state.lives <= 0) {
        state.status = "ended";
      } else {
        resetBall();
      }
    }

    if (state.bricks.every((row) => row.every((brick) => !brick))) {
      state.level += 1;
      state.bricks = Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => true));
      resetBall();
    }

    state.ball.vx = clamp(state.ball.vx, -7, 7);
    state.ball.vy = clamp(state.ball.vy, -7, 7);
    return snapshot();
  }

  function hitBrick(ball) {
    for (let row = 0; row < ROWS; row += 1) {
      for (let col = 0; col < COLS; col += 1) {
        if (!state.bricks[row][col]) continue;
        const left = BRICK_GAP + col * (brickWidth + BRICK_GAP);
        const right = left + brickWidth;
        const top = BRICK_TOP + row * (BRICK_HEIGHT + BRICK_GAP);
        const bottom = top + BRICK_HEIGHT;
        if (
          ball.x + BALL_SIZE / 2 >= left &&
          ball.x - BALL_SIZE / 2 <= right &&
          ball.y + BALL_SIZE / 2 >= top &&
          ball.y - BALL_SIZE / 2 <= bottom
        ) {
          state.bricks[row][col] = false;
          state.score += 10 * state.level;
          ball.vy = -ball.vy;
          return;
        }
      }
    }
  }

  function resetBall() {
    state.paddleX = WIDTH / 2 - PADDLE_WIDTH / 2;
    state.ball = {
      x: WIDTH / 2,
      y: HEIGHT - 70,
      vx: state.seed % 2 === 0 ? 3.6 : -3.6,
      vy: -4.2,
    };
  }

  function saveState() {
    return snapshot();
  }

  function restoreState(saved) {
    if (!saved || saved.gameId !== "breakout" || !Array.isArray(saved.state?.bricks)) {
      throw new Error("Breakout snapshot is invalid.");
    }
    state = structuredClone(saved.state);
    state.status = "paused";
  }

  function snapshot() {
    return {
      gameId: "breakout",
      version: "1",
      capturedAt: new Date().toISOString(),
      state: structuredClone(state),
    };
  }

  return {
    id: "breakout",
    version: "1",
    start,
    pause,
    resume,
    reset,
    step,
    movePaddle,
    saveState,
    restoreState,
    snapshot,
    getStatus: () => state.status,
    getScore: () => state.score,
    getState: () => structuredClone(state),
    getDimensions: () => ({
      width: WIDTH,
      height: HEIGHT,
      paddleWidth: PADDLE_WIDTH,
      paddleHeight: PADDLE_HEIGHT,
      ballSize: BALL_SIZE,
      cols: COLS,
      rows: ROWS,
      brickGap: BRICK_GAP,
      brickTop: BRICK_TOP,
      brickHeight: BRICK_HEIGHT,
      brickWidth,
    }),
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
