import { sql } from "drizzle-orm";
import { index, integer, primaryKey, real, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";
import type { ExecSource, ExecState } from "@/lib/chat-execution";

/**
 * Atlas-owned persistence only. Hermes sessions/messages and other source
 * records stay in their source systems; we keep links, caches,
 * preferences, notification state and audit records.
 */

const now = sql`(strftime('%Y-%m-%dT%H:%M:%fZ','now'))`;

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  /** sign-in name (lowercase); null for the original owner until they set one */
  username: text("username").unique(),
  /** admin | adult | kid | household (lib/modules.ts) */
  role: text("role").notNull().default("admin"),
  passcodeHash: text("passcode_hash"),
  disabledAt: text("disabled_at"),
  createdAt: text("created_at").notNull().default(now),
});

/**
 * Failed sign-in counters (server/auth/throttle.ts): per client, per account
 * and global. Times are epoch milliseconds.
 */
export const authFailures = sqliteTable("auth_failures", {
  key: text("key").primaryKey(),
  count: integer("count").notNull().default(0),
  firstAt: integer("first_at").notNull(),
  lastAt: integer("last_at").notNull(),
  lockedUntil: integer("locked_until").notNull().default(0),
});

/** Per-person capability grants/revocations on top of their role's defaults. */
export const userCapabilities = sqliteTable(
  "user_capabilities",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    capability: text("capability").notNull(),
    granted: integer("granted", { mode: "boolean" }).notNull(),
  },
  (t) => [uniqueIndex("user_capabilities_idx").on(t.userId, t.capability)],
);

/** One-time invites to join the household (hashed code, expires). */
export const invites = sqliteTable("invites", {
  codeHash: text("code_hash").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull().default(now),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
});

export const authSessions = sqliteTable(
  "auth_sessions",
  {
    /** sha256 of the opaque cookie token */
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull().default(now),
    expiresAt: text("expires_at").notNull(),
    lastSeenAt: text("last_seen_at").notNull().default(now),
    userAgent: text("user_agent"),
  },
  (t) => [index("auth_sessions_user_idx").on(t.userId)],
);

/** Per-person saved coordinator prompts. Agent proposals require an owner acceptance. */
export const quickActions = sqliteTable(
  "quick_actions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    prompt: text("prompt").notNull(),
    scope: text("scope").notNull().default("global"),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    sortOrder: real("sort_order").notNull().default(0),
    status: text("status").notNull().default("active"),
    source: text("source").notNull(),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [index("quick_actions_owner_status_order_idx").on(t.userId, t.status, t.sortOrder)],
);

/** Key/value preferences. Values are JSON. */
export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull().default(now),
});

/** Integration connection metadata. Secrets are AES-256-GCM encrypted. */
export const integrations = sqliteTable("integrations", {
  kind: text("kind").primaryKey(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  config: text("config").notNull().default("{}"),
  secrets: text("secrets"),
  lastTestAt: text("last_test_at"),
  lastTestOk: integer("last_test_ok", { mode: "boolean" }),
  lastTestResult: text("last_test_result"),
  updatedAt: text("updated_at").notNull().default(now),
});

/** Last-known normalized source summaries with freshness metadata. */
export const sourceSnapshots = sqliteTable("source_snapshots", {
  source: text("source").primaryKey(),
  state: text("state").notNull(),
  fetchedAt: text("fetched_at"),
  staleAfter: text("stale_after"),
  error: text("error"),
  payload: text("payload"),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  firstFailureAt: text("first_failure_at"),
  updatedAt: text("updated_at").notNull().default(now),
});

/**
 * Completed chores read from a source (Skylight): one row per chore per local day, written the first
 * time a sync sees it completed. `completedAt` is that first-seen time (Skylight only reports the
 * date); `wasOpen` = an earlier sync had it open (an open → done transition). Feeds Activity, the
 * Home trend and the completed cards' time.
 */
export const sourceCompletions = sqliteTable(
  "source_completions",
  {
    id: text("id").primaryKey(),
    source: text("source").notNull(),
    sourceId: text("source_id").notNull(),
    day: text("day").notNull(),
    title: text("title").notNull(),
    wasOpen: integer("was_open", { mode: "boolean" }).notNull().default(false),
    /** Terminal provider state: skipped is never a completed chore. */
    outcome: text("outcome").notNull().default("completed"),
    completedAt: text("completed_at").notNull().default(now),
  },
  (t) => [uniqueIndex("source_completions_unique").on(t.source, t.sourceId, t.day), index("source_completions_at").on(t.completedAt)],
);

/** Confirmed direct Skylight changes and their bounded, per-person undo history. */
export const skylightWrites = sqliteTable(
  "skylight_writes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    via: text("via"),
    op: text("op").notNull(),
    target: text("target").notNull(),
    label: text("label").notNull(),
    payload: text("payload").notNull(),
    inverse: text("inverse"),
    at: text("at").notNull().default(now),
    undoneAt: text("undone_at"),
    undoOf: text("undo_of"),
  },
  (t) => [index("skylight_writes_user_at").on(t.userId, t.at), index("skylight_writes_at").on(t.at)],
);

/**
 * Unified task writes to Home Assistant to-do lists and Atlas to-dos (server/tasks/**, docs/tasks.md): what was
 * done, by whom (`via` = agent:<profile> for MCP), and the inverse op that Undo runs. Skylight task writes keep
 * using skylight_writes (same Undo as the Skylight page).
 */
export const taskWrites = sqliteTable(
  "task_writes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    via: text("via"),
    provider: text("provider").notNull(),
    op: text("op").notNull(),
    /** `<provider>:<listId>:<itemId>` */
    target: text("target").notNull(),
    label: text("label").notNull(),
    payload: text("payload").notNull(),
    inverse: text("inverse"),
    at: text("at").notNull().default(now),
    undoneAt: text("undone_at"),
    undoOf: text("undo_of"),
  },
  (t) => [index("task_writes_user_at").on(t.userId, t.at)],
);

export const notifications = sqliteTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull(),
    type: text("type").notNull(),
    category: text("category").notNull(),
    severity: text("severity").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull(),
    source: text("source").notNull(),
    deepLink: text("deep_link").notNull(),
    dedupeKey: text("dedupe_key"),
    occurrences: integer("occurrences").notNull().default(1),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
    readAt: text("read_at"),
    dismissedAt: text("dismissed_at"),
    actedAt: text("acted_at"),
    /** outbox: null = no push wanted, "pending" | "sent" | "suppressed" | "failed" */
    pushState: text("push_state"),
    pushAttemptedAt: text("push_attempted_at"),
    scheduledFor: text("scheduled_for"),
  },
  (t) => [uniqueIndex("notifications_dedupe_idx").on(t.userId, t.dedupeKey), index("notifications_created_idx").on(t.createdAt)],
);

export const pushSubscriptions = sqliteTable("push_subscriptions", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull(),
  endpoint: text("endpoint").notNull().unique(),
  p256dh: text("p256dh").notNull(),
  auth: text("auth").notNull(),
  userAgent: text("user_agent"),
  /** "android-app" when subscribed inside the Atlas Android app (TWA); skipped when that phone gets FCM. */
  source: text("source"),
  createdAt: text("created_at").notNull().default(now),
  lastSuccessAt: text("last_success_at"),
  failureCount: integer("failure_count").notNull().default(0),
});

/**
 * Legacy: conversation links to Paperclip issues. The Paperclip integration was removed and nothing reads or
 * writes this table any more; it stays (no destructive migration) so existing databases keep their rows.
 */
export const entityLinks = sqliteTable(
  "entity_links",
  {
    id: text("id").primaryKey(),
    sourceType: text("source_type").notNull(),
    sourceId: text("source_id").notNull(),
    targetSystem: text("target_system").notNull(),
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    targetIdentifier: text("target_identifier").notNull(),
    targetTitle: text("target_title"),
    relationship: text("relationship").notNull(),
    createdAt: text("created_at").notNull().default(now),
    createdBy: text("created_by").notNull(),
    lastVerifiedAt: text("last_verified_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("entity_links_unique").on(t.sourceType, t.sourceId, t.targetSystem, t.targetType, t.targetId, t.relationship),
    index("entity_links_target_idx").on(t.targetSystem, t.targetId),
  ],
);

/** UI metadata for Hermes sessions that Hermes does not supply itself. */
export const sessionMeta = sqliteTable("session_meta", {
  sessionId: text("session_id").primaryKey(),
  userId: text("user_id").notNull(),
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  forkedFromSessionId: text("forked_from_session_id"),
  /** Immediate Hermes delegation parent (distinct from an Atlas fork). */
  parentSessionId: text("parent_session_id"),
  forkedFromMessageId: text("forked_from_message_id"),
  titleOverride: text("title_override"),
  /** visible to everyone in the household who can chat (read-only for them) */
  shared: integer("shared", { mode: "boolean" }).notNull().default(false),
  lastSeenAt: text("last_seen_at"),
  createdAt: text("created_at").notNull().default(now),
  /** Hermes profile the session lives on (null = default profile); fixed at creation (Settings → Agents routing) */
  hermesProfile: text("hermes_profile"),
});

/** Durable, parent-scoped execution identities; never inferred from a parent run's outcome. */
export const chatExecRecords = sqliteTable(
  "chat_exec_records",
  {
    parentSessionId: text("parent_session_id").notNull(),
    source: text("source").$type<ExecSource>().notNull(),
    externalId: text("external_id").notNull(),
    childSessionId: text("child_session_id"),
    childProfile: text("child_profile"),
    delegationId: text("delegation_id"),
    subagentId: text("subagent_id"),
    taskIndex: integer("task_index"),
    title: text("title").notNull(),
    state: text("state").$type<ExecState>().notNull().default("unknown"),
    step: text("step"),
    summary: text("summary"),
    error: text("error"),
    startedAt: text("started_at"),
    endedAt: text("ended_at"),
    updatedAt: text("updated_at").notNull().default(now),
    transcriptPath: text("transcript_path"),
    linksJson: text("links_json").notNull().default("[]"),
  },
  (t) => [
    uniqueIndex("chat_exec_identity_idx").on(t.parentSessionId, t.source, t.externalId),
    index("chat_exec_parent_idx").on(t.parentSessionId),
    index("chat_exec_child_idx").on(t.childSessionId),
  ],
);

/** Runs Atlas started, tracked until Hermes confirms a terminal state. */
export const runs = sqliteTable(
  "runs",
  {
    runId: text("run_id").primaryKey(),
    sessionId: text("session_id").notNull(),
    userId: text("user_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    status: text("status").notNull(),
    inputPreview: text("input_preview"),
    pendingApproval: text("pending_approval"),
    startedAt: text("started_at").notNull().default(now),
    completedAt: text("completed_at"),
    lastCheckedAt: text("last_checked_at"),
    notifiedCompletion: integer("notified_completion", { mode: "boolean" }).notNull().default(false),
    /** Hermes profile the run executes on (null = default profile) */
    hermesProfile: text("hermes_profile"),
  },
  (t) => [index("runs_status_idx").on(t.status)],
);

/** Atlas-local per-action preferences (pin). Never a copy of upstream state. */
/** Per-person pins and acknowledgements of Home actions. */
export const actionPrefs = sqliteTable(
  "action_prefs",
  {
    userId: text("user_id").notNull().default(""),
    actionId: text("action_id").notNull(),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    hiddenUntil: text("hidden_until"),
    /** Explicit acknowledgement, independent of generic feedback snoozes. */
    acknowledgedUntil: text("acknowledged_until"),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.actionId] })],
);

