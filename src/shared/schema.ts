import { z } from "zod";

/** Bumped when the local state schema changes. */
export const SCHEMA_VERSION = 1;
/** Bumped when the daemon/view transport contract changes. */
export const PROTOCOL_VERSION = 1;

export const AgentStatusSchema = z.enum([
  "working",
  "waiting_for_human",
  "completed",
  "failed",
  "unknown",
]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const EngagementSchema = z.enum(["idle", "quest", "game"]);
export type Engagement = z.infer<typeof EngagementSchema>;

/** Where an automatic wait session was started from. */
export const SessionSourceSchema = z.enum(["tool", "hook", "opencode", "watcher"]);
export type SessionSource = z.infer<typeof SessionSourceSchema>;

export const QuestTypeSchema = z.enum([
  "review",
  "test",
  "docs",
  "triage",
  "investigate",
  "orientation",
]);
export type QuestType = z.infer<typeof QuestTypeSchema>;

export const QuestStatusSchema = z.enum([
  "recommended",
  "accepted",
  "completed",
  "skipped",
  "expired",
]);
export type QuestStatus = z.infer<typeof QuestStatusSchema>;

export const ConflictRiskSchema = z.enum(["none", "read_only", "overlap", "unknown"]);
export type ConflictRisk = z.infer<typeof ConflictRiskSchema>;

export const EvidenceAnchorSchema = z
  .object({
    path: z.string().min(1).max(4096),
    line: z.number().int().positive().optional(),
    symbol: z.string().max(500).optional(),
    tool: z.string().min(1).max(100),
    query: z.string().max(1000).optional(),
    fetchedAt: z.string().optional(),
    note: z.string().max(500).optional(),
  })
  .strict();
export type EvidenceAnchor = z.infer<typeof EvidenceAnchorSchema>;

export const QuestActionSchema = z
  .object({
    kind: z.enum(["open_file", "open_url", "copy_instruction"]),
    target: z.string().min(1).max(4096),
  })
  .strict();

export const QuestFeedbackSchema = z
  .object({
    reason: z.enum(["not_relevant", "too_long", "already_done", "conflicts", "other"]).optional(),
    actualMinutes: z.number().nonnegative().max(1440).optional(),
  })
  .strict();

export const QuestSchema = z
  .object({
    id: z.string().min(1).max(200),
    sessionId: z.string().min(1).max(200),
    title: z.string().min(1).max(300),
    summary: z.string().max(2000),
    type: QuestTypeSchema,
    rationale: z.array(z.string().max(500)).max(20),
    evidence: z.array(EvidenceAnchorSchema).max(50),
    files: z.array(z.string().max(4096)).max(100),
    estimatedMinutes: z.number().int().min(1).max(480),
    difficulty: z.enum(["small", "medium"]),
    conflict: ConflictRiskSchema,
    status: QuestStatusSchema,
    /** Candidate template that produced this quest; used for local calibration. */
    template: z.string().max(100).optional(),
    /** How confident the local time estimate is. Never a precision claim. */
    estimateConfidence: z.enum(["high", "medium", "low"]).optional(),
    /** Set when recommendations were rebuilt after a refresh and the quest was carried over. */
    stale: z.boolean().optional(),
    /** Stable key used to deduplicate recommendations across refreshes. */
    dedupeKey: z.string().max(500).optional(),
    source: z
      .object({
        tool: z.string().max(100),
        generatedAt: z.string(),
        cacheKey: z.string().max(500).optional(),
      })
      .strict(),
    action: QuestActionSchema.optional(),
    createdAt: z.string(),
    expiresAt: z.string(),
    acceptedAt: z.string().optional(),
    completedAt: z.string().optional(),
    feedback: QuestFeedbackSchema.optional(),
  })
  .strict();
export type Quest = z.infer<typeof QuestSchema>;

export const SessionSchema = z
  .object({
    id: z.string().min(1).max(200),
    workspace: z.string().min(1).max(4096),
    agentTaskId: z.string().max(200).optional(),
    taskSummary: z.string().max(2000).optional(),
    status: AgentStatusSchema,
    startedAt: z.string(),
    expectedMinutes: z.number().int().min(1).max(480).optional(),
    filesInFlight: z.array(z.string().max(4096)).max(200),
    branch: z.string().max(500).optional(),
    worktree: z.string().max(4096).optional(),
    engagement: EngagementSchema,
    activeQuestId: z.string().max(200).optional(),
    activeGameId: z.string().max(200).optional(),
    lastActivityAt: z.string(),
    source: SessionSourceSchema.optional(),
  })
  .strict();
export type Session = z.infer<typeof SessionSchema>;

export const AlertTypeSchema = z.enum([
  "clarification_required",
  "approval_required",
  "recoverable_error",
  "agent_failed",
  "agent_completed",
  "progress",
]);
export type AlertType = z.infer<typeof AlertTypeSchema>;

export const AlertSchema = z
  .object({
    id: z.string().min(1).max(200),
    eventId: z.string().min(1).max(200),
    sessionId: z.string().max(200).optional(),
    agentId: z.string().min(1).max(200),
    agentTaskId: z.string().max(200).optional(),
    type: AlertTypeSchema,
    priority: z.enum(["info", "attention", "critical"]),
    title: z.string().min(1).max(300),
    summary: z.string().max(2000),
    actionUrl: z.string().max(4096).optional(),
    createdAt: z.string(),
    status: z.enum(["pending", "seen", "dismissed", "resolved"]),
    pauseTriggered: z.boolean().optional(),
  })
  .strict();
export type Alert = z.infer<typeof AlertSchema>;

const PAUSE_CATEGORY_KEYS = [
  "clarification_required",
  "approval_required",
  "recoverable_error",
  "agent_failed",
  "agent_completed",
  "progress",
] as const;

export const PauseCategoriesSchema = z
  .object({
    clarification_required: z.boolean(),
    approval_required: z.boolean(),
    recoverable_error: z.boolean(),
    agent_failed: z.boolean(),
    agent_completed: z.boolean(),
    progress: z.boolean(),
  })
  .strict();

export const PreferencesSchema = z
  .object({
    version: z.literal(1),
    autoRecommend: z.boolean(),
    autoPauseEnabled: z.boolean(),
    pauseCategories: PauseCategoriesSchema,
    criticalAlwaysInterrupts: z.boolean(),
    quietMode: z.boolean(),
    notificationCadence: z.enum(["summary", "each_actionable"]),
    preferredQuestTypes: z.array(QuestTypeSchema),
    maxQuestMinutes: z.number().int().min(1).max(480),
    webPort: z.number().int().min(0).max(65535),
    tuiTheme: z.enum(["auto", "light", "dark"]),
    alertSoundEnabled: z.boolean(),
  })
  .strict();
export type Preferences = z.infer<typeof PreferencesSchema>;

export const DEFAULT_PREFERENCES: Preferences = {
  version: 1,
  autoRecommend: true,
  autoPauseEnabled: true,
  pauseCategories: {
    clarification_required: true,
    approval_required: true,
    recoverable_error: true,
    agent_failed: true,
    agent_completed: false,
    progress: false,
  },
  criticalAlwaysInterrupts: true,
  quietMode: false,
  notificationCadence: "summary",
  preferredQuestTypes: ["review", "test", "docs", "triage", "investigate", "orientation"],
  maxQuestMinutes: 15,
  webPort: 0,
  tuiTheme: "auto",
  alertSoundEnabled: false,
};

export const UpdatePreferencesPatchSchema = z
  .object({
    autoRecommend: z.boolean().optional(),
    autoPauseEnabled: z.boolean().optional(),
    pauseCategories: PauseCategoriesSchema.partial().optional(),
    criticalAlwaysInterrupts: z.boolean().optional(),
    quietMode: z.boolean().optional(),
    notificationCadence: z.enum(["summary", "each_actionable"]).optional(),
    preferredQuestTypes: z.array(QuestTypeSchema).max(6).optional(),
    maxQuestMinutes: z.number().int().min(1).max(480).optional(),
    webPort: z.number().int().min(0).max(65535).optional(),
    tuiTheme: z.enum(["auto", "light", "dark"]).optional(),
    alertSoundEnabled: z.boolean().optional(),
  })
  // Unknown fields are ignored; invalid values still fail validation.
  .strip();
export type UpdatePreferencesPatch = z.infer<typeof UpdatePreferencesPatchSchema>;

export const StartWaitInputSchema = z
  .object({
    workspace: z.string().min(1).max(4096),
    agentTaskId: z.string().max(200).optional(),
    taskSummary: z.string().max(2000).optional(),
    status: AgentStatusSchema.optional(),
    expectedMinutes: z.number().int().min(1).max(480).optional(),
    filesInFlight: z.array(z.string().min(1).max(4096)).max(200).default([]),
    branch: z.string().max(500).optional(),
    worktree: z.string().max(4096).optional(),
  })
  .strict();
export type StartWaitInput = z.infer<typeof StartWaitInputSchema>;

/**
 * Idempotent start-or-update used by hooks and watchers. Unlike `start_wait`,
 * it tolerates repeated and out-of-order lifecycle signals.
 */
export const EnsureWaitInputSchema = z
  .object({
    workspace: z.string().min(1).max(4096),
    agentTaskId: z.string().max(200).optional(),
    taskSummary: z.string().max(2000).optional(),
    status: AgentStatusSchema.optional(),
    expectedMinutes: z.number().int().min(1).max(480).optional(),
    filesInFlight: z.array(z.string().min(1).max(4096)).max(200).optional(),
    branch: z.string().max(500).optional(),
    worktree: z.string().max(4096).optional(),
    source: SessionSourceSchema.optional(),
    /** Ask the daemon to refresh recommendations after applying this signal. */
    recommend: z.boolean().optional(),
  })
  .strict();
export type EnsureWaitInput = z.infer<typeof EnsureWaitInputSchema>;

/** Scoped end so a stale hook cannot end a newer session. */
export const EndWaitInputSchema = z
  .object({
    sessionId: z.string().max(200).optional(),
    agentTaskId: z.string().max(200).optional(),
  })
  .strict();
export type EndWaitInput = z.infer<typeof EndWaitInputSchema>;

export const UpdateWaitPatchSchema = z
  .object({
    status: AgentStatusSchema.optional(),
    expectedMinutes: z.number().int().min(1).max(480).optional(),
    filesInFlight: z.array(z.string().min(1).max(4096)).max(200).optional(),
    taskSummary: z.string().max(2000).optional(),
  })
  .strict();
export type UpdateWaitPatch = z.infer<typeof UpdateWaitPatchSchema>;

export const RecommendInputSchema = z
  .object({
    refresh: z.boolean().optional(),
    limit: z.number().int().min(1).max(10).optional(),
  })
  .strict();

export const SkipReasonSchema = z.enum([
  "not_relevant",
  "too_long",
  "already_done",
  "conflicts",
  "other",
]);
export type SkipReason = z.infer<typeof SkipReasonSchema>;

export const AgentAttentionEventSchema = z
  .object({
    eventId: z.string().min(1).max(200),
    agentId: z.string().min(1).max(200),
    sessionId: z.string().max(200).optional(),
    agentTaskId: z.string().max(200).optional(),
    type: AlertTypeSchema,
    priority: z.enum(["info", "attention", "critical"]),
    title: z.string().min(1).max(300),
    summary: z.string().max(2000),
    actionUrl: z
      .string()
      .url()
      .max(4096)
      .refine((value) => value.startsWith("http://") || value.startsWith("https://"), {
        message: "actionUrl must use http or https",
      })
      .optional(),
  })
  .strict();
export type AgentAttentionEvent = z.infer<typeof AgentAttentionEventSchema>;

export const RecommendInput = RecommendInputSchema;

/**
 * The frozen Phase 0 action union. Every action is delivered in an envelope with
 * a client-generated `requestId`; the daemon makes it idempotent.
 */
export const ActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("start_wait"), input: StartWaitInputSchema }).strict(),
  z.object({ type: z.literal("ensure_wait"), input: EnsureWaitInputSchema }).strict(),
  z.object({ type: z.literal("update_wait"), patch: UpdateWaitPatchSchema }).strict(),
  z.object({ type: z.literal("end_wait"), input: EndWaitInputSchema.optional() }).strict(),
  z.object({ type: z.literal("recommend"), input: RecommendInputSchema }).strict(),
  z.object({ type: z.literal("accept_quest"), questId: z.string().min(1).max(200) }).strict(),
  z
    .object({
      type: z.literal("skip_quest"),
      questId: z.string().min(1).max(200),
      reason: SkipReasonSchema.optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal("complete_quest"),
      questId: z.string().min(1).max(200),
      actualMinutes: z.number().nonnegative().max(1440).optional(),
    })
    .strict(),
  z.object({ type: z.literal("report_alert"), event: AgentAttentionEventSchema }).strict(),
  z.object({ type: z.literal("dismiss_alert"), alertId: z.string().min(1).max(200) }).strict(),
  z.object({ type: z.literal("resolve_alert"), alertId: z.string().min(1).max(200) }).strict(),
  z
    .object({
      type: z.literal("set_engagement"),
      engagement: EngagementSchema,
      gameId: z.string().max(200).optional(),
    })
    .strict(),
  z.object({ type: z.literal("update_preferences"), patch: UpdatePreferencesPatchSchema }).strict(),
  z.object({ type: z.literal("reset_preferences") }).strict(),
]);
export type Action = z.infer<typeof ActionSchema>;

