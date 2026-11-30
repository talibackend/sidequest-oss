import { ArcadeController, GAME_LABELS, shouldPauseForAlert } from "./games/arcade.js";

const $ = (id) => document.getElementById(id);
const controller = new ArcadeController();

let snapshot = null;
let daemonWorkspace = "";
let eventSource = null;
let reconnectTimer = null;
let activeView = "dashboard";
let selectedQuestId = null;

const QUEST_TYPES = ["review", "test", "docs", "triage", "investigate", "orientation"];
const PAUSE_CATEGORIES = [
  "clarification_required",
  "approval_required",
  "recoverable_error",
  "agent_failed",
  "agent_completed",
  "progress",
];

function setMessage(elementId, message, isError = false) {
  const element = $(elementId);
  if (!element) return;
  element.textContent = message;
  element.dataset.error = isError ? "true" : "false";
}

function text(tag, value, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = value;
  return node;
}

function showView(view) {
  activeView = view;
  for (const section of document.querySelectorAll(".view")) {
    section.hidden = section.id !== `view-${view}`;
  }
  for (const button of document.querySelectorAll("nav button[data-view]")) {
    if (button.dataset.view === view) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
  if (view === "arcade") renderArcade();
  if (view === "preferences") fillPreferences();
}

function activeQuests(next = snapshot) {
  return (next?.quests ?? []).filter(
    (quest) => quest.status === "recommended" || quest.status === "accepted",
  );
}

function fmtMinutes(value) {
  if (value === null || value === undefined) return "unknown";
  const total = Math.max(0, Math.round(value));
  const hours = Math.floor(total / 60);
  return hours > 0 ? `${hours}h${String(total % 60).padStart(2, "0")}m` : `${total}m`;
}

async function act(action, pending = "Working…") {
  setMessage("message", pending);
  const requestId = crypto.randomUUID();
  try {
    const response = await fetch("/api/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ requestId, action }),
    });
    const result = await response.json();
    if (result.ok) {
      setMessage("message", result.summary);
      render(result.snapshot);
    } else {
      setMessage("message", `${result.error.code}: ${result.error.message}`, true);
      await loadSnapshot();
    }
    return result;
  } catch {
    setMessage("message", "Could not reach the daemon.", true);
    return null;
  }
}

function render(next) {
  if (!next) return;
  snapshot = next;
  $("connection").textContent = "Connected";
  const session = next.session;
  $("session-status").textContent = session ? session.status : "none";
  $("session-workspace").textContent = session ? session.workspace : "—";
  $("session-engagement").textContent = session ? session.engagement : "idle";
  $("session-elapsed").textContent = next.wait ? fmtMinutes(next.wait.elapsedMinutes) : "—";
  $("session-remaining").textContent = next.wait
    ? next.wait.remainingMinutes === null
      ? "unknown (estimate not supplied)"
      : `~${fmtMinutes(next.wait.remainingMinutes)} (estimate)`
    : "—";
  $("session-task").textContent = session?.taskSummary ?? "—";
  $("health-daemon").textContent = next.health.daemon;
  $("health-openvisio").textContent = next.health.openvisio;
  $("health-state").textContent = next.health.state;
  $("health-recommendations").textContent = next.recommendationStatus;
  $("health-seq").textContent = String(next.seq);
  $("start-wait").disabled = Boolean(session);
  $("end-wait").disabled = !session;
  $("alert-badge").textContent =
    next.alertCounts.unresolved > 0 ? String(next.alertCounts.unresolved) : "";
  $("alert-badge").setAttribute("aria-label", `${next.alertCounts.unresolved} unresolved alerts`);

  renderQuestList();
  renderDashboardQuests();
  renderAlerts();
  fillPreferences();
  handleGameAlerts(next);
  renderArcade();
}

function questSummary(quest) {
  const meta = text(
    "span",
    `${quest.type} · ${quest.estimatedMinutes} min (${quest.estimateConfidence ?? "low"} confidence) · ${quest.conflict}${
      quest.status === "accepted" ? " · ACTIVE" : ""
    }`,
    "meta",
  );
  const item = document.createElement("li");
  const title = text("strong", quest.title);
  item.append(title, meta);
  return item;
}

