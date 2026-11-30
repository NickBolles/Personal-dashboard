export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { logSetupCodeIfUnclaimed } = await import("./server/auth");
  const { startWorker } = await import("./server/worker");
  try {
    logSetupCodeIfUnclaimed();
  } catch (err) {
    console.error("[jarvis] startup check failed", err);
  }
  // startWorker() is a no-op with JARVIS_DISABLE_WORKER=true (production).
  startWorker();
  // The Work GitHub poller is separate from the worker: it only arms itself when a GitHub
  // connection exists and work.github.poll_minutes > 0 (server/work/github-poller.ts).
  try {
    const { startWorkGithubPoller } = await import("./server/work/github-poller");
    startWorkGithubPoller();
  } catch (err) {
    console.error("[jarvis] work GitHub poller didn't start", (err as Error).message);
  }
  // Standalone push dispatcher (independent of JARVIS_DISABLE_WORKER; skips while the worker runs).
  try {
    const { startNotificationDispatcher } = await import("./server/notifications/dispatcher");
    const { getAiSettings } = await import("./server/ai/settings");
    startNotificationDispatcher(getAiSettings().dispatchSeconds);
  } catch (err) {
    console.error("[jarvis] push dispatcher didn't start", (err as Error).message);
  }
  // Keep the Areas conversation index warm (stale-while-revalidate; Hermes' list takes 4–9 s).
  try {
    const { registerDispatcherTask } = await import("./server/notifications/dispatcher");
    const { warmConversationIndexes } = await import("./server/work/conversations");
    registerDispatcherTask("conversation_index_warm", 60_000, (now) => warmConversationIndexes(now));
  } catch (err) {
    console.error("[jarvis] conversation warmer didn't start", (err as Error).message);
  }
  // Coordinator parity: sub-agents of recently active filed conversations become item runs without the chat open.
  try {
    const { registerDispatcherTask } = await import("./server/notifications/dispatcher");
    const { reconcileDelegatedRuns } = await import("./server/work/delegated-reconcile");
    registerDispatcherTask("coordinator_run_reconcile", 5 * 60_000, (now) => reconcileDelegatedRuns(now));
    // CW-2: runs whose coordinator session ended become interrupted (one Hermes session GET each, bounded).
    const { markEndedSessionRuns } = await import("./server/work/session-end");
    registerDispatcherTask("coordinator_session_end", 5 * 60_000, (now) =>
      markEndedSessionRuns(now).catch((e) => console.error("[jarvis] session-end pass failed", (e as Error).message.slice(0, 200))),
    );
  } catch (err) {
    console.error("[jarvis] coordinator run reconcile didn't start", (err as Error).message);
  }
  // Scheduled coordinator jobs run independently of the general worker in production.
  try {
    const { registerDispatcherTask } = await import("./server/notifications/dispatcher");
    const { tickSchedules } = await import("./server/agents/scheduler");
    registerDispatcherTask("scheduled_jobs", 30_000, (now) => tickSchedules(now));
  } catch (err) {
    console.error("[jarvis] scheduled jobs didn't start", (err as Error).message);
  }
  // CW-3: deferred decisions come back when due; LOW-RISK defaults apply on expiry (audited, undoable).
  try {
    const { registerDispatcherTask } = await import("./server/notifications/dispatcher");
    const { applyDueDecisions } = await import("./server/work/decision-store");
    registerDispatcherTask("decision_defaults", 60_000, (now) => applyDueDecisions(now));
    // Task threads E3: an answer reaches the agent's chat once its Undo window has passed, and is read back.
    const { deliverAnswers, DELIVERY_EVERY_MS } = await import("./server/work/answer-delivery");
    registerDispatcherTask("answer_delivery", DELIVERY_EVERY_MS, (now) =>
      deliverAnswers(now).catch((e) => console.error("[jarvis] answer delivery failed", (e as Error).message.slice(0, 200))),
    );
    const { decisionDigest } = await import("./server/work/cw-push");
    registerDispatcherTask("decision_digest", 10 * 60_000, (now) => decisionDigest(now));
  } catch (err) {
    console.error("[jarvis] decision defaults didn't start", (err as Error).message);
  }
  // Capture AI triage (owner request 2026-11-12): apply planned capture actions; one-time 14-day back-fill.
  try {
    const { registerDispatcherTask } = await import("./server/notifications/dispatcher");
    const { registerCaptureTriage } = await import("./server/capture/triage");
    registerCaptureTriage(registerDispatcherTask);
  } catch (err) {
    console.error("[jarvis] capture triage didn't start", (err as Error).message);
  }
  // Daily brief: one background build per person who asked for it, once their build time has passed (docs/brief.md).
  try {
    const { registerDispatcherTask } = await import("./server/notifications/dispatcher");
    const { briefAutoTick } = await import("./server/brief");
    registerDispatcherTask("brief_auto", 5 * 60_000, (now) =>
      briefAutoTick(now).catch((e) => console.error("[jarvis] brief auto-build failed", (e as Error).message.slice(0, 200))),
    );
  } catch (err) {
    console.error("[jarvis] brief auto-build didn't start", (err as Error).message);
  }
  // Values (docs/values.md): where time went, hourly; the Sunday 7 PM write-up of the week into Insights.
  try {
    const { registerDispatcherTask } = await import("./server/notifications/dispatcher");
    const { recordTimeTick, weeklyTick } = await import("./server/values/weekly");
    registerDispatcherTask("time_allocation", 60 * 60_000, (now) => recordTimeTick(now));
    registerDispatcherTask("weekly_write_up", 10 * 60_000, (now) => weeklyTick(now));
  } catch (err) {
    console.error("[jarvis] values jobs didn't start", (err as Error).message);
  }
  // Workflow reminders (W4, D6): opt-in, remind-only notifications; never start a model run.
  try {
    const { registerDispatcherTask } = await import("./server/notifications/dispatcher");
    const { sendDueReminders } = await import("./server/workflows/outputs");
    registerDispatcherTask("workflow_reminders", 60_000, (now) => sendDueReminders(now));
  } catch (err) {
    console.error("[jarvis] workflow reminders didn't start", (err as Error).message);
  }
  // Integration failure alerts: the worker derives them in tick(), but production runs with it
  // disabled, so failing syncs (e.g. Skylight) were never surfaced. Read-only check of recorded streaks.
  try {
    const { config } = await import("./server/config");
    if (!config.workerEnabled) {
      const { registerDispatcherTask } = await import("./server/notifications/dispatcher");
      const { alertIntegrationFailures } = await import("./server/worker");
      registerDispatcherTask("integration_failure_alerts", 5 * 60_000, (now) => alertIntegrationFailures(now));
    }
  } catch (err) {
    console.error("[jarvis] integration failure alerts didn't start", (err as Error).message);
  }
  // AI job runner: only arms itself while ai.enabled and Hermes is configured (server/ai/runner.ts).
  try {
    const { startAiRunner } = await import("./server/ai/runner");
    startAiRunner();
  } catch (err) {
    console.error("[jarvis] AI runner didn't start", (err as Error).message);
  }
}
