const LINES = [
  [0, 1, 2],
  [3, 4, 5],
  [6, 7, 8],
  [0, 3, 6],
  [1, 4, 7],
  [2, 5, 8],
  [0, 4, 8],
  [2, 4, 6],
];

export function createTicTacToeGame(options = {}) {
  const startingPlayer = options.startingPlayer === "O" ? "O" : "X";
  let state = initialState();

  function initialState() {
    return {
      board: Array.from({ length: 9 }, () => ""),
      turn: startingPlayer,
      status: "ready",
      winner: null,
      draws: 0,
      games: 0,
    };
  }

  function reset() {
    state = initialState();
    return snapshot();
  }

  function start() {
    if (state.status === "ready" || state.status === "ended") reset();
    state.status = "playing";
    if (state.turn === "O") aiMove();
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

  function move(index) {
    if (state.status !== "playing") return snapshot();
    if (!Number.isInteger(index) || index < 0 || index > 8) return snapshot();
    if (state.board[index] || state.turn !== "X") return snapshot();
    place(index, "X");
    if (state.status === "playing") aiMove();
    return snapshot();
  }

  function aiMove() {
    if (state.status !== "playing" || state.turn !== "O") return;
    const index = chooseAiMove();
    if (index !== null) place(index, "O");
  }

  function chooseAiMove() {
    return (
      winningMove("O") ??
      winningMove("X") ??
      free(4) ??
      [0, 2, 6, 8].find(free) ??
      [1, 3, 5, 7].find(free) ??
      null
    );
  }

  function winningMove(player) {
    for (const line of LINES) {
      const values = line.map((index) => state.board[index]);
      const playerCount = values.filter((value) => value === player).length;
      const emptyCount = values.filter((value) => value === "").length;
      if (playerCount === 2 && emptyCount === 1) {
        return line.find((index) => state.board[index] === "") ?? null;
      }
    }
    return null;
  }

  function free(index) {
    return state.board[index] === "" ? index : undefined;
  }

  function place(index, player) {
    state.board[index] = player;
    const winner = winnerOf(state.board);
    if (winner) {
      state.status = "ended";
      state.winner = winner;
      state.games += 1;
      if (winner === "draw") state.draws += 1;
      return;
    }
    state.turn = player === "X" ? "O" : "X";
  }

  function winnerOf(board) {
    for (const [a, b, c] of LINES) {
      if (board[a] && board[a] === board[b] && board[a] === board[c]) return board[a];
    }
    return board.every((cell) => cell !== "") ? "draw" : null;
  }

  function saveState() {
    return snapshot();
  }

  function restoreState(saved) {
    if (!saved || saved.gameId !== "tictactoe" || !Array.isArray(saved.state?.board)) {
      throw new Error("Tic-Tac-Toe snapshot is invalid.");
    }
    state = structuredClone(saved.state);
    state.status = "paused";
  }

  function snapshot() {
    return {
      gameId: "tictactoe",
      version: "1",
      capturedAt: new Date().toISOString(),
      state: structuredClone(state),
    };
  }

  return {
    id: "tictactoe",
    version: "1",
    start,
    pause,
    resume,
    reset,
    move,
    saveState,
    restoreState,
    snapshot,
    getStatus: () => state.status,
    getScore: () => (state.winner === "X" ? 1 : 0),
    getState: () => structuredClone(state),
    getDimensions: () => ({ size: 3 }),
  };
}