function renderDashboardQuests() {
  const list = $("dashboard-quests");
  list.replaceChildren();
  const quests = activeQuests().slice(0, 3);
  if (quests.length === 0) {
    list.append(text("li", "No quests yet. Ask the agent for recommendations.", "empty"));
    return;
  }
  for (const quest of quests) list.append(questSummary(quest));
}

function renderQuestList() {
  const list = $("quest-list");
  list.replaceChildren();
  const quests = activeQuests();
  if (quests.length === 0) {
    list.append(text("li", "No valid quests right now. Refresh, or choose a break.", "empty"));
    renderQuestDetail(null);
    return;
  }
  if (!quests.some((quest) => quest.id === selectedQuestId)) {
    selectedQuestId = quests[0]?.id ?? null;
  }
  for (const quest of quests) {
    const item = questSummary(quest);
    item.dataset.questId = quest.id;
    if (quest.id === selectedQuestId) item.classList.add("selected");
    item.tabIndex = 0;
    item.setAttribute("role", "button");
    item.addEventListener("click", () => {
      selectedQuestId = quest.id;
      renderQuestList();
    });
    item.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectedQuestId = quest.id;
        renderQuestList();
      }
    });
    list.append(item);
  }
  renderQuestDetail(quests.find((quest) => quest.id === selectedQuestId) ?? quests[0]);
}

function renderQuestDetail(quest) {
  const detail = $("quest-detail");
  detail.replaceChildren();
  if (!quest) {
    detail.append(text("p", "Select a quest to see its rationale and evidence.", "empty"));
    return;
  }
  detail.append(
    text("h3", quest.title),
    text(
      "p",
      `${quest.type} · ${quest.estimatedMinutes} min (${quest.estimateConfidence ?? "low"} confidence) · ${quest.conflict}`,
      "meta",
    ),
  );
  if (quest.conflict === "read_only") {
    detail.append(
      text("p", "Read-only overlap with an agent-owned file. Do not edit it.", "warning"),
    );
  }
  if (quest.stale) detail.append(text("p", "This recommendation is stale. Refresh.", "warning"));
  detail.append(text("p", quest.summary));
  const rationale = document.createElement("ul");
  for (const line of quest.rationale ?? []) rationale.append(text("li", line));
  detail.append(text("h4", "Why this"), rationale);
  const evidence = document.createElement("ul");
  for (const anchor of (quest.evidence ?? []).slice(0, 10)) {
    evidence.append(
      text("li", `${anchor.path}${anchor.line ? `:${anchor.line}` : ""} (${anchor.tool})`),
    );
  }
  detail.append(text("h4", "Evidence"), evidence);
  detail.append(text("p", `Files: ${(quest.files ?? []).slice(0, 8).join(", ") || "—"}`, "meta"));

  const actions = document.createElement("div");
  actions.className = "actions";
  const accept = text("button", quest.status === "accepted" ? "Active" : "Accept");
  accept.type = "button";
  accept.disabled = quest.status === "accepted";
  accept.addEventListener("click", () =>
    act({ type: "accept_quest", questId: quest.id }, "Accepting quest…"),
  );
  const skip = text("button", "Skip", "secondary");
  skip.type = "button";
  skip.addEventListener("click", () => {
    const reason = $("skip-reason").value;
    act({ type: "skip_quest", questId: quest.id, reason }, "Skipping quest…");
  });
  const complete = text("button", "Complete active", "secondary");
  complete.type = "button";
  complete.disabled = quest.status !== "accepted";
  complete.addEventListener("click", () => {
    const raw = $("actual-minutes").value;
    const actualMinutes = raw === "" ? undefined : Number(raw);
    act(
      {
        type: "complete_quest",
        questId: quest.id,
        ...(actualMinutes !== undefined && Number.isFinite(actualMinutes) ? { actualMinutes } : {}),
      },
      "Completing quest…",
    );
  });
  actions.append(accept, skip, complete);
  detail.append(actions);

  const skipRow = document.createElement("label");
  skipRow.className = "inline-field";
  skipRow.append(text("span", "Skip reason"));
  const select = document.createElement("select");
  select.id = "skip-reason";
  for (const reason of ["not_relevant", "too_long", "already_done", "conflicts", "other"]) {
    const option = text("option", reason);
    option.value = reason;
    select.append(option);
  }
  skipRow.append(select);
  const minutesLabel = document.createElement("label");
  minutesLabel.className = "inline-field";
  minutesLabel.append(text("span", "Actual minutes (optional)"));
  const minutes = document.createElement("input");
  minutes.type = "number";
  minutes.id = "actual-minutes";
  minutes.min = "0";
  minutes.max = "1440";
  minutesLabel.append(minutes);
  detail.append(skipRow, minutesLabel);
}