/**
 * Per-person feedback on Home cards (docs/home-priorities.md). Rows are never
 * edited: a person can delete their own, or reset all of it.
 */
export const homeFeedback = sqliteTable(
  "home_feedback",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    idempotencyKey: text("idempotency_key").notNull(),
    /** action | assist */
    targetKind: text("target_kind").notNull(),
    targetId: text("target_id").notNull(),
    category: text("category").notNull(),
    /** helpful | not_helpful | not_now | less_like_this | wrong_assumption */
    verdict: text("verdict").notNull(),
    correction: text("correction"),
    fingerprint: text("fingerprint").notNull(),
    /** JSON {version, fingerprint, why[], sources[]}: what the card said when the person reacted */
    provenance: text("provenance").notNull(),
    snoozeUntil: text("snooze_until"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [uniqueIndex("home_feedback_idem_idx").on(t.userId, t.idempotencyKey), index("home_feedback_target_idx").on(t.userId, t.targetId)],
);

/** Per-person category weights the ranking reads (−2…+1, 0 = no row). */
export const homeCategoryPrefs = sqliteTable(
  "home_category_prefs",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: text("category").notNull(),
    weight: integer("weight").notNull().default(0),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.category] })],
);

/** Dates a person saved for planning ahead (birthdays, anniversaries). Private to them. */
export const homeMilestones = sqliteTable(
  "home_milestones",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** YYYY-MM-DD; for yearly dates only month and day matter */
    date: text("date").notNull(),
    yearly: integer("yearly", { mode: "boolean" }).notNull().default(true),
    leadDays: integer("lead_days").notNull().default(60),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("home_milestones_user_idx").on(t.userId)],
);

/** Built-in todo store — only used when "Atlas" is the canonical todo provider. */
export const localTodos = sqliteTable("local_todos", {
  id: text("id").primaryKey(),
  title: text("title").notNull(),
  createdVia: text("created_via"),
  notes: text("notes"),
  dueAt: text("due_at"),
  completedAt: text("completed_at"),
  createdAt: text("created_at").notNull().default(now),
  updatedAt: text("updated_at").notNull().default(now),
});

/** Atlas-native Daily Compass check-ins (used when no external store is configured). */
export const compassEntries = sqliteTable("compass_entries", {
  date: text("date").primaryKey(),
  completedAt: text("completed_at"),
  sessionId: text("session_id"),
  note: text("note"),
  /** Check-in journal (docs/brief.md): what the check-in recorded that day, kept so the brief can look back. */
  summary: text("summary"),
  /** JSON string[] (≤ 5) */
  priorities: text("priorities"),
  /** the one thing the check-in named for the next day */
  tomorrow: text("tomorrow"),
  journaledAt: text("journaled_at"),
});

/**
 * Daily brief (docs/brief.md): one row per AI build. `doc_json` is the VALIDATED, resolved
 * document (no prompt, no raw model text). The rules brief is computed on read and never stored.
 */
export const briefs = sqliteTable(
  "briefs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** local day YYYY-MM-DD */
    date: text("date").notNull(),
    jobId: text("job_id"),
    model: text("model"),
    docJson: text("doc_json").notNull(),
    /** JSON string[]: labels of what the model was given */
    basedOn: text("based_on").notNull().default("[]"),
    /** JSON {actionId: ISO} — picks seen completed later that day (what the person actually did) */
    outcomes: text("outcomes").notNull().default("{}"),
    /** JSON {"<blockId>:<stepIndex>": ISO} — small steps on a card the person ticked off */
    ticks: text("ticks").notNull().default("{}"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("briefs_user_date_idx").on(t.userId, t.date, t.createdAt)],
);

/** A person's reaction to a brief, a pick or a card. One per target; changing it replaces the row. */
export const briefFeedback = sqliteTable(
  "brief_feedback",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    briefId: text("brief_id").notNull(),
    date: text("date").notNull(),
    /** brief | pick:<actionId> | block:<blockId> */
    targetKey: text("target_key").notNull(),
    /** first | then | <block kind> | brief */
    targetKind: text("target_kind").notNull(),
    /** up | down */
    verdict: text("verdict").notNull(),
    note: text("note").notNull().default(""),
    /** what the target said when the person reacted (title or card text, ≤ 200) */
    excerpt: text("excerpt").notNull().default(""),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [uniqueIndex("brief_feedback_target_idx").on(t.userId, t.briefId, t.targetKey), index("brief_feedback_user_idx").on(t.userId, t.createdAt)],
);

/**
 * What the brief knows about a person: notes they wrote (`you`) and notes the model proposed from
 * their feedback and check-ins (`learned`). A proposed note is not used until the person keeps it.
 */
export const briefNotes = sqliteTable(
  "brief_notes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** value | principle | driver | pattern */
    kind: text("kind").notNull().default("pattern"),
    text: text("text").notNull(),
    /** lower-case, no punctuation: dedupe key */
    norm: text("norm").notNull(),
    /** you | learned */
    origin: text("origin").notNull(),
    /** active | proposed | dismissed */
    state: text("state").notNull(),
    evidence: text("evidence").notNull().default(""),
    briefId: text("brief_id"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [uniqueIndex("brief_notes_norm_idx").on(t.userId, t.norm), index("brief_notes_user_state_idx").on(t.userId, t.state)],
);

/**
 * A change the person asked an agent for from the brief ("Improve"): the item
 * that tracks it and the conversation the agent works in. The request text
 * lives on the item; state is read from Atlas' own run records, never stored here.
 */
export const briefImprovements = sqliteTable(
  "brief_improvements",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** the browser's key for this request: a retry returns the same one */
    clientKey: text("client_key").notNull(),
    itemId: text("item_id").notNull(),
    sessionId: text("session_id").notNull(),
    runId: text("run_id"),
    /** "improve" (change the app) | "assist" (look into one row of the brief) */
    kind: text("kind").notNull().default("improve"),
    /** assist: the row it is about, `action:<id>` or `item:<id>` */
    targetKey: text("target_key"),
    /** assist: what was asked (lib/brief.ts BRIEF_ASSIST_INTENTS) */
    intent: text("intent"),
    /** false when the conversation was filed under an item that already existed: Undo leaves that item alone */
    ownsItem: integer("owns_item", { mode: "boolean" }).notNull().default(true),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("brief_improvements_key_idx").on(t.userId, t.clientKey),
    index("brief_improvements_user_idx").on(t.userId, t.createdAt),
    index("brief_improvements_target_idx").on(t.userId, t.targetKey),
  ],
);

export const idempotency = sqliteTable("idempotency", {
  key: text("key").primaryKey(),
  scope: text("scope").notNull(),
  response: text("response").notNull(),
  createdAt: text("created_at").notNull().default(now),
});

export const auditLog = sqliteTable(
  "audit_log",
  {
    id: text("id").primaryKey(),
    at: text("at").notNull().default(now),
    actor: text("actor").notNull(),
    action: text("action").notNull(),
    source: text("source"),
    sourceRecord: text("source_record"),
    result: text("result").notNull(),
    correlationId: text("correlation_id").notNull(),
    detail: text("detail"),
  },
  (t) => [index("audit_at_idx").on(t.at)],
);

/** Paired phones (native app). The bearer token is stored only as a sha256 hash. */
export const devices = sqliteTable("devices", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  platform: text("platform").notNull().default("android"),
  tokenHash: text("token_hash").notNull().unique(),
  appVersion: text("app_version"),
  /** Firebase Cloud Messaging registration token */
  pushToken: text("push_token"),
  pushFailures: integer("push_failures").notNull().default(0),
  createdAt: text("created_at").notNull().default(now),
  lastSeenAt: text("last_seen_at").notNull().default(now),
  revokedAt: text("revoked_at"),
});

/** One-time pairing codes shown as a QR code in Settings; stored hashed, single use. */
export const pairingCodes = sqliteTable("pairing_codes", {
  codeHash: text("code_hash").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull().default(now),
  expiresAt: text("expires_at").notNull(),
  usedAt: text("used_at"),
});

/* ------------------------------------------------------------------ finance
 * Household month-end check-in and long-term plan (docs/finance.md). Money is
 * integer cents; assets positive, liabilities negative. Nothing here moves
 * money. Every money-affecting row has a version for optimistic concurrency.
 */

export const finAccounts = sqliteTable(
  "fin_accounts",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    /** checking | savings | credit_card | other_asset | other_liability */
    kind: text("kind").notNull(),
    /** cards: statement | current, chosen explicitly */
    cardBasis: text("card_basis"),
    reserveAccount: integer("reserve_account", { mode: "boolean" }).notNull().default(false),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    /** mapping to one provider record (no masks stored) */
    externalSource: text("external_source"),
    externalId: text("external_id"),
    position: integer("position").notNull().default(0),
    version: integer("version").notNull().default(1),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [uniqueIndex("fin_accounts_external_idx").on(t.externalSource, t.externalId)],
);

