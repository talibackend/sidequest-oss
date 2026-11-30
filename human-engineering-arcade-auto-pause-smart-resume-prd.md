# Product Requirements Document: Engineering Arcade Auto-Pause & Smart Resume

**Product:** Human Engineering\
**Feature:** Engineering Arcade --- Agent-aware Auto-Pause & Smart
Resume\
**Status:** Draft\
**Version:** 1.0\
**Date:** 30 November 2026

------------------------------------------------------------------------

## 1. Overview

Human Engineering helps engineers make better use of the time while AI
coding agents work. Engineers can choose to take on independent work
recommended by an agent or take a break in the Engineering Arcade.

The Arcade must not cause engineers to miss important agent events. This
feature connects the arcade experience to Human Engineering's agent
activity and notification system. When an agent needs human attention,
an active game can be paused automatically and an actionable alert
displayed. Once the engineer has handled the request, the product offers
**Smart Resume**: the engineer can return to the exact game state they
left, without the game unexpectedly restarting.

The feature should make interruptions predictable, preserve game
progress, and keep the engineer in control.

## 2. Problem

An engineer playing a game while an agent works may miss an important
event, such as a clarification request, approval request, or execution
failure. A normal notification can be overlooked, while pausing for
every progress update would be disruptive.

The product needs to: - Interrupt gameplay only when an event genuinely
requires attention. - Preserve the current game state when an
interruption occurs. - Make the agent's request easy to review and act
on. - Give the engineer an explicit choice about when to resume
playing. - Keep notifications available even if the engineer dismisses
the interruption overlay.

## 3. Goals

1.  Prevent engineers from missing actionable agent events while using
    the Arcade.
2.  Automatically pause supported games for configured event priorities.
3.  Preserve the game state, score, and relevant session information.
4.  Provide a clear path from an alert to the agent task or request.
5.  Offer Smart Resume after the engineer has handled or dismissed the
    interruption.
6.  Give engineers control over which event types cause automatic
    pauses
7.  Ensure agent notifications remain available regardless of the
    current game state.

## 4. Non-goals

The first release will not: - Automatically answer an agent's question
or approve an operation on the engineer's behalf. - Terminate or restart
a game when an agent event arrives. - Pause games for routine progress
updates by default. - Implement multiplayer, team leaderboards,
achievements, or cloud-synced game saves. - Require every game to
support a shared real-time multiplayer or network protocol. - Replace
the main Human Engineering notification centre. - Guarantee that a game
can be resumed after the browser or application process is forcibly
terminated. Recovery after an ordinary refresh may be supported where
practical, but is not a launch requirement.

## 5. Users and use cases

**Primary user:** A software engineer who has an AI coding agent working
on a task and chooses to play a short game while waiting.

Key use cases: - The agent requests clarification while the engineer is
playing. - The agent pauses for human approval. - The agent encounters
an error that needs intervention. - The agent completes its work while
the engineer is playing. - The engineer dismisses an alert to deal with
it later. - The engineer handles an agent request and wants to return to
the same game. - The engineer prefers not to have certain event types
interrupt gameplay.

## 6. Event priority and interruption policy

Human Engineering should classify incoming agent events before deciding
whether to interrupt the Arcade. The classification should be based on
the event's meaning and required human action, not merely on the fact
that a notification was emitted.

  -----------------------------------------------------------------------
  Priority                Example events          Default arcade
                                                  behaviour
  ----------------------- ----------------------- -----------------------
  Informational           Agent started, routine  Do not pause. Show a
                          progress update, minor  subtle notification if
                          subtask completed       appropriate.

  Attention required      Clarification           Pause the game and show
                          requested, approval     an actionable alert.
                          required, recoverable   
                          error requiring a       
                          decision                

  Critical                Agent stopped           Pause immediately and
                          unexpectedly, urgent    show a prominent alert.
                          intervention required,  
                          security-sensitive      
                          approval                
  -----------------------------------------------------------------------

### Event handling requirements

-   Events must carry a stable event ID, agent/task reference, event
    type, priority, timestamp, human-readable summary, and an action
    target where available.
-   The notification system must avoid displaying the same event
    repeatedly when it is retried or delivered through multiple
    channels.
-   A game should pause only once for a given active interruption, even
    if several related events arrive together.
-   If multiple actionable events arrive while the game is paused, show
    them in a queue or grouped inbox. Do not repeatedly replace the
    current alert.
-   A critical event should be promoted above lower-priority events.
-   Routine agent completion should not automatically pause gameplay by
    default. It may show a non-blocking completion notification. Users
    may optionally enable pausing on completion.
-   If the user is already outside the Arcade, normal notification
    behaviour applies.

### Suggested default preferences