export const ActionEnvelopeSchema = z
  .object({
    requestId: z.string().min(1).max(200),
    expectedSeq: z.number().int().nonnegative().optional(),
    action: ActionSchema,
  })
  .strict();
export type ActionEnvelope = z.infer<typeof ActionEnvelopeSchema>;

export const RecommendationStatusSchema = z.enum(["idle", "pending", "ready", "error"]);

export const ArcadeViewStateSchema = z
  .object({
    supported: z.boolean(),
    activeGameId: z.string().max(200).optional(),
    unresolvedCount: z.number().int().nonnegative(),
  })
  .strict();
export type ArcadeViewState = z.infer<typeof ArcadeViewStateSchema>;

export const WaitWindowSchema = z
  .object({
    elapsedMinutes: z.number().nonnegative(),
    /** Remaining minutes, clamped at zero. Null when the host supplied no estimate. */
    remainingMinutes: z.number().nonnegative().nullable(),
    /** True when the session has been inactive longer than the stale threshold. */
    stale: z.boolean(),
  })
  .strict();
export type WaitWindow = z.infer<typeof WaitWindowSchema>;

export const AlertCountsSchema = z
  .object({
    unread: z.number().int().nonnegative(),
    unresolved: z.number().int().nonnegative(),
  })
  .strict();