function renderAlerts() {
  const list = $("alert-list");
  list.replaceChildren();
  const alerts = (snapshot?.alerts ?? []).filter((alert) => alert.status !== "resolved");
  if (alerts.length === 0) {
    list.append(text("li", "No alerts.", "empty"));
    return;
  }
  for (const alert of alerts) {
    const item = document.createElement("li");
    item.className = `alert alert-${alert.priority}`;
    const title = text("strong", alert.title);
    if (alert.priority === "critical") title.append(text("span", " [CRITICAL]", "critical-label"));
    const meta = text(
      "span",
      `${alert.type} · ${alert.status} · ${alert.priority} · ${new Date(alert.createdAt).toLocaleString()}`,
      "meta",
    );
    item.append(title, meta, text("p", alert.summary));
    const actions = document.createElement("div");
    actions.className = "actions";
    if (isSafeHttpUrl(alert.actionUrl)) {
      const link = text("a", "Open request", "button-link");
      link.href = alert.actionUrl;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      actions.append(link);
    }
    if (alert.status !== "dismissed") {
      const dismiss = text("button", "Dismiss", "secondary");
      dismiss.type = "button";
      dismiss.addEventListener("click", () =>
        act({ type: "dismiss_alert", alertId: alert.id }, "Dismissing alert…"),
      );
      actions.append(dismiss);
    }
    const resolve = text("button", "Resolve");
    resolve.type = "button";
    resolve.addEventListener("click", () => {
      if (
        window.confirm(
          "Resolve this alert? Confirm the underlying agent request is handled. Resolution does not resume a game.",
        )
      ) {
        act({ type: "resolve_alert", alertId: alert.id }, "Resolving alert…");
      }
    });
    actions.append(resolve);
    item.append(actions);
    list.append(item);
  }
}

function fillPreferences() {
  if (!snapshot) return;
  const prefs = snapshot.preferences;
  const form = $("preferences-form");
  form.elements.autoRecommend.checked = prefs.autoRecommend;
  form.elements.autoPauseEnabled.checked = prefs.autoPauseEnabled;
  form.elements.criticalAlwaysInterrupts.checked = prefs.criticalAlwaysInterrupts;
  form.elements.quietMode.checked = prefs.quietMode;
  form.elements.alertSoundEnabled.checked = prefs.alertSoundEnabled;
  for (const category of PAUSE_CATEGORIES) {
    const input = form.elements[`pause-${category}`];
    if (input) input.checked = Boolean(prefs.pauseCategories[category]);
  }
  form.elements.maxQuestMinutes.value = String(prefs.maxQuestMinutes);
  form.elements.notificationCadence.value = prefs.notificationCadence;
  for (const type of QUEST_TYPES) {
    const input = form.elements[`type-${type}`];
    if (input) input.checked = prefs.preferredQuestTypes.includes(type);
  }
}

async function savePreferences(event) {
  event.preventDefault();
  const form = $("preferences-form");
  const pauseCategories = {};
  for (const category of PAUSE_CATEGORIES) {
    if (category === "progress") continue;
    const key = category === "agent_completed" ? "pause-completion" : `pause-${category}`;
    pauseCategories[category] = form.elements[key].checked;
  }
  const preferredQuestTypes = QUEST_TYPES.filter((type) => form.elements[`type-${type}`].checked);
  const patch = {
    autoRecommend: form.elements.autoRecommend.checked,
    autoPauseEnabled: form.elements.autoPauseEnabled.checked,
    criticalAlwaysInterrupts: form.elements.criticalAlwaysInterrupts.checked,
    quietMode: form.elements.quietMode.checked,
    alertSoundEnabled: form.elements.alertSoundEnabled.checked,
    pauseCategories,
    maxQuestMinutes: Number(form.elements.maxQuestMinutes.value),
    notificationCadence: form.elements.notificationCadence.value,
    ...(preferredQuestTypes.length > 0 ? { preferredQuestTypes } : {}),
  };
  setMessage("preferences-message", "Saving…");
  const result = await act({ type: "update_preferences", patch }, "Saving preferences…");
  if (result?.ok) setMessage("preferences-message", result.summary);
}