/** Provider account records seen during a refresh, for mapping. */
export const finExternalAccounts = sqliteTable(
  "fin_external_accounts",
  {
    source: text("source").notNull(),
    externalId: text("external_id").notNull(),
    name: text("name").notNull(),
    type: text("type"),
    /** the user marked it a duplicate of another record (never mapped) */
    ignored: integer("ignored", { mode: "boolean" }).notNull().default(false),
    lastSeenAt: text("last_seen_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.source, t.externalId] })],
);

export const finBalances = sqliteTable(
  "fin_balances",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => finAccounts.id, { onDelete: "cascade" }),
    balance: integer("balance").notNull(),
    /** current | available | statement */
    semantics: text("semantics").notNull(),
    /** monarch | manual | csv */
    source: text("source").notNull(),
    /** provider's as-of; null when unknown (never copied from fetch time) */
    asOf: text("as_of"),
    fetchedAt: text("fetched_at").notNull(),
    runId: text("run_id"),
    statementBalance: integer("statement_balance"),
    statementPaymentsCredited: integer("statement_payments_credited"),
    statementDueDate: text("statement_due_date"),
    enteredBy: text("entered_by"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("fin_balances_account_idx").on(t.accountId, t.createdAt)],
);

/** A refresh or import. The lease keeps two from running at once (and close from racing one). */
export const finRuns = sqliteTable("fin_runs", {
  id: text("id").primaryKey(),
  /** monarch | csv | manual */
  kind: text("kind").notNull(),
  requestedBy: text("requested_by").notNull(),
  /** running | succeeded | partial | failed */
  status: text("status").notNull(),
  /** ready | attention | failed, once terminal */
  outcome: text("outcome"),
  leaseUntil: text("lease_until"),
  error: text("error"),
  detail: text("detail"),
  startedAt: text("started_at").notNull().default(now),
  finishedAt: text("finished_at"),
});

export const finTransactions = sqliteTable(
  "fin_transactions",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id")
      .notNull()
      .references(() => finAccounts.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    /** provider id, or for CSV a content hash plus occurrence number within the file */
    sourceTxnId: text("source_txn_id").notNull(),
    date: text("date").notNull(),
    amount: integer("amount").notNull(),
    description: text("description").notNull().default(""),
    pending: integer("pending", { mode: "boolean" }).notNull().default(false),
    /** a later record (e.g. the posted version of a pending one) replaces this one */
    supersededBy: text("superseded_by"),
    /** overlaps a record from another source; needs a person to decide */
    ambiguous: integer("ambiguous", { mode: "boolean" }).notNull().default(false),
    runId: text("run_id"),
    importedAt: text("imported_at").notNull().default(now),
  },
  (t) => [uniqueIndex("fin_transactions_identity_idx").on(t.source, t.accountId, t.sourceTxnId), index("fin_transactions_date_idx").on(t.date)],
);

export const finCheckins = sqliteTable("fin_checkins", {
  id: text("id").primaryKey(),
  /** YYYY-MM */
  month: text("month").notNull().unique(),
  /** draft | closed */
  status: text("status").notNull().default("draft"),
  snapshotAt: text("snapshot_at"),
  /** warnings acknowledged (issue keys) with who/why */
  acknowledged: text("acknowledged").notNull().default("[]"),
  closeNote: text("close_note"),
  /** frozen result at close */
  summary: text("summary"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull().default(now),
  closedAt: text("closed_at"),
  closedBy: text("closed_by"),
  version: integer("version").notNull().default(1),
});

/** The balances a check-in is computed from (stable until someone re-snapshots). */
export const finCheckinBalances = sqliteTable(
  "fin_checkin_balances",
  {
    checkinId: text("checkin_id")
      .notNull()
      .references(() => finCheckins.id, { onDelete: "cascade" }),
    accountId: text("account_id").notNull(),
    balanceId: text("balance_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.checkinId, t.accountId] })],
);

export const finActions = sqliteTable("fin_actions", {
  id: text("id").primaryKey(),
  checkinId: text("checkin_id")
    .notNull()
    .references(() => finCheckins.id, { onDelete: "cascade" }),
  kind: text("kind").notNull(),
  label: text("label").notNull(),
  amount: integer("amount").notNull(),
  fromAccountId: text("from_account_id"),
  toAccountId: text("to_account_id"),
  date: text("date"),
  status: text("status").notNull().default("planned"),
  fundId: text("fund_id"),
  fundDecision: integer("fund_decision", { mode: "boolean" }).notNull().default(false),
  flowId: text("flow_id"),
  cardBasis: text("card_basis"),
  planEventId: text("plan_event_id"),
  note: text("note"),
  position: integer("position").notNull().default(0),
  carriedFromId: text("carried_from_id"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull().default(now),
  updatedAt: text("updated_at").notNull().default(now),
  doneAt: text("done_at"),
  doneBy: text("done_by"),
  version: integer("version").notNull().default(1),
});

/** Each side of an action and whether it's already in the snapshot, with evidence. */
export const finActionLegs = sqliteTable(
  "fin_action_legs",
  {
    actionId: text("action_id")
      .notNull()
      .references(() => finActions.id, { onDelete: "cascade" }),
    side: text("side").notNull(),
    accountId: text("account_id").notNull(),
    /** included | excluded | unknown */
    inclusion: text("inclusion").notNull().default("excluded"),
    evidence: text("evidence"),
    transactionId: text("transaction_id"),
    confirmedBy: text("confirmed_by"),
    confirmedAt: text("confirmed_at"),
  },
  (t) => [primaryKey({ columns: [t.actionId, t.side] }), uniqueIndex("fin_action_legs_txn_idx").on(t.transactionId)],
);

export const finFunds = sqliteTable("fin_funds", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  protected: integer("protected", { mode: "boolean" }).notNull().default(false),
  archived: integer("archived", { mode: "boolean" }).notNull().default(false),
  position: integer("position").notNull().default(0),
  version: integer("version").notNull().default(1),
});

export const finFundHoldings = sqliteTable(
  "fin_fund_holdings",
  {
    fundId: text("fund_id")
      .notNull()
      .references(() => finFunds.id, { onDelete: "cascade" }),
    accountId: text("account_id")
      .notNull()
      .references(() => finAccounts.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    version: integer("version").notNull().default(1),
  },
  (t) => [primaryKey({ columns: [t.fundId, t.accountId] })],
);

/** Every change to a fund holding, so a draw can be recorded exactly once per action. */
export const finFundMovements = sqliteTable(
  "fin_fund_movements",
  {
    id: text("id").primaryKey(),
    fundId: text("fund_id").notNull(),
    accountId: text("account_id").notNull(),
    /** set | consume | release */
    kind: text("kind").notNull(),
    amount: integer("amount").notNull(),
    actionId: text("action_id"),
    /** consume/release cycle for the action: one consumption per cycle, ever */
    cycle: integer("cycle").notNull().default(0),
    note: text("note"),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [uniqueIndex("fin_fund_movements_once_idx").on(t.actionId, t.fundId, t.accountId, t.kind, t.cycle)],
);

/** Reserve schedule: dated bills and paychecks. */
export const finFlows = sqliteTable("fin_flows", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  accountId: text("account_id").notNull(),
  amount: integer("amount").notNull(),
  /** next (or only) date */
  date: text("date").notNull(),
  /** none | weekly | biweekly | monthly | yearly */
  recurrence: text("recurrence").notNull().default("none"),
  reliable: integer("reliable", { mode: "boolean" }).notNull().default(false),
  fundId: text("fund_id"),
  active: integer("active", { mode: "boolean" }).notNull().default(true),
  version: integer("version").notNull().default(1),
});

export const finPlanYears = sqliteTable("fin_plan_years", {
  year: integer("year").primaryKey(),
  activeRevisionId: text("active_revision_id"),
});

export const finRevisions = sqliteTable("fin_revisions", {
  id: text("id").primaryKey(),
  year: integer("year").notNull(),
  name: text("name").notNull(),
  /** active | hypothetical | archived (read-only) */
  kind: text("kind").notNull(),
  basedOnId: text("based_on_id"),
  changeNote: text("change_note").notNull(),
  /** spreadsheet import: tab, block, range, time */
  provenance: text("provenance"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull().default(now),
  promotedAt: text("promoted_at"),
  version: integer("version").notNull().default(1),
});

/** Opening fund positions per revision (explicit, including year-to-year rollovers). */
export const finRevisionFunds = sqliteTable(
  "fin_revision_funds",
  {
    revisionId: text("revision_id")
      .notNull()
      .references(() => finRevisions.id, { onDelete: "cascade" }),
    fundId: text("fund_id").notNull(),
    opening: integer("opening").notNull().default(0),
    goal: integer("goal"),
    rolloverNote: text("rollover_note"),
  },
  (t) => [primaryKey({ columns: [t.revisionId, t.fundId] })],
);

/** Events have one identity across revisions; actuals hang off the event. */
export const finEvents = sqliteTable("fin_events", {
  id: text("id").primaryKey(),
  year: integer("year").notNull(),
  label: text("label").notNull(),
  /** income | obligation | reallocation */
  kind: text("kind").notNull(),
  /** open | partial | complete */
  status: text("status").notNull().default("open"),
  remainingAmount: integer("remaining_amount"),
  imported: integer("imported", { mode: "boolean" }).notNull().default(false),
  provenance: text("provenance"),
  createdAt: text("created_at").notNull().default(now),
  version: integer("version").notNull().default(1),
});

export const finEventEstimates = sqliteTable(
  "fin_event_estimates",
  {
    revisionId: text("revision_id")
      .notNull()
      .references(() => finRevisions.id, { onDelete: "cascade" }),
    eventId: text("event_id")
      .notNull()
      .references(() => finEvents.id, { onDelete: "cascade" }),
    date: text("date").notNull(),
    amount: integer("amount").notNull(),
    /** JSON {fundId: cents} */
    allocations: text("allocations").notNull().default("{}"),
    removed: integer("removed", { mode: "boolean" }).notNull().default(false),
  },
  (t) => [primaryKey({ columns: [t.revisionId, t.eventId] })],
);

/** A confirmed installment of an event. */
export const finActuals = sqliteTable("fin_actuals", {
  id: text("id").primaryKey(),
  eventId: text("event_id")
    .notNull()
    .references(() => finEvents.id, { onDelete: "cascade" }),
  date: text("date").notNull(),
  amount: integer("amount").notNull(),
  note: text("note"),
  actionId: text("action_id").unique(),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull().default(now),
});

/** Stored fund effects of an actual (fundId null = explicit unallocated). Corrections are new rows. */
export const finActualAllocations = sqliteTable("fin_actual_allocations", {
  id: text("id").primaryKey(),
  actualId: text("actual_id")
    .notNull()
    .references(() => finActuals.id, { onDelete: "cascade" }),
  fundId: text("fund_id"),
  amount: integer("amount").notNull(),
  correction: integer("correction", { mode: "boolean" }).notNull().default(false),
  note: text("note"),
  createdBy: text("created_by").notNull(),
  createdAt: text("created_at").notNull().default(now),
});

export const finComments = sqliteTable(
  "fin_comments",
  {
    id: text("id").primaryKey(),
    /** event | revision | checkin | action */
    targetType: text("target_type").notNull(),
    targetId: text("target_id").notNull(),
    userId: text("user_id").notNull(),
    body: text("body").notNull(),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("fin_comments_target_idx").on(t.targetType, t.targetId)],
);

/* -------------------------------------------------------------- assistant
 * Conversations with a direct model (Claude) instead of Hermes. Ownership,
 * pin/archive/share live in session_meta like Hermes sessions; runs use the
 * shared runs table. Hermes keeps its own transcripts; these are Atlas's.
 */
// Private workout documents and retry receipts; no upstream/canonical data is mutated.
export const workoutSessions = sqliteTable(
  "workout_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    document: text("document").notNull(),
    source: text("source"),
    sourceId: text("source_id"),
    sourceHash: text("source_hash"),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [index("workout_owner_idx").on(t.userId), uniqueIndex("workout_import_idx").on(t.userId, t.sourceId)],
);

export const workoutRequests = sqliteTable(
  "workout_requests",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    requestId: text("request_id").notNull(),
    hash: text("hash").notNull(),
    response: text("response").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.requestId] })],
);

export const aiSessions = sqliteTable("ai_sessions", {
  /** loc_… */
  id: text("id").primaryKey(),
  /** claude */
  backend: text("backend").notNull(),
  model: text("model").notNull(),
  title: text("title").notNull().default("New conversation"),
  createdAt: text("created_at").notNull().default(now),
  updatedAt: text("updated_at").notNull().default(now),
});

export const aiMessages = sqliteTable(
  "ai_messages",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => aiSessions.id, { onDelete: "cascade" }),
    /** user | assistant */
    role: text("role").notNull(),
    content: text("content").notNull(),
    /** summarized reasoning shown under the reply (assistant only) */
    reasoning: text("reasoning"),
    runId: text("run_id"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("ai_messages_session_idx").on(t.sessionId, t.createdAt)],
);

/**
 * Work hub (docs/work.md): a private, per-person hierarchy of AI-assisted work.
 * Areas are top-level items (parent_id null). Packets, lineage and events are
 * append-only; GitHub stays the system of record for PR state (links only mirror it).
 */
export const workItems = sqliteTable(
  "work_items",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    parentId: text("parent_id"),
    /** area | project | thread | investigation | note | conversation */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    nextAction: text("next_action").notNull().default(""),
    /** lib/work.ts WORK_STATUSES */
    status: text("status").notNull().default("captured"),
    sortOrder: integer("sort_order").notNull().default(0),
    startDate: text("start_date"),
    targetDate: text("target_date"),
    completedAt: text("completed_at"),
    /** manual | auto */
    settledKind: text("settled_kind"),
    settledReason: text("settled_reason"),
    archived: integer("archived", { mode: "boolean" }).notNull().default(false),
    /** "misc" for the built-in Miscellaneous area */
    systemKey: text("system_key"),
    /** areas only: required | optional; null = by rule (Miscellaneous and Home optional, others required; lib/work.ts areaValidationDefault) */
    validationDefault: text("validation_default"),
    /** conversation nodes: the Hermes/Claude session id (one node per session per owner) */
    sessionId: text("session_id"),
    /**
     * Tasks (items that are not areas or conversations): the session id of the task's ONE primary chat, or null
     * while it has none (server/work/primary-chat.ts). A session is primary for at most one task.
     */
    primarySessionId: text("primary_session_id"),
    /** areas only: JSON AreaSettings (lib/work.ts parseAreaSettings); null = defaults */
    settings: text("settings"),
    /** JSON array of normalised tag names (lib/item-tags.ts); colours live in work_tags */
    tags: text("tags").notNull().default("[]"),
    /** "agent:<profile>" | "person:<userId>" | null (lib/item-tags.ts); assigning never starts a run */
    assignee: text("assignee"),
    /** Decisions inbox: JSON {question, choices[], askedAt} (lib/decisions.ts) while the item needs an owner decision; null otherwise */
    decision: text("decision"),
    /**
     * Tasks: the task's own step plan, JSON [{title, state}] (lib/cw-runs.ts runStepsSchema, ≤20); null = none.
     * Drawn as step progress on the task page, the project page and the phone's live card (lib/item-progress.ts).
     */
    stepsJson: text("steps_json"),
    /** #180: "agent:<profile>" when an agent token created it (MCP); null = the person */
    createdVia: text("created_via"),
    /** #180: "agent:<profile>" when the latest field update came from an agent token; an owner edit clears it */
    updatedVia: text("updated_via"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [
    index("work_items_owner_idx").on(t.userId, t.parentId),
    uniqueIndex("work_items_system_idx").on(t.userId, t.systemKey),
    uniqueIndex("work_items_session_idx").on(t.userId, t.sessionId),
    uniqueIndex("work_items_primary_session_idx").on(t.userId, t.primarySessionId),
  ],
);

/** Per-owner tag registry (#111): colour from the token palette; created on the fly by item edits. */
export const workTags = sqliteTable(
  "work_tags",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    /** lib/item-tags.ts TAG_COLORS */
    color: text("color").notNull().default("ac"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.name] })],
);