export type AlertCounts = z.infer<typeof AlertCountsSchema>;

export const ViewHealthSchema = z
  .object({
    daemon: z.enum(["ok", "degraded"]),
    openvisio: z.enum(["ok", "unavailable", "unknown"]),
    state: z.enum(["ok", "recovered"]),
  })
  .strict();
export type ViewHealth = z.infer<typeof ViewHealthSchema>;

export const ViewSnapshotSchema = z
  .object({
    seq: z.number().int().nonnegative(),
    session: SessionSchema.nullable(),
    wait: WaitWindowSchema.nullable(),
    recommendationStatus: RecommendationStatusSchema,
    quests: z.array(QuestSchema),
    alerts: z.array(AlertSchema),
    alertCounts: AlertCountsSchema,
    preferences: PreferencesSchema,
    arcade: ArcadeViewStateSchema,
    health: ViewHealthSchema,
  })
  .strict();
export type ViewSnapshot = z.infer<typeof ViewSnapshotSchema>;

export const ArcadeViewState = ArcadeViewStateSchema;

export const ActionSuccessSchema = z
  .object({
    ok: z.literal(true),
    requestId: z.string(),
    seq: z.number().int().nonnegative(),
    summary: z.string(),
    snapshot: ViewSnapshotSchema,
  })
  .strict();