-   Clarification request: auto-pause enabled.
-   Approval request: auto-pause enabled.
-   Recoverable error requiring human action: auto-pause enabled.
-   Agent failure/abnormal stop: auto-pause enabled.
-   Agent started/progress update: auto-pause disabled.
-   Agent completed: auto-pause disabled.

These defaults should be configurable.

## 7. User experience and flows

### Flow A: Agent requests attention during gameplay

1.  The engineer is playing a supported game.
2.  Human Engineering receives an actionable agent event.
3.  The event policy determines that the event should interrupt
    gameplay.
4.  The Arcade controller pauses the game immediately and captures its
    current state.
5.  An interruption overlay appears with:
    -   Agent/task name.
    -   Event category and priority.
    -   A concise explanation of what the agent needs.
    -   A primary action such as **Review request**.
    -   A secondary action such as **Dismiss for now**.
6.  The engineer chooses an action.

The game must remain paused while the overlay is visible.

### Flow B: Review and handle the request

1.  The engineer selects **Review request**.
2.  Human Engineering opens the relevant agent task, approval,
    clarification, or error detail.
3.  The engineer responds or takes the required action.
4.  The event is marked handled, resolved, or dismissed according to the
    underlying workflow.
5.  The engineer returns to the Arcade or the product presents a clear
    route back to the paused session.
6.  Smart Resume becomes available.

The Arcade must not assume an event has been handled merely because its
overlay was closed. It should use the underlying event/task state where
available.

### Flow C: Dismiss for now

1.  The engineer selects **Dismiss for now**.
2.  The overlay closes.
3.  The game remains paused.
4.  The event remains visible in the Human Engineering notification
    centre and retains its unread/action-required state.
5.  The Arcade shows a persistent, non-intrusive indicator that
    attention is still required.
6.  The engineer can open the event later.

Dismissing the overlay must never silently mark the agent request as
completed or approved.

### Flow D: Smart Resume

1.  The engineer handles or explicitly dismisses the agent event.
2.  On returning to the Arcade, Human Engineering shows a **Resume
    game** prompt.
3.  The prompt may include a short status summary, such as "Your agent
    is waiting for your response" or "The agent has resumed work."
4.  The engineer selects **Resume game**.
5.  The game restores the saved state and continues from the point at
    which it was paused.
6.  The game must not restart, reset the score, or begin moving before
    the engineer explicitly resumes.

If the engineer chooses not to resume, the game stays paused. The
engineer can leave the Arcade without losing the saved in-session state
for as long as the application session remains available.

### Flow E: Multiple events during one pause

1.  The first actionable event pauses the game.
2.  Additional events are added to the interruption queue.
3.  The engineer can review each event from the overlay or notification
    centre.
4.  Resolving one event must not remove unrelated events.
5.  Smart Resume should be offered when the engineer returns to the
    Arcade; unresolved actionable events should remain clearly visible.

## 8. Functional requirements

### FR-1: Agent event ingestion

-   The feature must consume events from Human Engineering's existing
    agent lifecycle and notification layer.
-   It must not independently inspect repositories or duplicate
    project-context capabilities provided by OpenVisio MCP.
-   Each event must be associated with an agent and, where possible, an
    agent task.
-   Event delivery must be idempotent from the Arcade's perspective.

### FR-2: Event policy evaluation

-   The system must evaluate event type, priority, and user preferences.
-   The system must decide whether to show a non-blocking notification,
    pause the game, or display a critical interruption.
-   User preferences must override defaults except where the product has
    a clearly defined mandatory safety or security interruption policy.
-   The initial release should not invent urgency from arbitrary event
    text; event producers should provide structured event metadata.

### FR-3: Game pause

-   All games integrated with the Arcade must expose a consistent pause
    operation.
-   Pausing must stop gameplay updates, timers, animations that affect
    game state, and input that would alter the game.
-   The game must capture enough state to resume accurately.
-   Pause must be safe to call more than once.
-   If a game fails to pause or save its state, the system must still
    show the agent alert and communicate that game progress may not be
    recoverable.

### FR-4: Interruption overlay

-   Display the event summary and the action required.
-   Provide a direct route to the relevant agent task or request.
-   Provide a **Dismiss for now** action that does not resolve the
    underlying event.
-   Support multiple queued events.
-   Keep critical events visually distinct and accessible.
-   Do not expose sensitive tool output or large raw logs in the
    overlay; link to the full details instead.

### FR-5: Smart Resume

-   After the engineer returns from handling an interruption, display a
    **Resume game** action.
-   Never resume automatically.
-   Restore the exact saved in-memory game state for the current
    session, including score, board, position, and game-specific timer
    state where applicable.
