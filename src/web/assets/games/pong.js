const WIDTH = 640;
const HEIGHT = 360;
const PADDLE_WIDTH = 12;
const PADDLE_HEIGHT = 72;
const BALL_SIZE = 10;
const PLAYER_SPEED = 26;
const AI_SPEED = 4.2;

export function createPongGame(options = {}) {
  const seed = options.seed ?? 1;
  const difficulty = options.difficulty === "easy" ? 0.65 : 1;
  let state = initialState();

  function initialState() {
    return {
      width: WIDTH,
      height: HEIGHT,
      playerY: HEIGHT / 2 - PADDLE_HEIGHT / 2,
      aiY: HEIGHT / 2 - PADDLE_HEIGHT / 2,
      ball: { x: WIDTH / 2, y: HEIGHT / 2, vx: seed % 2 === 0 ? 4.4 : -4.4, vy: 2.2 },
      score: { player: 0, ai: 0 },
      rally: 0,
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

  function movePlayer(direction) {
    if (state.status !== "playing") return snapshot();
    const delta = direction === "up" ? -PLAYER_SPEED : direction === "down" ? PLAYER_SPEED : 0;
    state.playerY = clamp(state.playerY + delta, 0, HEIGHT - PADDLE_HEIGHT);
    return snapshot();
  }

  function step() {
    if (state.status !== "playing") return snapshot();
    state.rally += 1;

    // Simple capped AI: follow the ball, never teleport.
    const target = state.ball.y - PADDLE_HEIGHT / 2;
    if (state.ball.vx > 0) {
      const diff = target - state.aiY;
      state.aiY = clamp(
        state.aiY + clamp(diff, -AI_SPEED * difficulty, AI_SPEED * difficulty),
        0,
        HEIGHT - PADDLE_HEIGHT,
      );
    }

    const ball = state.ball;
    ball.x += ball.vx;
    ball.y += ball.vy;

    if (ball.y <= BALL_SIZE / 2) {
      ball.y = BALL_SIZE / 2;
      ball.vy = Math.abs(ball.vy);
    } else if (ball.y >= HEIGHT - BALL_SIZE / 2) {
      ball.y = HEIGHT - BALL_SIZE / 2;
      ball.vy = -Math.abs(ball.vy);
    }

    if (ball.vx < 0 && ball.x <= PADDLE_WIDTH + BALL_SIZE / 2) {
      if (ball.y >= state.playerY && ball.y <= state.playerY + PADDLE_HEIGHT) {
        ball.x = PADDLE_WIDTH + BALL_SIZE / 2;
        ball.vx = Math.abs(ball.vx) * 1.04;
        ball.vy += (ball.y - (state.playerY + PADDLE_HEIGHT / 2)) / 12;
      } else if (ball.x <= 0) {
        scorePoint("ai");
      }
    } else if (ball.vx > 0 && ball.x >= WIDTH - PADDLE_WIDTH - BALL_SIZE / 2) {
      if (ball.y >= state.aiY && ball.y <= state.aiY + PADDLE_HEIGHT) {
        ball.x = WIDTH - PADDLE_WIDTH - BALL_SIZE / 2;
        ball.vx = -Math.abs(ball.vx) * 1.04;
        ball.vy += (ball.y - (state.aiY + PADDLE_HEIGHT / 2)) / 12;
      } else if (ball.x >= WIDTH) {
        scorePoint("player");
      }
    }

    ball.vy = clamp(ball.vy, -7, 7);
    if (state.score.player >= 7 || state.score.ai >= 7) {
      state.status = "ended";
    }
    return snapshot();
  }

  function scorePoint(who) {
    state.score[who] += 1;
    state.rally = 0;
    const direction = who === "player" ? -1 : 1;
    state.ball = {
      x: WIDTH / 2,
      y: HEIGHT / 2,
      vx: 4.4 * direction,
      vy: seed % 2 === 0 ? 2.2 : -2.2,
    };
  }

  function saveState() {
    return snapshot();
  }

  function restoreState(saved) {
    if (!saved || saved.gameId !== "pong" || !saved.state?.ball) {
      throw new Error("Pong snapshot is invalid.");
    }
    state = structuredClone(saved.state);
    state.status = "paused";
  }

  function snapshot() {
    return {
      gameId: "pong",
      version: "1",
      capturedAt: new Date().toISOString(),
      state: structuredClone(state),
    };
  }

  return {
    id: "pong",
    version: "1",
    start,
    pause,
    resume,
    reset,
    step,
    movePlayer,
    saveState,
    restoreState,
    snapshot,
    getStatus: () => state.status,
    getScore: () => state.score.player,
    getState: () => structuredClone(state),
    getDimensions: () => ({
      width: WIDTH,
      height: HEIGHT,
      paddleWidth: PADDLE_WIDTH,
      paddleHeight: PADDLE_HEIGHT,
      ballSize: BALL_SIZE,
    }),
  };
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}