export const workLinks = sqliteTable(
  "work_links",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    /** chat_session | github_pr | github_issue | url */
    kind: text("kind").notNull(),
    /** session id, or owner/repo#number for GitHub */
    targetId: text("target_id"),
    url: text("url"),
    title: text("title").notNull().default(""),
    /** source | implementation | evidence | reference */
    role: text("role").notNull().default("reference"),
    /** open | merged | closed */
    externalState: text("external_state"),
    stateChangedAt: text("state_changed_at"),
    /** "handoff_from": a conversation started from this item's handoff ("Continue in new conversation") */
    lineage: text("lineage"),
    /** the packet the handoff was written from (null when the item had none) */
    packetId: text("packet_id"),
    /** last read-only GitHub readback attempt (throttles automatic refresh) */
    checkedAt: text("checked_at"),
    /** why the last readback failed (cleared on success) */
    checkError: text("check_error"),
    /** PRs: combined CI state of the head commit (success | failure | pending), from check suites + commit statuses; null = unknown */
    checksState: text("checks_state"),
    checksAt: text("checks_at"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("work_links_item_idx").on(t.itemId)],
);

export const workLineage = sqliteTable(
  "work_lineage",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    childId: text("child_id").notNull(),
    /** the related source item (fork/split source; the previous parent for a move) */
    parentId: text("parent_id"),
    /** forked_from | split_from | moved_from | handoff_from */
    relation: text("relation").notNull(),
    note: text("note"),
    fromParentId: text("from_parent_id"),
    toParentId: text("to_parent_id"),
    actor: text("actor").notNull(),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("work_lineage_child_idx").on(t.childId), index("work_lineage_parent_idx").on(t.parentId)],
);

export const workPackets = sqliteTable(
  "work_packets",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    objective: text("objective").notNull(),
    inScope: text("in_scope").notNull().default(""),
    outOfScope: text("out_of_scope").notNull().default(""),
    acceptanceCriteria: text("acceptance_criteria").notNull().default(""),
    decisions: text("decisions").notNull().default(""),
    openQuestions: text("open_questions").notNull().default(""),
    context: text("context").notNull().default(""),
    validationRequired: integer("validation_required", { mode: "boolean" }).notNull().default(true),
    noValidationReason: text("no_validation_reason"),
    createdAt: text("created_at").notNull().default(now),
    createdBy: text("created_by").notNull(),
  },
  (t) => [uniqueIndex("work_packets_version_idx").on(t.itemId, t.version)],
);

export const workValidations = sqliteTable(
  "work_validations",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    metric: text("metric").notNull(),
    /** <= | >= | < | > | = */
    comparator: text("comparator").notNull(),
    threshold: real("threshold").notNull(),
    unit: text("unit").notNull().default(""),
    baseline: real("baseline"),
    observed: real("observed"),
    evidenceUrl: text("evidence_url"),
    notes: text("notes"),
    /** pending | pass | fail | waived */
    status: text("status").notNull().default("pending"),
    waiverReason: text("waiver_reason"),
    dueDate: text("due_date"),
    recordedAt: text("recorded_at"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("work_validations_item_idx").on(t.itemId)],
);

export const workEvents = sqliteTable(
  "work_events",
  {
    id: text("id").primaryKey(),
    itemId: text("item_id")
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    /** status | created | merged | closed | packet | validation | link | edit */
    kind: text("kind").notNull(),
    fromStatus: text("from_status"),
    toStatus: text("to_status"),
    reason: text("reason"),
    actor: text("actor").notNull(),
    /** where a change came from: manual | github (read-only refresh); null for ordinary edits */
    source: text("source"),
    /** #180: "agent:<profile>" when an agent token made the change on the owner's behalf; null = the person */
    via: text("via"),
    at: text("at").notNull().default(now),
  },
  (t) => [index("work_events_item_idx").on(t.itemId, t.at)],
);

/** Per-person reusable validation templates ("Add from template"). Nothing is seeded. */
export const workValidationTemplates = sqliteTable(
  "work_validation_templates",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    metric: text("metric").notNull(),
    /** <= | >= | < | > | = */
    comparator: text("comparator").notNull(),
    threshold: real("threshold").notNull(),
    unit: text("unit").notNull().default(""),
    /** due date = the day it's applied + this many days (null: no due date) */
    dueOffsetDays: integer("due_offset_days"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("work_validation_templates_owner_idx").on(t.userId)],
);

/** "item depends on item" (blocked-by). Cycle-safe (server/work/lifecycle.ts); drawn as Gantt connectors. */
export const workDependencies = sqliteTable(
  "work_dependencies",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    dependsOnId: text("depends_on_id")
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [uniqueIndex("work_dependencies_pair_idx").on(t.itemId, t.dependsOnId), index("work_dependencies_on_idx").on(t.dependsOnId)],
);

/**
 * Structural operations that can be undone (move, reorder, archive, split/fork
 * creation). Undo is only allowed for the latest operation on an item, within
 * a short window, and once (server/work/undo-rules.ts).
 */
export const workOps = sqliteTable(
  "work_ops",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    itemId: text("item_id").notNull(),
    /** move | reorder | archive | unarchive | split | fork */
    kind: text("kind").notNull(),
    /** JSON: what undo needs (previous parent and sibling order, copied link count, …) */
    payload: text("payload").notNull().default("{}"),
    /** "agent:<profile>" for ops an agent token made (longer undo window, docs/agent-tools.md) */
    via: text("via"),
    createdAt: text("created_at").notNull().default(now),
    undoneAt: text("undone_at"),
  },
  (t) => [index("work_ops_item_idx").on(t.userId, t.itemId, t.createdAt)],
);