export type ActionSuccess = z.infer<typeof ActionSuccessSchema>;

export const ActionFailureSchema = z
  .object({
    ok: z.literal(false),
    requestId: z.string().optional(),
    seq: z.number().int().nonnegative(),
    error: z
      .object({
        code: z.enum([
          "INVALID_INPUT",
          "INVALID_STATE",
          "SESSION_NOT_FOUND",
          "INTELLIGENCE_UNAVAILABLE",
          "CONFLICT",
          "AUTH_REQUIRED",
          "STATE_RECOVERED",
          "GAME_RESTORE_FAILED",
        ]),
        message: z.string(),
        details: z.record(z.union([z.string(), z.number(), z.boolean()])).optional(),
      })
      .strict(),
  })
  .strict();
export type ActionFailure = z.infer<typeof ActionFailureSchema>;

export const ActionResultSchema = z.discriminatedUnion("ok", [
  ActionSuccessSchema,
  ActionFailureSchema,
]);
export type ActionResult = z.infer<typeof ActionResultSchema>;

export const OpenVisioHealthSchema = z
  .object({
    status: z.enum(["ok", "unavailable", "unknown"]),
    checkedAt: z.string().optional(),
    toolCount: z.number().int().nonnegative().optional(),
    tools: z.array(z.string().max(100)).max(100).optional(),
    missingTools: z.array(z.string().max(100)).max(100).optional(),
    verifiedTool: z.string().max(100).optional(),
    error: z
      .object({
        code: z.literal("INTELLIGENCE_UNAVAILABLE"),
        message: z.string(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type OpenVisioHealth = z.infer<typeof OpenVisioHealthSchema>;

export const HealthResponseSchema = z
  .object({
    status: z.enum(["ok", "degraded"]),
    version: z.string(),
    protocol: z.number().int(),
    workspace: z.string(),
    pid: z.number().int(),
    uptimeMs: z.number().nonnegative(),
    seq: z.number().int().nonnegative(),
    checkedAt: z.string(),
    state: z.enum(["ok", "recovered"]),
    openvisio: OpenVisioHealthSchema,
  })
  .strict();
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ViewLinksSchema = z
  .object({
    tui: z.object({ command: z.string() }).strict(),
    web: z.object({ command: z.string(), url: z.string().optional() }).strict(),
    arcade: z.object({ command: z.string(), path: z.string() }).strict(),
  })
  .strict();
export type ViewLinks = z.infer<typeof ViewLinksSchema>;

export const PAUSE_CATEGORIES = PAUSE_CATEGORY_KEYS;