-   Preserve the paused state until the engineer explicitly resumes or
    exits the session.
-   If the game state cannot be restored, offer a clear fallback (for
    example, restart the game) and explain that the previous session
    could not be recovered.
-   Smart Resume must not mark any agent event as resolved.

### FR-6: Notification continuity

-   Dismissing an interruption overlay must not delete or resolve the
    event.
-   Events must remain accessible in the notification centre.
-   The engineer must be able to revisit an outstanding request from the
    Arcade.
-   Notifications should continue to arrive when a game is paused.

### FR-7: User preferences

Provide settings for: - Enable/disable auto-pause globally. - Choose
which event categories trigger auto-pause. - Optionally enable
auto-pause on agent completion. - Choose whether critical events always
interrupt. - Enable/disable sound or other optional alert cues.

Settings should have sensible defaults and be changeable without
restarting the application.

### FR-8: Game lifecycle contract

Every supported game must implement a shared lifecycle contract. A
conceptual TypeScript interface:

``` ts
interface ArcadeGame {
  pause(reason?: PauseReason): void;
  resume(): void;
  saveState(): GameState;
  restoreState(state: GameState): void;
  getStatus(): "ready" | "playing" | "paused" | "ended";
}
```

The exact types should be finalized during technical design. The
contract should be versioned so saved state can be validated against the
game implementation.

## 9. UX and interaction guidelines

-   The alert should be noticeable without feeling punitive.
-   Use plain language: explain what the agent needs and why.
-   Prefer one clear primary action.
-   Keep **Resume game** separate from **Review request** so the user
    does not accidentally resume before handling the event.
-   Do not automatically resume after the engineer responds to an agent.
-   Preserve keyboard accessibility and visible focus states.
-   Support reduced-motion preferences.
-   Do not rely on sound alone to communicate an interruption.
-   The user should always be able to leave the Arcade and return to the
    main workspace.

## 10. Technical approach

### Architecture boundaries

-   **OpenVisio MCP:** Existing source of project/codebase context used
    by connected agents. This feature does not recreate code indexing,
    code graphs, or repository retrieval.
-   **Connected AI agent:** Interprets project context and emits
    structured lifecycle/attention events through the Human Engineering
    workflow.
-   **Human Engineering core:** Owns event state, event priority policy,
    user preferences, notification routing, and coordination state.
-   **Arcade package:** Owns game registration, game lifecycle,
    pause/resume coordination, and game state snapshots.
-   **Web interface:** Renders games, interruption overlays,
    notification indicators, and Smart Resume prompts.

The agent may use OpenVisio MCP to understand the codebase, then
communicate relevant work or attention events through Human Engineering.
The Arcade should not call OpenVisio directly.

### Suggested event shape

``` ts
interface AgentAttentionEvent {
  id: string;
  agentId: string;
  agentTaskId?: string;
  type:
    | "clarification_required"
    | "approval_required"
    | "recoverable_error"
    | "agent_failed"
    | "agent_completed"
    | "progress";
  priority: "info" | "attention" | "critical";
  title: string;
  summary: string;
  actionUrl?: string;
  createdAt: string;
}
```

This is a starting point, not a finalized API. Event producers should be
responsible for accurate type and priority metadata.

### Suggested Arcade controller responsibilities

-   Subscribe to the shared Human Engineering event stream.
-   Apply user interruption preferences.
-   Coordinate pause/resume across the active game.
-   Save and restore game state.
-   Manage the active interruption and queued events.
-   Expose state to the UI.
-   Keep game lifecycle concerns separate from agent task and approval
    workflows.

### State model

A possible Arcade session state model:

-   `idle`: no active game.
-   `playing`: game is running.
-   `paused_by_user`: engineer paused the game.
-   `paused_by_event`: game paused because of an agent event.
-   `awaiting_resume`: interruption flow has returned to the Arcade and
    Smart Resume is available.
-   `ended`: game session has ended.

The state model must distinguish a user pause from an event-driven
pause. Resolving an agent event must not override a user-initiated
pause.

### Persistence

For the MVP: - Keep game state in memory for the active application
session. - Persist user preferences locally. - Persist
notification/event state through Human Engineering's existing storage
layer. - Consider session recovery after refresh as a later
enhancement. - Do not introduce a separate hosted game backend.

## 11. MVP scope

### In scope

-   Arcade controller and shared game lifecycle contract.
-   Event subscription from Human Engineering's event/notification
    system.
-   Configurable event-to-pause policy.
-   Auto-pause for clarification, approval, recoverable error, and agent
    failure events by default.
-   Non-blocking handling of informational events.
-   Interruption overlay with **Review request** and **Dismiss for
    now**.