/**
 * GitHub connections for the Work hub (Settings → Connections → GitHub): one
 * read-only token per GitHub owner (user or org). The token is AES-256-GCM
 * encrypted (server/crypto.ts) and never returned to a browser; only its last
 * four characters are shown.
 */
export const githubConnections = sqliteTable(
  "github_connections",
  {
    id: text("id").primaryKey(),
    label: text("label").notNull(),
    /** GitHub user or organization login, as entered */
    owner: text("owner").notNull(),
    /** lowercase owner: one connection per owner */
    ownerKey: text("owner_key").notNull(),
    tokenCipher: text("token_cipher").notNull(),
    tokenLast4: text("token_last4").notNull(),
    /** JSON array of repository names under `owner`; empty = every repo the token can see */
    repos: text("repos").notNull().default("[]"),
    /** the Atlas person whose Work inbox receives this token's assigned issues */
    createdBy: text("created_by")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** GitHub login of the token (from the last Test), used for assigned-issue webhooks */
    login: text("login"),
    lastTestAt: text("last_test_at"),
    lastTestOk: integer("last_test_ok", { mode: "boolean" }),
    lastTestResult: text("last_test_result"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [uniqueIndex("github_connections_owner_idx").on(t.ownerKey)],
);

/**
 * Work inbox (docs/work.md): GitHub issues assigned to you, quick captures and
 * dismissed conversations (id only: Hermes owns conversation content).
 * Accepting files it as a Work item; dismissing hides it for good.
 */
export const workInbox = sqliteTable(
  "work_inbox",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** github_issue | capture | conversation (a dismissed unfiled conversation; id only) */
    source: text("source").notNull(),
    /** GitHub issue node id, or the conversation id; null for captures */
    externalId: text("external_id"),
    connectionId: text("connection_id"),
    title: text("title").notNull().default(""),
    note: text("note").notNull().default(""),
    url: text("url"),
    /** owner/repo for GitHub issues */
    repo: text("repo"),
    number: integer("number"),
    /** open | closed (closed or unassigned issues leave the inbox) */
    state: text("state").notNull().default("open"),
    /** why it's here, shown on the row */
    reason: text("reason").notNull().default(""),
    dismissedAt: text("dismissed_at"),
    acceptedAt: text("accepted_at"),
    acceptedItemId: text("accepted_item_id"),
    /** captures (phase 5): web | pwa_share | android | shortcut | voice | api */
    channel: text("channel"),
    deviceId: text("device_id"),
    captureTokenId: text("capture_token_id"),
    /** offline replays dedupe on (user_id, client_capture_id) */
    clientCaptureId: text("client_capture_id"),
    /** none | queued | done | failed | skipped */
    triageState: text("triage_state").notNull().default("none"),
    triageSkipReason: text("triage_skip_reason"),
    suggestedTitle: text("suggested_title"),
    suggestedKind: text("suggested_kind"),
    /** a work item id; validated against the person's tree when read */
    suggestedParentId: text("suggested_parent_id"),
    suggestionConfidence: real("suggestion_confidence"),
    suggestionReason: text("suggestion_reason"),
    /** none | personal | finance | credentials */
    sensitivity: text("sensitivity").notNull().default("none"),
    latestReportId: text("latest_report_id"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("work_inbox_external_idx").on(t.userId, t.source, t.externalId),
    index("work_inbox_owner_idx").on(t.userId, t.state),
    uniqueIndex("work_inbox_client_capture_idx").on(t.userId, t.clientCaptureId),
    index("work_inbox_token_idx").on(t.captureTokenId, t.createdAt),
  ],
);

/**
 * Background AI jobs (phase 5, docs/work.md "AI actions"). Rows never store
 * prompts, model output or provider error text: only controlled codes and
 * messages. Outputs persist solely as validated ai_reports.
 */
export const aiJobs = sqliteTable(
  "ai_jobs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** research | plan | schedule | draft | triage | investigate */
    kind: text("kind").notNull(),
    /** work_item | inbox */
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    areaId: text("area_id"),
    /** lib/ai.ts JOB_STATES */
    state: text("state").notNull().default("queued"),
    /** triage | work */
    lane: text("lane").notNull(),
    /** triage | standard | deep */
    tier: text("tier").notNull(),
    model: text("model"),
    hermesProfile: text("hermes_profile"),
    visibleSession: integer("visible_session", { mode: "boolean" }).notNull().default(false),
    hermesSessionId: text("hermes_session_id"),
    hermesRunId: text("hermes_run_id"),
    idempotencyKey: text("idempotency_key").notNull(),
    params: text("params").notNull().default("{}"),
    promptVersion: text("prompt_version").notNull(),
    attempt: integer("attempt").notNull().default(0),
    maxAttempts: integer("max_attempts").notNull().default(2),
    notBefore: text("not_before").notNull().default(now),
    leaseOwner: text("lease_owner"),
    leaseUntil: text("lease_until"),
    cancelRequestedAt: text("cancel_requested_at"),
    budgetOverride: integer("budget_override", { mode: "boolean" }).notNull().default(false),
    estimateUsd: real("estimate_usd").notNull().default(0),
    costUsd: real("cost_usd"),
    /** hermes_actual | hermes_estimate | jarvis_estimate */
    costSource: text("cost_source"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    reportId: text("report_id"),
    createdAt: text("created_at").notNull().default(now),
    startedAt: text("started_at"),
    finishedAt: text("finished_at"),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("ai_jobs_idem_idx").on(t.idempotencyKey),
    index("ai_jobs_claim_idx").on(t.state, t.lane, t.notBefore),
    index("ai_jobs_subject_idx").on(t.userId, t.subjectType, t.subjectId, t.createdAt),
    index("ai_jobs_ledger_idx").on(t.userId, t.finishedAt),
  ],
);

/** Validated AI reports (research, plan, schedule, draft, investigate), owned by Atlas and exportable. */
export const aiReports = sqliteTable(
  "ai_reports",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: text("job_id").notNull(),
    kind: text("kind").notNull(),
    subjectType: text("subject_type").notNull(),
    subjectId: text("subject_id").notNull(),
    originInboxId: text("origin_inbox_id"),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    bodyMd: text("body_md").notNull().default(""),
    structured: text("structured").notNull().default("{}"),
    /** low | medium | high */
    confidence: text("confidence").notNull().default("low"),
    model: text("model"),
    promptVersion: text("prompt_version").notNull(),
    costUsd: real("cost_usd"),
    conversationId: text("conversation_id"),
    readAt: text("read_at"),
    pinnedAt: text("pinned_at"),
    archivedAt: text("archived_at"),
    /** JSON { value: useful | not_useful, note? } */
    feedback: text("feedback"),
    supersededBy: text("superseded_by"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("ai_reports_subject_idx").on(t.userId, t.subjectType, t.subjectId, t.createdAt), index("ai_reports_unread_idx").on(t.userId, t.readAt)],
);

export const aiReportSources = sqliteTable(
  "ai_report_sources",
  {
    reportId: text("report_id")
      .notNull()
      .references(() => aiReports.id, { onDelete: "cascade" }),
    idx: integer("idx").notNull(),
    /** web | github | work_item | conversation | attachment | calendar */
    kind: text("kind").notNull().default("web"),
    url: text("url"),
    title: text("title").notNull().default(""),
    quote: text("quote"),
    accessedAt: text("accessed_at"),
  },
  (t) => [primaryKey({ columns: [t.reportId, t.idx] })],
);

/** Files attached to captures. Stored outside public/ under the data dir; served only by the authenticated route. */
export const captureAttachments = sqliteTable(
  "capture_attachments",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    inboxId: text("inbox_id")
      .notNull()
      .references(() => workInbox.id, { onDelete: "cascade" }),
    /** image | text */
    kind: text("kind").notNull(),
    mime: text("mime").notNull(),
    bytes: integer("bytes").notNull(),
    sha256: text("sha256").notNull(),
    storageKey: text("storage_key").notNull(),
    width: integer("width"),
    height: integer("height"),
    /** the work item it was re-pointed to when the entry was filed */
    itemId: text("item_id"),
    createdAt: text("created_at").notNull().default(now),
    deletedAt: text("deleted_at"),
  },
  (t) => [index("capture_attachments_inbox_idx").on(t.inboxId)],
);

/** Capture-only bearer tokens (jcap_…) for HTTP Shortcuts/Tasker. sha256 at rest, shown once. */
export const captureTokens = sqliteTable(
  "capture_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    tokenHash: text("token_hash").notNull(),
    prefixHint: text("prefix_hint").notNull(),
    ratePerHour: integer("rate_per_hour").notNull().default(30),
    ratePerDay: integer("rate_per_day").notNull().default(300),
    /** inherit | triage_only | off */
    investigateMode: text("investigate_mode").notNull().default("inherit"),
    expiresAt: text("expires_at").notNull(),
    createdAt: text("created_at").notNull().default(now),
    lastUsedAt: text("last_used_at"),
    useCount: integer("use_count").notNull().default(0),
    revokedAt: text("revoked_at"),
  },
  (t) => [uniqueIndex("capture_tokens_hash_idx").on(t.tokenHash), index("capture_tokens_owner_idx").on(t.userId)],
);

/**
 * The read-only GitHub App Atlas created through the manifest flow (Settings
 * → Connections → GitHub → Create GitHub App). At most one. Client secret,
 * private key (PEM) and webhook secret are AES-256-GCM encrypted
 * (server/crypto.ts) and never leave the server.
 */
export const githubApps = sqliteTable("github_apps", {
  id: text("id").primaryKey(),
  /** GitHub's numeric App id (the JWT `iss`) */
  appId: integer("app_id").notNull(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  /** the account that owns the App registration */
  ownerLogin: text("owner_login").notNull(),
  ownerType: text("owner_type").notNull().default("User"),
  htmlUrl: text("html_url"),
  clientId: text("client_id").notNull(),
  /** null when the App was connected by id + private key (no client secret needed for read access) */
  clientSecretCipher: text("client_secret_cipher"),
  pemCipher: text("pem_cipher").notNull(),
  /** null when GitHub didn't return one (webhooks then need the legacy secret) */
  webhookSecretCipher: text("webhook_secret_cipher"),
  createdBy: text("created_by")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  createdAt: text("created_at").notNull().default(now),
  updatedAt: text("updated_at").notNull().default(now),
});

/** Installations of the App (accounts it was installed on), refreshed via the App JWT and installation webhooks. */
export const githubAppInstallations = sqliteTable("github_app_installations", {
  /** GitHub installation id */
  id: integer("id").primaryKey(),
  appRowId: text("app_row_id")
    .notNull()
    .references(() => githubApps.id, { onDelete: "cascade" }),
  accountLogin: text("account_login").notNull(),
  /** lowercase login, matched against repo owners and the account allowlist */
  accountKey: text("account_key").notNull(),
  /** User | Organization */
  accountType: text("account_type").notNull().default("User"),
  /** all | selected */
  repositorySelection: text("repository_selection").notNull().default("selected"),
  /** JSON array of repository names the installation covers (as last read); null = not read yet */
  repos: text("repos"),
  suspended: integer("suspended", { mode: "boolean" }).notNull().default(false),
  updatedAt: text("updated_at").notNull().default(now),
});

/**
 * One-time `state` values for the manifest flow: sha256 of the state, bound to
 * the admin and their session, short-lived (10 min), deleted when used.
 */
export const githubAppStates = sqliteTable("github_app_states", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** sha256 of the session cookie (or "proxy:<user>" in proxy auth mode) */
  sessionKey: text("session_key").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at").notNull().default(now),
});