function startGame(gameId) {
  const started = controller.start(gameId, { seed: (Date.now() % 100000) + 1 });
  // Existing alerts were already surfaced; only new events may pause the game.
  for (const alert of snapshot?.alerts ?? []) controller.seenEvents.add(alert.eventId);
  setMessage("game-message", "Game started. Agent events will pause it.");
  renderArcade();
  void act({ type: "set_engagement", engagement: "game", gameId }, "Starting game…");
  return started;
}

function renderArcade() {
  if (!snapshot) return;
  const state = controller.state();
  const hasGame = Boolean(state.gameId);
  $("arcade-lobby").hidden = hasGame;
  $("arcade-game").hidden = !hasGame;
  if (!hasGame) {
    if (snapshot.arcade.activeGameId) {
      setMessage(
        "game-message",
        "The previous game was lost when this page was refreshed. sideQuest does not store game snapshots; start a new game.",
        true,
      );
    }
    $("overlay").hidden = true;
    return;
  }
  $("game-title").textContent = GAME_LABELS[state.gameId] ?? state.gameId;
  $("game-status").textContent = state.status;
  $("game-score").textContent = `Score ${state.score}`;
  $("game-pause").disabled = state.status !== "playing";
  $("game-resume").hidden = state.status !== "paused";
  $("game-restart").hidden = state.status !== "paused" && !state.restoreFailed;
  setPanels(state.gameId);
  $("game-help").textContent = GAME_HELP[state.gameId] ?? "Arrow keys or WASD control the game.";
  if (state.gameId === "snake") renderSnake();
  if (state.gameId === "2048") render2048();
  if (state.gameId === "tetris") renderTetris();
  if (state.gameId === "pong") renderPong();
  if (state.gameId === "breakout") renderBreakout();
  if (state.gameId === "tictactoe") renderTicTacToe();
  renderOverlay();
}

const GAME_HELP = {
  snake: "Arrow keys or WASD change direction.",
  2048: "Arrow keys or WASD slide the board.",
  tetris: "←/→ move, ↑ rotate, ↓ soft drop, Space hard drop.",
  pong: "↑/↓ or W/S move your paddle. First to 7 wins.",
  breakout: "←/→ or A/D move the paddle. Clear every brick to advance.",
  tictactoe: "Click a cell to play X. The agent plays O.",
};

function setPanels(gameId) {
  for (const panel of ["snake", "tetris", "pong", "breakout"]) {
    $(`${panel}-wrap`).hidden = gameId !== panel;
  }
  $("board-2048").hidden = gameId !== "2048";
  $("board-ttt").hidden = gameId !== "tictactoe";
}

function canvasContext(id) {
  const canvas = $(id);
  return { canvas, context: canvas.getContext("2d") };
}

function palette() {
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  return {
    background: dark ? "#1e201f" : "#f3f3ef",
    foreground: dark ? "#7ec9ad" : "#245c4a",
    accent: dark ? "#ff9b9b" : "#9b2c2c",
    muted: dark ? "#383a38" : "#d9d9d2",
  };
}

function renderTetris() {
  const { canvas, context } = canvasContext("tetris-canvas");
  const game = controller.game;
  if (!context || !game) return;
  const state = game.getState();
  const { cols, rows } = game.getDimensions();
  const colors = palette();
  const cell = canvas.width / cols;
  context.fillStyle = colors.background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.strokeStyle = colors.muted;
  context.lineWidth = 1;
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const value = state.board[row][col];
      if (value) {
        context.fillStyle = colors.foreground;
        context.fillRect(col * cell + 1, row * cell + 1, cell - 2, cell - 2);
      } else {
        context.strokeRect(col * cell + 1, row * cell + 1, cell - 2, cell - 2);
      }
    }
  }
  if (state.active) {
    context.fillStyle = colors.accent;
    for (let row = 0; row < state.active.matrix.length; row += 1) {
      for (let col = 0; col < state.active.matrix[row].length; col += 1) {
        if (!state.active.matrix[row][col]) continue;
        const x = state.active.x + col;
        const y = state.active.y + row;
        if (y >= 0) context.fillRect(x * cell + 1, y * cell + 1, cell - 2, cell - 2);
      }
    }
  }
}