-   Notification continuity after dismissal.
-   Smart Resume prompt requiring explicit user action.
-   State preservation for the first supported games.
-   Global auto-pause setting and per-event-category preferences.
-   Basic keyboard accessibility.

### Initial game selection

Recommended first games: 1. Snake 2. 2048 3. Wordle 4. Tic-Tac-Toe 5.
Memory Match

All five should use the shared lifecycle contract. The first
implementation can launch with fewer games if needed, but lifecycle
behaviour must be consistent.

### Out of scope for MVP

-   Multiplayer and team leaderboards.
-   Cloud-synced game saves.
-   Game achievements and rewards.
-   Mobile push notifications.
-   Complex focus scheduling or automatic break recommendations.
-   Automatic response or approval of agent requests.
-   Terminal-native versions of browser games.

## 12. Acceptance criteria

The feature is ready for MVP release when:

1.  Given an active game and a routine progress event, the game
    continues without pausing.
2.  Given an active game and an enabled clarification event, the game
    pauses and the interruption overlay appears.
3.  Given an active game and an enabled approval event, the game pauses
    and links to the relevant approval.
4.  Given an active game and a critical agent failure event, the game
    pauses and presents a prominent alert.
5.  Given a paused game, dismissing the overlay does not resolve or
    delete the event.
6.  Given an unresolved event, the engineer can still find it in the
    notification centre.
7.  Given a paused game, the engineer can navigate to the agent request
    and return to the Arcade.
8.  Given a handled event, the Arcade offers **Resume game** when the
    engineer returns.
9.  Selecting **Resume game** restores the previous game state without
    resetting the score or board.
10. The game does not resume until the engineer explicitly selects
    **Resume game**.
11. If the engineer manually paused the game before an agent event
    arrived, handling that event does not resume the game.
12. If multiple events arrive during a pause, they are retained and can
    be reviewed independently.
13. Disabling auto-pause for a category prevents that category from
    pausing the game, while its notification remains available.
14. If state restoration fails, the user receives a clear explanation
    and a safe fallback.
15. The feature works without duplicating OpenVisio's project-context
    functionality.

## 13. Analytics and success measures

Measure: - Number of actionable agent events received during active
gameplay. - Percentage of actionable events successfully surfaced. -
Time from event receipt to the engineer opening the request. -
Percentage of event-driven pauses followed by a review action. -
Percentage of paused sessions successfully resumed. - Game-state
restoration success rate. - Frequency of users disabling auto-pause by
event category. - Rate of duplicate or repeated interruption alerts.

Avoid optimizing for the number of interruptions. A lower interruption
count is not inherently better or worse; the goal is to surface
important events without disrupting gameplay unnecessarily.

## 14. Risks and mitigations

  -----------------------------------------------------------------------
  Risk                                Mitigation
  ----------------------------------- -----------------------------------
  Too many interruptions make the     Use structured event priorities,
  Arcade frustrating                  conservative defaults, and user
                                      controls.

  An important event is missed        Keep all events in the notification
  because it is classified as         centre; allow users to configure
  informational                       categories.

  Game state is lost during           Require lifecycle support and test
  pause/resume                        state snapshots per game.

  The game resumes unexpectedly       Require explicit Smart Resume
                                      action.

  Dismissing an alert accidentally    Separate overlay dismissal from
  dismisses the agent request         underlying event resolution.

  Several agents generate alerts      Queue/group events and prioritize
  simultaneously                      critical events.

  A user pause is overridden by an    Track pause reason and preserve
  event resolution                    user-initiated pause state.

  Event delivery is duplicated        Use stable event IDs and idempotent
                                      processing.
  -----------------------------------------------------------------------

## 15. Open product decisions

Resolve these during design or implementation planning:

1.  Should critical events always pause, even if the user has globally
    disabled auto-pause, or should the user have full control?
2.  Should agent completion remain non-blocking by default, or should
    users be able to opt into auto-pause on completion?
3.  Should the interruption overlay appear over the game, or should the
    UI navigate to a dedicated attention screen while preserving the
    game session?
4.  Should Smart Resume appear immediately after the engineer handles
    the request, or only when they return to the Arcade?
5.  Should the MVP restore a game session after a browser refresh, or is
    in-session recovery sufficient?

**Recommended defaults:** Keep critical-event behaviour configurable,
leave completion non-blocking by default, use an overlay, show Smart
Resume when the engineer returns to the Arcade, and limit state recovery
to the active session for the MVP.

------------------------------------------------------------------------

## 16. Product principle

**The Arcade should make waiting more enjoyable, never make the engineer
less available.**

Human Engineering should help engineers use idle time intentionally,
protect their attention when an agent needs them, and let them return to
their break on their own terms.