/** X-GitHub-Delivery ids already handled by the read-only webhook (dedupe; pruned after 7 days). */
export const workGithubDeliveries = sqliteTable("work_github_deliveries", {
  id: text("id").primaryKey(),
  event: text("event").notNull(),
  outcome: text("outcome").notNull().default(""),
  receivedAt: text("received_at").notNull().default(now),
});

export const dashboards = sqliteTable("dashboards", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull().default("Dashboard"),
  createdAt: text("created_at").notNull().default(now),
  updatedAt: text("updated_at").notNull().default(now),
});

export const dashboardWidgets = sqliteTable(
  "dashboard_widgets",
  {
    id: text("id").primaryKey(),
    dashboardId: text("dashboard_id")
      .notNull()
      .references(() => dashboards.id, { onDelete: "cascade" }),
    /** lib/work.ts WIDGET_KINDS */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    config: text("config").notNull().default("{}"),
    position: integer("position").notNull().default(0),
    /** sm | md | lg */
    size: text("size").notNull().default("md"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [index("dashboard_widgets_idx").on(t.dashboardId, t.position)],
);

/**
 * Per-person persisted Hermes conversation list: the Areas views render from it
 * at once and refresh it in the background (stale-while-revalidate; Hermes'
 * own list takes 4–9 s). Hermes owns the conversations: rows are a cache of
 * what this person last saw, re-checked for access on every read.
 */
export const conversationIndex = sqliteTable("conversation_index", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** JSON SessionSummary[] (Hermes rows only; Claude-direct ones are read live) */
  sessions: text("sessions").notNull().default("[]"),
  /** false while only the fast first page is stored */
  complete: integer("complete", { mode: "boolean" }).notNull().default(false),
  refreshedAt: text("refreshed_at"),
  attemptedAt: text("attempted_at"),
  lastError: text("last_error"),
  /** last time the person opened a view using it (the warmer skips idle people) */
  accessedAt: text("accessed_at").notNull().default(now),
});

/**
 * C4 read state: when this person last read a conversation (and how many
 * messages it had then). `session_id = "*"` is the per-person baseline set by
 * "Mark all read" (and on first use, so existing chats don't all show unread).
 * Hermes owns the messages; this only keeps the read marker.
 */
export const conversationReads = sqliteTable(
  "conversation_reads",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull(),
    readAt: text("read_at").notNull().default(now),
    /** message count at read time, when Hermes reported one */
    readCount: integer("read_count"),
    lastMessageId: text("last_message_id"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.sessionId] })],
);

/**
 * Smart-UI surfaces (phase 6, docs/smart-ui.md): one validated `jarvis-ui@1`
 * block from an assistant message. The canonical spec is stored on first
 * render so apply can check that every intent was really offered (and so the
 * surface reopens if Hermes compacts history). Per person; never model text in logs.
 */
export const uiSurfaces = sqliteTable(
  "ui_surfaces",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** message · coordinator · report */
    origin: text("origin").notNull().default("message"),
    sessionId: text("session_id"),
    /** sha256 of the assistant message text (stable across live stream and transcript) */
    messageKey: text("message_key"),
    blockIndex: integer("block_index").notNull().default(0),
    reportId: text("report_id"),
    catalog: text("catalog").notNull(),
    specHash: text("spec_hash").notNull(),
    /** canonical spec JSON (≤ 64 KB) */
    specJson: text("spec_json").notNull(),
    /** UI state: checklist ticks (≤ 16 KB) */
    stateJson: text("state_json").notNull().default("{}"),
    /** JSON AppliedEntry[] */
    appliedJson: text("applied_json").notNull().default("[]"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [uniqueIndex("ui_surfaces_key_idx").on(t.userId, t.sessionId, t.messageKey, t.blockIndex), index("ui_surfaces_session_idx").on(t.sessionId)],
);

/**
 * Chat Links side panel: URLs seen in a conversation (auto-collected from user,
 * assistant and tool messages), with cached titles and the owner's pin/remove.
 * Additive; keyed by conversation + canonical URL.
 */
export const conversationLinks = sqliteTable(
  "conversation_links",
  {
    sessionId: text("session_id").notNull(),
    url: text("url").notNull(),
    kind: text("kind").notNull(), // artifact | github | web
    title: text("title"),
    /** GitHub PR/issue state (open/closed/merged) when known */
    state: text("state"),
    pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
    removed: integer("removed", { mode: "boolean" }).notNull().default(false),
    source: text("source"),
    firstSeenAt: text("first_seen_at"),
    resolvedAt: text("resolved_at"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.sessionId, t.url] }), index("conversation_links_session_idx").on(t.sessionId)],
);

/** Chat attachments (files & pictures, PR B). Bytes live under ${JARVIS_DATA_DIR}/chat-files/<userId>/<id> (0600). */
export const chatFiles = sqliteTable(
  "chat_files",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id").notNull(),
    userId: text("user_id").notNull(),
    name: text("name").notNull(),
    mime: text("mime").notNull(),
    kind: text("kind").notNull(), // image | pdf | text
    bytes: integer("bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
    storageKey: text("storage_key").notNull(),
    /** extracted text (pdf/text) sent to the model */
    extractedText: text("extracted_text"),
    textStatus: text("text_status"), // ok | none | truncated
    locationRemoved: integer("location_removed", { mode: "boolean" }).notNull().default(false),
    /** run that carried it; null while it's still a draft chip in the composer */
    runId: text("run_id"),
    sentAt: text("sent_at"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("chat_files_session_idx").on(t.sessionId), index("chat_files_user_idx").on(t.userId)],
);

/**
 * Workflows (docs/workflows.md, spec W1): a saved, versioned recipe for a kind
 * of conversation. `workflows` is the head; `workflow_versions` are immutable
 * `jarvis-workflow@1` definitions (validated, ≤ 32 KB). Per owner. Built-in
 * surfaces (brief/week/pr) are listed from code, not stored here.
 */
export const workflows = sqliteTable(
  "workflows",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    icon: text("icon").notNull(),
    hue: text("hue"),
    /** default filing area (work item id); null = resolve `routing.area` by path at start */
    areaId: text("area_id"),
    /** draft | active | archived (imports always arrive as draft) */
    status: text("status").notNull().default("draft"),
    currentVersion: integer("current_version").notNull().default(1),
    /** sha256 of the canonical current definition (import dedupe) */
    definitionHash: text("definition_hash").notNull(),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [uniqueIndex("workflows_owner_slug_idx").on(t.ownerId, t.slug), index("workflows_owner_status_idx").on(t.ownerId, t.status)],
);

export const workflowVersions = sqliteTable(
  "workflow_versions",
  {
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** user id, or "import" / "agent:<profile>" */
    createdBy: text("created_by").notNull(),
    changeNote: text("change_note"),
    definitionJson: text("definition_json").notNull(),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.workflowId, t.version] })],
);

/** Owner-managed places for the Place smart field (§12.7). lat/lng null when location stripping was on; never sent to AI. */
export const savedPlaces = sqliteTable(
  "saved_places",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    addressText: text("address_text"),
    lat: real("lat"),
    lng: real("lng"),
    radiusM: integer("radius_m").notNull().default(300),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("saved_places_owner_idx").on(t.ownerId)],
);