function renderPong() {
  const { canvas, context } = canvasContext("pong-canvas");
  const game = controller.game;
  if (!context || !game) return;
  const state = game.getState();
  const dims = game.getDimensions();
  const colors = palette();
  context.fillStyle = colors.background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.setLineDash([8, 10]);
  context.strokeStyle = colors.muted;
  context.beginPath();
  context.moveTo(canvas.width / 2, 0);
  context.lineTo(canvas.width / 2, canvas.height);
  context.stroke();
  context.setLineDash([]);
  context.fillStyle = colors.foreground;
  context.fillRect(0, state.playerY, dims.paddleWidth, dims.paddleHeight);
  context.fillRect(canvas.width - dims.paddleWidth, state.aiY, dims.paddleWidth, dims.paddleHeight);
  context.fillStyle = colors.accent;
  context.beginPath();
  context.arc(state.ball.x, state.ball.y, dims.ballSize / 2, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = colors.foreground;
  context.font = "bold 24px ui-sans-serif, system-ui, sans-serif";
  context.fillText(`${state.score.player} : ${state.score.ai}`, canvas.width / 2 - 34, 34);
}

function renderBreakout() {
  const { canvas, context } = canvasContext("breakout-canvas");
  const game = controller.game;
  if (!context || !game) return;
  const state = game.getState();
  const dims = game.getDimensions();
  const colors = palette();
  context.fillStyle = colors.background;
  context.fillRect(0, 0, canvas.width, canvas.height);
  for (let row = 0; row < dims.rows; row += 1) {
    for (let col = 0; col < dims.cols; col += 1) {
      if (!state.bricks[row][col]) continue;
      const left = dims.brickGap + col * (dims.brickWidth + dims.brickGap);
      const top = dims.brickTop + row * (dims.brickHeight + dims.brickGap);
      context.fillStyle = colors.foreground;
      context.fillRect(left, top, dims.brickWidth, dims.brickHeight);
    }
  }
  context.fillStyle = colors.foreground;
  context.fillRect(state.paddleX, canvas.height - 30, dims.paddleWidth, dims.paddleHeight);
  context.fillStyle = colors.accent;
  context.beginPath();
  context.arc(state.ball.x, state.ball.y, dims.ballSize / 2, 0, Math.PI * 2);
  context.fill();
  context.fillStyle = colors.foreground;
  context.font = "bold 18px ui-sans-serif, system-ui, sans-serif";
  context.fillText(`Score ${state.score} · Lives ${state.lives}`, 12, 30);
}

function renderTicTacToe() {
  const board = $("board-ttt");
  const game = controller.game;
  if (!game) return;
  const state = game.getState();
  board.replaceChildren();
  state.board.forEach((value, index) => {
    const cell = document.createElement("button");
    cell.type = "button";
    cell.className = "ttt-cell";
    cell.textContent = value;
    cell.setAttribute("aria-label", `Cell ${index + 1}${value ? `: ${value}` : ": empty"}`);
    cell.disabled = Boolean(value) || state.status !== "playing";
    cell.addEventListener("click", () => {
      game.move(index);
      renderArcade();
    });
    board.append(cell);
  });
  if (state.status === "ended") {
    setMessage(
      "game-message",
      state.winner === "draw"
        ? "Draw. Restart to play again."
        : state.winner === "X"
          ? "You win. Restart to play again."
          : "Agent wins. Restart to play again.",
    );
  }
}

function renderSnake() {
  const canvas = $("snake-canvas");
  const context = canvas.getContext("2d");
  const game = controller.game;
  if (!context || !game) return;
  const state = game.getState();
  const { cols } = game.getDimensions();
  const cell = canvas.width / cols;
  const dark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  context.fillStyle = dark ? "#1e201f" : "#f3f3ef";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.fillStyle = dark ? "#7ec9ad" : "#245c4a";
  for (const part of state.snake) {
    context.fillRect(part.x * cell + 1, part.y * cell + 1, cell - 2, cell - 2);
  }
  context.fillStyle = dark ? "#ff9b9b" : "#9b2c2c";
  context.fillRect(state.food.x * cell + 3, state.food.y * cell + 3, cell - 6, cell - 6);
}

function render2048() {
  const board = $("board-2048");
  const game = controller.game;
  if (!game) return;
  const state = game.getState();
  board.replaceChildren();
  for (const row of state.board) {
    for (const value of row) {
      const cell = document.createElement("div");
      cell.className = `tile tile-${value || 0}`;
      cell.textContent = value === 0 ? "" : String(value);
      board.append(cell);
    }
  }
}

function renderOverlay() {
  const state = controller.state();
  const alert = state.overlay;
  const overlay = $("overlay");
  if (!alert) {
    overlay.hidden = true;
    return;
  }
  overlay.hidden = false;
  $("overlay-priority").textContent = `${alert.priority.toUpperCase()} · ${alert.type}`;
  $("overlay-title").textContent = alert.title;
  $("overlay-summary").textContent = alert.summary ?? "";
  const review = $("overlay-review");
  if (isSafeHttpUrl(alert.actionUrl)) {
    review.href = alert.actionUrl;
    review.hidden = false;
  } else {
    review.hidden = true;
    review.removeAttribute("href");
  }
  if (state.queue.length > 1) {
    $("overlay-priority").textContent += ` · ${state.queue.length} queued`;
  }
  window.setTimeout(() => $("overlay-dismiss").focus(), 0);
}

function handleGameAlerts(next) {
  if (!controller.gameId) return;
  for (const alert of next.alerts) {
    if (alert.status === "resolved" || alert.status === "dismissed") continue;
    if (controller.seenEvents.has(alert.eventId)) continue;
    if (!shouldPauseForAlert(alert, next.preferences)) {
      controller.seenEvents.add(alert.eventId);
      continue;
    }
    const outcome = controller.handleAlert(alert, next.preferences);
    if (outcome.paused) {
      setMessage(
        "game-message",
        "An agent event paused the game. Dismissing the overlay does not resolve the alert.",
      );
    }
  }
}

function isSafeHttpUrl(value) {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

async function loadHealth() {
  try {
    const response = await fetch("/api/health", { headers: { Accept: "application/json" } });
    const body = await response.json();
    if (body.health?.workspace) daemonWorkspace = body.health.workspace;
  } catch {
    // The snapshot connection reports unreachable state.
  }
}

async function loadSnapshot() {
  try {
    const response = await fetch("/api/snapshot", { headers: { Accept: "application/json" } });
    if (response.status === 401) {
      window.location.assign("/");
      return;
    }
    const body = await response.json();
    if (body.snapshot) render(body.snapshot);
  } catch {
    $("connection").textContent = "Daemon unreachable";
  }
}

function connect() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource("/api/events");
  eventSource.addEventListener("snapshot", (event) => {
    render(JSON.parse(event.data));
  });
  eventSource.addEventListener("action-result", (event) => {
    const result = JSON.parse(event.data);
    if (result.ok) render(result.snapshot);
  });
  eventSource.onerror = () => {
    $("connection").textContent = "Reconnecting…";
    eventSource.close();
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connect, 1500);
  };
}

