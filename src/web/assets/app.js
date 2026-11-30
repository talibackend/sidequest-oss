const $ = (id) => document.getElementById(id);

let snapshot = null;
let daemonWorkspace = "";
let eventSource = null;
let reconnectTimer = null;

function setMessage(message, isError = false) {
  const element = $("message");
  element.textContent = message;
  element.dataset.error = isError ? "true" : "false";
}

function renderAlerts(alerts) {
  const list = $("alert-list");
  list.replaceChildren();
  const visible = alerts.filter(
    (alert) =>
      alert.status === "pending" || alert.status === "seen" || alert.status === "dismissed",
  );
  if (visible.length === 0) {
    const item = document.createElement("li");
    item.className = "empty";
    item.textContent = "No alerts.";
    list.append(item);
    return;
  }
  for (const alert of visible) {
    const item = document.createElement("li");
    item.className = `alert alert-${alert.priority}`;
    const title = document.createElement("strong");
    title.textContent = alert.title;
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = `${alert.type} · ${alert.status} · ${alert.priority}`;
    const summary = document.createElement("p");
    summary.textContent = alert.summary;
    item.append(title, meta, summary);
    list.append(item);
  }
}

function render(next) {
  snapshot = next;
  $("connection").textContent = "Connected";
  $("session-status").textContent = snapshot.session ? snapshot.session.status : "none";
  $("session-workspace").textContent = snapshot.session ? snapshot.session.workspace : "—";
  $("session-engagement").textContent = snapshot.session ? snapshot.session.engagement : "idle";
  $("session-started").textContent = snapshot.session
    ? new Date(snapshot.session.startedAt).toLocaleString()
    : "—";
  $("health-daemon").textContent = snapshot.health.daemon;
  $("health-openvisio").textContent = snapshot.health.openvisio;
  $("health-state").textContent = snapshot.health.state;
  $("health-alerts").textContent = String(snapshot.arcade.unresolvedCount);
  $("health-seq").textContent = String(snapshot.seq);
  $("start-wait").disabled = Boolean(snapshot.session);
  $("end-wait").disabled = !snapshot.session;
  $("toggle-quiet").textContent = snapshot.preferences.quietMode
    ? "Quiet mode: on"
    : "Quiet mode: off";
  renderAlerts(snapshot.alerts);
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

async function act(action) {
  const requestId = crypto.randomUUID();
  try {
    const response = await fetch("/api/actions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ requestId, action }),
    });
    const result = await response.json();
    if (result.ok) {
      setMessage(result.summary);
      render(result.snapshot);
    } else {
      setMessage(`${result.error.code}: ${result.error.message}`, true);
      await loadSnapshot();
    }
  } catch {
    setMessage("Could not reach the daemon.", true);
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

$("toggle-quiet").addEventListener("click", () => {
  const quietMode = !(snapshot?.preferences?.quietMode ?? false);
  act({ type: "update_preferences", patch: { quietMode } });
});

loadHealth();
loadSnapshot();
connect();