/** Remembered form values per workflow field (`last` / `recentValues`, keep 20 per field; §12.9 field_memory). */
export const rememberedFieldValues = sqliteTable(
  "remembered_field_values",
  {
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    fieldId: text("field_id").notNull(),
    /** sha256 of the canonical value JSON */
    valueKey: text("value_key").notNull(),
    valueJson: text("value_json").notNull(),
    count: integer("count").notNull().default(1),
    usedAt: text("used_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.workflowId, t.fieldId, t.valueKey] }), index("remembered_field_values_recent_idx").on(t.workflowId, t.fieldId, t.usedAt)],
);

/**
 * Workflow runs (W2, spec §2.3): one live notebook per started workflow, pinned
 * to the definition version, linked to its Hermes conversation and optional
 * work item. `capture` is the current state (≤ 256 KB); `capture_log` holds
 * every change with its inverse op for Undo (D2) and audit; `proposals` are
 * AI-proposed form values awaiting a tap (§12.8).
 */
export const workflowRuns = sqliteTable(
  "workflow_runs",
  {
    id: text("id").primaryKey(),
    ownerId: text("owner_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    workflowId: text("workflow_id")
      .notNull()
      .references(() => workflows.id, { onDelete: "cascade" }),
    version: integer("version").notNull(),
    /** Hermes session id; null until the first run is posted */
    conversationId: text("conversation_id"),
    itemId: text("item_id"),
    areaId: text("area_id"),
    title: text("title").notNull(),
    /** live | ended | abandoned */
    status: text("status").notNull().default("live"),
    captureJson: text("capture_json").notNull().default("{}"),
    captureLogJson: text("capture_log_json").notNull().default("[]"),
    proposalsJson: text("proposals_json").notNull().default("[]"),
    /** palette | share | schedule | area | resume | gallery */
    triggeredBy: text("triggered_by").notNull().default("palette"),
    startedAt: text("started_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
    endedAt: text("ended_at"),
    /** W4: end-of-session summary text; agent drafts are `proposed` until the owner accepts them */
    summary: text("summary"),
    /** none | proposed | accepted */
    summaryState: text("summary_state").notNull().default("none"),
    /** W4: work items created from the action checklist [{index, itemId, title}] (confirmed writes only) */
    promotedJson: text("promoted_json").notNull().default("[]"),
    /** #141: last confirmed Google Drive save {fileId, url, path, name, kind, savedAt} (null = never saved) */
    driveExportJson: text("drive_export_json"),
  },
  (t) => [
    index("workflow_runs_owner_status_idx").on(t.ownerId, t.status),
    index("workflow_runs_workflow_idx").on(t.workflowId, t.startedAt),
    index("workflow_runs_conversation_idx").on(t.conversationId),
  ],
);

/**
 * W4 (D6): opt-in reminder per workflow. Remind-only: the dispatcher task
 * sends a notification linking to the start form; it never starts a model run.
 */
export const workflowReminders = sqliteTable("workflow_reminders", {
  workflowId: text("workflow_id")
    .primaryKey()
    .references(() => workflows.id, { onDelete: "cascade" }),
  ownerId: text("owner_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
  /** 0 = Sunday … 6 = Saturday, owner timezone */
  day: integer("day").notNull().default(0),
  /** HH:MM, owner timezone */
  time: text("time").notNull().default("09:45"),
  /** owner-local date of the last reminder sent (once per day) */
  lastSentDate: text("last_sent_date"),
  updatedAt: text("updated_at").notNull().default(now),
});

/**
 * Scoped agent tokens (docs/agent-tools.md): a Hermes profile acting for the owner through
 * /api/mcp only. Only the sha256 of the token is stored; it is shown once when minted.
 * Scopes never include Finance (server/agent-access/scopes.ts).
 */
export const agentTokens = sqliteTable(
  "agent_tokens",
  {
    id: text("id").primaryKey(),
    /** sha256 hex of the full token */
    tokenHash: text("token_hash").notNull(),
    /** last 4 characters, for recognising it in the list */
    hint: text("hint").notNull(),
    name: text("name").notNull(),
    /** Hermes profile the agent runs as (attribution: agent:<profile>) */
    profile: text("profile").notNull(),
    /** JSON array of scope ids */
    scopes: text("scopes").notNull().default("[]"),
    /** the owner it acts for */
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: text("created_at").notNull().default(now),
    lastUsedAt: text("last_used_at"),
    revokedAt: text("revoked_at"),
  },
  (t) => [uniqueIndex("agent_tokens_hash_idx").on(t.tokenHash), index("agent_tokens_user_idx").on(t.userId)],
);

/**
 * Suggestions a coordinator wrote for its channel (task threads H1-H7): a card the owner may Start or Send.
 * Never applied by Atlas; Start and Send are the owner's tap. Evidence is the owner's own tasks the reason comes
 * from, and a suggestion goes stale once any of it stops being true.
 */
export const suggestions = sqliteTable(
  "suggestions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** the channel (area) it is for */
    channelId: text("channel_id").notNull(),
    /** the coordinator profile that wrote it */
    profile: text("profile").notNull(),
    /** "review", "next_step"…: the owner can lower or stop a kind */
    topic: text("topic").notNull(),
    /** start | steer */
    act: text("act").notNull(),
    /** the task to start or steer; null: Start creates a task titled `title` in the channel */
    itemId: text("item_id"),
    title: text("title").notNull(),
    why: text("why").notNull(),
    /** what the agent is told */
    brief: text("brief").notNull(),
    evidenceJson: text("evidence_json").notNull().default("[]"),
    /** the scheduled run that wrote it (null: written in a chat with jarvis_suggest) */
    runId: text("run_id"),
    /** open | starting (Start in flight) | started | dismissed | stale | replaced */
    state: text("state").notNull().default("open"),
    hiddenUntil: text("hidden_until"),
    /** after Start/Send: the task it worked on and the op that undoes it */
    resultItemId: text("result_item_id"),
    resultJson: text("result_json"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [index("suggestions_user_state_idx").on(t.userId, t.state), index("suggestions_channel_idx").on(t.channelId, t.state)],
);

/** The owner's say on a kind of suggestion in a channel (H5): Not now lowers it, "Don't suggest this" stops it. */
export const suggestionTopics = sqliteTable(
  "suggestion_topics",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    channelId: text("channel_id").notNull(),
    topic: text("topic").notNull(),
    weight: integer("weight").notNull().default(0),
    blocked: integer("blocked", { mode: "boolean" }).notNull().default(false),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.channelId, t.topic] })],
);

/** Owner-managed coordinator schedules. New rows always start disabled. */
export const scheduledJobs = sqliteTable(
  "scheduled_jobs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    areaId: text("area_id"),
    title: text("title").notNull(),
    kind: text("kind").notNull(),
    prompt: text("prompt").notNull(),
    scheduleJson: text("schedule_json").notNull(),
    tz: text("tz").notNull(),
    overnight: integer("overnight", { mode: "boolean" }).notNull().default(false),
    enabled: integer("enabled", { mode: "boolean" }).notNull().default(false),
    templateKey: text("template_key"),
    sessionId: text("session_id"),
    lastRunAt: text("last_run_at"),
    lastStatus: text("last_status").notNull().default("never"),
    lastError: text("last_error"),
    consecutiveFailures: integer("consecutive_failures").notNull().default(0),
    /** soft delete: the run ledger (daily cap, digest) must outlive the schedule (#230) */
    deletedAt: text("deleted_at"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [index("scheduled_jobs_user_idx").on(t.userId)],
);

export const scheduledJobRuns = sqliteTable(
  "scheduled_job_runs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    jobId: text("job_id")
      .notNull()
      .references(() => scheduledJobs.id, { onDelete: "cascade" }),
    slot: text("slot").notNull(),
    status: text("status").notNull().default("running"),
    silent: integer("silent", { mode: "boolean" }).notNull().default(false),
    hermesRunId: text("hermes_run_id"),
    sessionId: text("session_id"),
    agentRunId: text("agent_run_id"),
    profile: text("profile"),
    startedAt: text("started_at").notNull().default(now),
    finishedAt: text("finished_at"),
    summary: text("summary"),
    report: text("report"),
    error: text("error"),
    changesJson: text("changes_json").notNull().default("[]"),
    decisionsJson: text("decisions_json").notNull().default("[]"),
    refusedJson: text("refused_json").notNull().default("[]"),
  },
  (t) => [uniqueIndex("scheduled_job_runs_slot_idx").on(t.jobId, t.slot), index("scheduled_job_runs_user_at_idx").on(t.userId, t.startedAt)],
);

/** Runs an agent registered on an item through MCP or the scheduler; shown in the agent runs panel. */
export const agentRuns = sqliteTable(
  "agent_runs",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    itemId: text("item_id")
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    tokenId: text("token_id"),
    profile: text("profile").notNull(),
    title: text("title").notNull(),
    /** running | waiting | done | failed */
    state: text("state").notNull().default("running"),
    summary: text("summary"),
    prUrl: text("pr_url"),
    hermesSessionId: text("hermes_session_id"),
    /** the coordinator's own handle for the delegation (Hermes delegate_task id/batch); run_start is idempotent on it */
    delegationId: text("delegation_id"),
    /** where the sub-agent transcript lives on the agent's host (shown as copyable text, never read by Atlas) */
    transcriptPath: text("transcript_path"),
    /** JSON [{title, state, summary?}] child summaries of a delegation batch (max 20) */
    childrenJson: text("children_json"),
    startedAt: text("started_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
    finishedAt: text("finished_at"),
    /** When the run's chat was last active, as the ended-chat check last read it (server/work/session-end.ts). */
    chatActiveAt: text("chat_active_at"),
    /** CW-2: per-owner display number (R-n), never reused; assigned on insert (server/work/registered-runs.ts) */
    seq: integer("seq"),
    /** CW-2: the run that delegated this one (sub-agent tree); same owner */
    parentRunId: text("parent_run_id"),
    /** CW-2: JSON [{stage: build|ci|review|merge|deploy|live, state: pending|running|ok|failed|skipped, label?, url?}] (lib/cw-runs.ts) */
    pipelineJson: text("pipeline_json"),
    /** JSON [{title, state: pending|running|done|skipped|failed}] the run's own plan, ≤ 20 (lib/cw-runs.ts runStepsSchema); drives the phone's live card */
    stepsJson: text("steps_json"),
    /** CW-2: JSON {name, holder?, since?} lock/gate the run holds or waits on (lib/cw-runs.ts) */
    lockJson: text("lock_json"),
    /** CW-2: when the run was marked interrupted (its coordinator session ended); cleared on resume */
    interruptedAt: text("interrupted_at"),
  },
  (t) => [index("agent_runs_item_idx").on(t.userId, t.itemId), index("agent_runs_seq_idx").on(t.userId, t.seq)],
);

/**
 * CW-2 owner decisions (D-n). Several open per item; `work_items.decision` stays as the
 * back-compat projection of the item's head decision (server/work/decision-store.ts keeps
 * them in sync). Only the owner session answers; agents raise and supersede their own.
 */
export const decisions = sqliteTable(
  "decisions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** D-n display number, per owner, never reused */
    seq: integer("seq").notNull(),
    itemId: text("item_id")
      .notNull()
      .references(() => workItems.id, { onDelete: "cascade" }),
    /** agent_runs.id of the raising run (no FK: the run can be pruned while the decision stays) */
    runId: text("run_id"),
    question: text("question").notNull(),
    /** JSON string[] (≤ 6) one-tap choices */
    choicesJson: text("choices_json").notNull().default("[]"),
    recommended: text("recommended"),
    /** JSON RiskFlag[] (lib/cw-decisions.ts); [] = low risk */
    riskJson: text("risk_json").notNull().default("[]"),
    /** JSON DecisionPack {why?, facts[], options[], evidence[], unblocks[]} (lib/cw-decisions.ts) */
    packJson: text("pack_json").notNull().default("{}"),
    /** full proposed content (legacy `detail`) */
    detail: text("detail"),
    /** server-built next step (legacy `action`), JSON {label, href} */
    actionJson: text("action_json"),
    /** applied when expires_at passes; only ever on low-risk decisions */
    defaultChoice: text("default_choice"),
    expiresAt: text("expires_at"),
    /** open | answered | defaulted | superseded | deferred | withdrawn */
    state: text("state").notNull().default("open"),
    answeredChoice: text("answered_choice"),
    answeredAt: text("answered_at"),
    /** queue | item | default | push | chat */
    answeredVia: text("answered_via"),
    deferredUntil: text("deferred_until"),
    supersededBy: text("superseded_by"),
    /** "agent:<profile>" | "person:<userId>" | "system:<what>" */
    raisedBy: text("raised_by").notNull(),
    /** legacy askedAt of the work_items.decision JSON this row mirrors (pairs restores on undo) */
    askedAt: text("asked_at").notNull().default(now),
    /**
     * Task threads E3/E4: the answer is posted into the agent's chat once the Undo window has passed.
     * pending (waits for deliver_after) | sent (posted, read-back due) | delivered (read back) | failed | null (nowhere to post).
     */
    deliveryState: text("delivery_state"),
    /** the chat the answer goes to: the task's primary chat, else the raising run's */
    deliverySession: text("delivery_session"),
    deliverAfter: text("deliver_after"),
    deliveredAt: text("delivered_at"),
    deliveryError: text("delivery_error"),
    /** a steer: the turn it was queued on. Delivered once that turn ends without handing it back as pending_steer. */
    deliveryRun: text("delivery_run"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("decisions_seq_idx").on(t.userId, t.seq),
    index("decisions_delivery_idx").on(t.deliveryState, t.deliverAfter),
    index("decisions_item_idx").on(t.userId, t.itemId, t.state),
    index("decisions_state_idx").on(t.userId, t.state, t.expiresAt),
  ],
);

/** CW-4 structured run events (folded notices, progress, CI/deploy, locks): append-only. */
export const runEvents = sqliteTable(
  "run_events",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    runId: text("run_id")
      .notNull()
      .references(() => agentRuns.id, { onDelete: "cascade" }),
    /** lib/cw-runs.ts RUN_EVENT_TYPES */
    type: text("type").notNull(),
    summary: text("summary").notNull().default(""),
    payloadJson: text("payload_json").notNull().default("{}"),
    via: text("via"),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [index("run_events_run_idx").on(t.runId, t.createdAt), index("run_events_user_idx").on(t.userId, t.createdAt)],
);

/** CW: when the owner last looked at a coordinator surface (chat | needs | running | …), for "Since HH:MM" and "Done since you looked". */
export const ownerMarkers = sqliteTable(
  "owner_markers",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    surface: text("surface").notNull(),
    lastLookedAt: text("last_looked_at").notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.surface] })],
);