function wireEvents() {
  for (const button of document.querySelectorAll("nav button[data-view]")) {
    button.addEventListener("click", () => showView(button.dataset.view));
  }
  for (const button of document.querySelectorAll("button[data-game]")) {
    button.addEventListener("click", () => startGame(button.dataset.game));
  }
  $("start-wait").addEventListener("click", () => {
    act({
      type: "start_wait",
      input: {
        workspace: snapshot?.session?.workspace ?? daemonWorkspace,
        filesInFlight: [],
      },
    });
  });
  $("end-wait").addEventListener("click", () => act({ type: "end_wait" }));
  $("refresh-quests").addEventListener("click", () =>
    act({ type: "recommend", input: { refresh: true } }, "Refreshing recommendations…"),
  );
  $("preferences-form").addEventListener("submit", savePreferences);
  $("reset-preferences").addEventListener("click", () => {
    if (window.confirm("Reset all preferences to defaults?")) {
      act({ type: "reset_preferences" }, "Resetting preferences…").then((result) => {
        if (result?.ok) setMessage("preferences-message", result.summary);
      });
    }
  });
  $("game-pause").addEventListener("click", () => {
    controller.pauseByUser();
    renderArcade();
  });
  $("game-resume").addEventListener("click", () => {
    const result = controller.resume();
    if (!result.ok) {
      setMessage(
        "game-message",
        "Could not restore the game. It stays paused; restart explicitly if you want to continue.",
        true,
      );
    }
    renderArcade();
  });
  $("game-restart").addEventListener("click", () => {
    if (window.confirm("Restart the game? The preserved state will be discarded.")) {
      controller.restart();
      renderArcade();
    }
  });
  $("game-exit").addEventListener("click", () => {
    controller.stop();
    renderArcade();
    act({ type: "set_engagement", engagement: "idle" }, "Exiting game…");
  });
  $("overlay-dismiss").addEventListener("click", () => {
    controller.dismissOverlay();
    renderOverlay();
    renderArcade();
  });
  $("overlay").addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      controller.dismissOverlay();
      renderOverlay();
      renderArcade();
      return;
    }
    if (event.key === "Tab") {
      const focusable = $("overlay").querySelectorAll("a:not([hidden]), button:not([hidden])");
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    }
  });

  window.addEventListener("keydown", (event) => {
    if (activeView !== "arcade") return;
    if (controller.state().status !== "playing") return;
    const game = controller.game;
    if (!game) return;
    const key = event.key;
    const lower = key.toLowerCase();

    if (controller.gameId === "2048") {
      const direction = {
        ArrowUp: "up",
        ArrowDown: "down",
        ArrowLeft: "left",
        ArrowRight: "right",
        w: "up",
        s: "down",
        a: "left",
        d: "right",
      }[key];
      if (!direction) return;
      event.preventDefault();
      game.move(direction);
      renderArcade();
      return;
    }

    if (controller.gameId === "tetris") {
      if (key === "ArrowLeft" || lower === "a") game.move(-1);
      else if (key === "ArrowRight" || lower === "d") game.move(1);
      else if (key === "ArrowUp" || lower === "w") game.rotate();
      else if (key === "ArrowDown" || lower === "s") game.softDrop();
      else if (key === " ") game.hardDrop();
      else return;
      event.preventDefault();
      renderArcade();
      return;
    }

    if (controller.gameId === "pong") {
      if (key === "ArrowUp" || lower === "w") game.movePlayer("up");
      else if (key === "ArrowDown" || lower === "s") game.movePlayer("down");
      else return;
      event.preventDefault();
      renderArcade();
      return;
    }

    if (controller.gameId === "breakout") {
      if (key === "ArrowLeft" || lower === "a") game.movePaddle("left");
      else if (key === "ArrowRight" || lower === "d") game.movePaddle("right");
      else return;
      event.preventDefault();
      renderArcade();
      return;
    }

    if (controller.gameId === "snake") {
      const direction = {
        ArrowUp: "up",
        ArrowDown: "down",
        ArrowLeft: "left",
        ArrowRight: "right",
        w: "up",
        s: "down",
        a: "left",
        d: "right",
      }[key];
      if (!direction) return;
      event.preventDefault();
      game.setDirection(direction);
    }
  });

  let tetrisAccumulator = 0;
  window.setInterval(() => {
    if (controller.state().status !== "playing" || !controller.game) return;
    const id = controller.gameId;
    if (id === "tetris") {
      tetrisAccumulator += 130;
      if (tetrisAccumulator < 520) return;
      tetrisAccumulator = 0;
      controller.game.tick();
    } else if (id === "snake" || id === "pong" || id === "breakout") {
      controller.game.step();
    } else {
      return;
    }
    renderArcade();
  }, 130);
}

wireEvents();
loadHealth();
loadSnapshot();
connect();