/** 👍/👎 on an assistant message (chat, coordinator, smart card); the Feedback inbox + daily triage read it. */
export const messageFeedback = sqliteTable(
  "message_feedback",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: text("session_id").notNull(),
    messageId: text("message_id").notNull(),
    /** chat | coordinator | card */
    surface: text("surface").notNull(),
    /** up | down */
    rating: text("rating").notNull(),
    reasonsJson: text("reasons_json").notNull().default("[]"),
    note: text("note").notNull().default(""),
    excerpt: text("excerpt").notNull().default(""),
    profile: text("profile").notNull().default("default"),
    areaId: text("area_id"),
    model: text("model"),
    toolsJson: text("tools_json").notNull().default("[]"),
    /** new | triaged | fixed | wont_fix */
    status: text("status").notNull().default("new"),
    fixRequestedAt: text("fix_requested_at"),
    itemId: text("item_id"),
    /** scheduled_job_runs.id of the triage run that has it in flight (cleared if that run fails) */
    triageRunId: text("triage_run_id"),
    triagedAt: text("triaged_at"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("message_feedback_msg_idx").on(t.userId, t.sessionId, t.messageId),
    index("message_feedback_user_status_idx").on(t.userId, t.status, t.createdAt),
  ],
);

/**
 * Capture AI triage (owner request 2026-11-12, lib/capture-triage.ts): one row per capture, so a
 * capture is acted on at most once (unique inbox_id; retries reuse the row). `plan_json` is the
 * VALIDATED action block of the triage output (no prompt, no raw model text); the outcome links the
 * work item the capture became, the Skylight write (Undo) or the D-n decision it raised.
 */
export const captureTriage = sqliteTable(
  "capture_triage",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    inboxId: text("inbox_id").notNull(),
    /** planned | applying | done | needs_input | suggested | filed | failed | undone | skipped */
    state: text("state").notNull().default("planned"),
    planJson: text("plan_json").notNull().default("{}"),
    /** sha256 of the executed action (idempotency across retries) */
    actionHash: text("action_hash"),
    /** back-filled capture: only acts when the capture names the target system */
    backfill: integer("backfill", { mode: "boolean" }).notNull().default(false),
    /** the action the owner picked in the decision (JSON ResolvedAction) */
    chosenJson: text("chosen_json"),
    summary: text("summary").notNull().default(""),
    itemId: text("item_id"),
    skylightWriteId: text("skylight_write_id"),
    decisionId: text("decision_id"),
    runId: text("run_id"),
    profile: text("profile"),
    errorCode: text("error_code"),
    attempts: integer("attempts").notNull().default(0),
    notBefore: text("not_before").notNull().default(now),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [
    uniqueIndex("capture_triage_inbox_idx").on(t.inboxId),
    index("capture_triage_state_idx").on(t.state, t.notBefore),
    index("capture_triage_item_idx").on(t.itemId),
    index("capture_triage_decision_idx").on(t.decisionId),
  ],
);

/**
 * Insights (docs/insights.md): what the brief noticed about the person, kept past the day it was written so
 * it can be archived, put off until tomorrow or turned into tasks. One row per insight; `dedupe_key` (kind +
 * normalised title) stops a rebuilt or later brief from raising an insight the person already archived or
 * acted on. Thumbs stay on the brief's feedback table (`brief_id` + `block:<block_id>`).
 */
export const insights = sqliteTable(
  "insights",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** noticed | idea | take (the brief's insight, idea and callout cards) */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** JSON string[]: small things to do, which Act turns into tasks */
    stepsJson: text("steps_json").notNull().default("[]"),
    ask: text("ask"),
    /** the area its tasks go to (null: Miscellaneous) */
    areaId: text("area_id"),
    /** brief: written by a brief build */
    source: text("source").notNull().default("brief"),
    briefId: text("brief_id"),
    blockId: text("block_id"),
    /** the local day it was first raised */
    date: text("date").notNull(),
    /** open | later | archived | acted */
    status: text("status").notNull().default("open"),
    /** Later: back on this local day (YYYY-MM-DD) */
    snoozeUntil: text("snooze_until"),
    /** JSON { itemId, opId }[]: the tasks Act made, and the work ops that undo them */
    actedJson: text("acted_json").notNull().default("[]"),
    dedupeKey: text("dedupe_key").notNull(),
    decidedAt: text("decided_at"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [uniqueIndex("insights_user_dedupe_idx").on(t.userId, t.dedupeKey), index("insights_user_status_idx").on(t.userId, t.status)],
);

/**
 * What the person values, one row per life area, with its weight (the weights add up to 100) and the rules
 * that sort their time into it: calendars by name, then title keywords; workouts go to the area marked for
 * them (docs/values.md).
 */
export const lifeValues = sqliteTable(
  "life_values",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    lifeArea: text("life_area").notNull(),
    statement: text("statement").notNull().default(""),
    /** 0–100; a person's weights add up to 100 */
    weight: integer("weight").notNull(),
    sort: integer("sort").notNull().default(0),
    /** atlas: written here. import: from a Life Progress export */
    source: text("source").notNull().default("atlas"),
    /** JSON string[]: calendar names whose events count here */
    calendarsJson: text("calendars_json").notNull().default("[]"),
    /** JSON string[]: words in an event title that count it here */
    keywordsJson: text("keywords_json").notNull().default("[]"),
    countsWorkouts: integer("counts_workouts", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [uniqueIndex("life_values_user_area_idx").on(t.userId, t.lifeArea)],
);

/**
 * Where time went: one row per calendar event per local day it touched, and one per finished workout, filled
 * by an hourly job. Rows keep the calendar and title, so the life area is worked out when read and a changed
 * rule re-sorts past weeks too.
 */
export const timeAllocation = sqliteTable(
  "time_allocation",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** calendar | workout */
    source: text("source").notNull(),
    /** the event or workout id */
    ref: text("ref").notNull(),
    /** the local day (YYYY-MM-DD) */
    day: text("day").notNull(),
    /** when it started (ISO) */
    ts: text("ts").notNull(),
    minutes: integer("minutes").notNull(),
    title: text("title").notNull().default(""),
    calendar: text("calendar"),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.source, t.ref, t.day] }), index("time_allocation_user_day_idx").on(t.userId, t.day)],
);

/** A weekly target tracked like a habit: ticked by hand, counted from workouts, or from calendar events whose title matches. */
export const commitments = sqliteTable(
  "commitments",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    lifeArea: text("life_area"),
    targetPerWeek: integer("target_per_week").notNull(),
    /** manual | workouts | calendar */
    countedBy: text("counted_by").notNull().default("manual"),
    /** calendar: the words an event title must contain */
    match: text("match"),
    sort: integer("sort").notNull().default(0),
    archivedAt: text("archived_at"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [index("commitments_user_idx").on(t.userId)],
);

/** A day a manual commitment was ticked. */
export const commitmentChecks = sqliteTable(
  "commitment_checks",
  {
    commitmentId: text("commitment_id")
      .notNull()
      .references(() => commitments.id, { onDelete: "cascade" }),
    day: text("day").notNull(),
    createdAt: text("created_at").notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.commitmentId, t.day] })],
);

/**
 * The artifact registry (objects plan, "Make and the artifact registry"): a durable output with a kind, versions and
 * where it came from (the session and task that made it, or the routine). Rows are registered by an agent, by the
 * owner, or by Atlas itself for a PR a run recorded (`source_key` = "pr:<url>", so that is idempotent). The artifact
 * itself lives at its url or path; Atlas keeps the record, never a copy.
 */
export const artifacts = sqliteTable(
  "artifacts",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    /** doc | page | dashboard | pr | file | other (lib/artifacts.ts) */
    kind: text("kind").notNull(),
    /** draft | live | superseded */
    state: text("state").notNull().default("draft"),
    url: text("url"),
    /** a file path on the runtime that made it, shown as copyable text (never read by Atlas) */
    path: text("path"),
    areaId: text("area_id"),
    itemId: text("item_id"),
    /** the coordinator run (agent_runs.id) that made it */
    runId: text("run_id"),
    /** the chat session it was made in, when no run recorded it */
    sessionId: text("session_id"),
    /** the routine (workflow slug) that makes it, for recurring ones */
    routine: text("routine"),
    version: integer("version").notNull().default(1),
    /** the version this one replaces */
    supersedesId: text("supersedes_id"),
    /** owner | agent:<profile> | atlas (registered from a run's PR) */
    createdVia: text("created_via").notNull().default("owner"),
    /** dedupe key for automatic registration (pr:<url>) */
    sourceKey: text("source_key"),
    createdAt: text("created_at").notNull().default(now),
    updatedAt: text("updated_at").notNull().default(now),
  },
  (t) => [
    index("artifacts_user_idx").on(t.userId, t.updatedAt),
    index("artifacts_item_idx").on(t.userId, t.itemId),
    uniqueIndex("artifacts_source_key_idx").on(t.userId, t.sourceKey),
  ],
);
