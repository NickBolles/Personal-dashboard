/** Live task progress (docs/android.md): a run's steps drive one silent, in-place FCM card per run on the phone. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@/server/notifications/fcm", async (orig) => ({
  ...(await orig<typeof import("@/server/notifications/fcm")>()),
  sendFcmToUser: vi.fn(async () => ({ sent: 1, failed: 0, total: 1 })),
}));

import { __setTestDatabase } from "@/server/db";
import { claimInstance, createSession, resolveUser, type CurrentUser } from "@/server/auth";
import { __resetAgentRate, mintAgentToken } from "@/server/agent-access/tokens";
import { createItem } from "@/server/work/store";
import { sendFcmToUser } from "@/server/notifications/fcm";
import { MIN_GAP_MS, liveProgressSettings, noteRunProgress, setLiveProgress } from "@/server/notifications/live-progress";
import { runProgress } from "@/lib/cw-runs";
import * as mcpRoute from "@/app/api/mcp/route";
import * as liveRoute from "@/app/api/devices/live-progress/route";

const cid = "live-progress-test";
let owner: CurrentUser;
let session: string;
let token: string;
let itemId: string;
let n = 0;

async function call(name: string, args: Record<string, unknown>) {
  const res = await mcpRoute.POST(
    new NextRequest("http://localhost/api/mcp", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args } }),
    }),
  );
  const json = await res.json();
  return { isError: !!json.result.isError, value: JSON.parse(json.result.content[0].text) as { runId: string; ref: string; error?: string } };
}
const sent = () => vi.mocked(sendFcmToUser).mock.calls.map((c) => c[1]);
const last = () => sent().at(-1)!;
const plan = (current: number, total = 4) =>
  Array.from({ length: total }, (_, i) => ({ title: `Step ${i + 1}`, state: i < current ? "done" : i === current ? "running" : "pending" }));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  vi.setSystemTime(new Date("2026-12-12T15:00:00Z"));
  __setTestDatabase();
  __resetAgentRate();
  const id = claimInstance({ setupCode: "TESTCODE", name: "Owner", passcode: "synthetic-pass" });
  session = createSession(id).token;
  owner = resolveUser(new Headers(), session)!;
  token = mintAgentToken(owner, { name: "Worker", profile: "devchief", scopes: ["work.read", "runs.write"] }, cid).token;
  const area = createItem(owner, { kind: "area", title: "Workshop" }, cid);
  itemId = createItem(owner, { kind: "thread", title: "Holiday ad campaign", parentId: area.id }, cid).id;
});
afterEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe("runProgress", () => {
  it("reads the current step from the plan, then pipeline stages, then nothing", () => {
    expect(runProgress({ state: "running", stepsJson: JSON.stringify(plan(2)) })).toEqual({
      step: 3,
      total: 4,
      text: "Step 3",
      segments: ["d", "d", "r", "p"],
    });
    // No running step: the first pending one is current.
    const waiting = [
      { title: "A", state: "done" },
      { title: "B", state: "pending" },
    ];
    expect(runProgress({ state: "waiting", stepsJson: JSON.stringify(waiting) })).toMatchObject({ step: 2, segments: ["d", "r"] });
    expect(
      runProgress({
        state: "running",
        pipelineJson: JSON.stringify([
          { stage: "build", state: "ok" },
          { stage: "ci", state: "running" },
          { stage: "merge", state: "pending" },
        ]),
      }),
    ).toEqual({ step: 2, total: 3, text: "Checks", segments: ["d", "r", "p"] });
    expect(runProgress({ state: "running" }, "Reading the ad rules")).toEqual({ step: 0, total: 0, text: "Reading the ad rules", segments: [] });
    expect(runProgress({ state: "done", stepsJson: JSON.stringify(plan(1)), summary: "Shipped" })).toMatchObject({
      step: 4,
      total: 4,
      segments: ["d", "d", "d", "d"],
    });
    expect(runProgress({ state: "running", stepsJson: "not json" })).toMatchObject({ total: 0 });
  });
});

describe("live card messages", () => {
  it("sends the task title, step, step text and task chat link when a run starts and on each step", async () => {
    const run = await call("jarvis_run_start", { itemId, title: "Campaign run", steps: plan(0, 7) });
    expect(run.isError).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toMatchObject({
      type: "run_progress",
      runId: run.value.runId,
      ref: run.value.ref,
      itemId,
      title: "Holiday ad campaign",
      state: "running",
      step: "1",
      steps: "7",
      text: "Step 1",
      segments: "rpppppp",
      url: `/areas?item=${encodeURIComponent(itemId)}&tab=chat&session=${run.value.ref}`,
    });
    expect(vi.mocked(sendFcmToUser).mock.calls.at(-1)![2]).toEqual({ urgency: "normal" });

    await call("jarvis_run_event", { runId: run.value.ref, type: "progress", summary: "On to step 4", payload: { steps: plan(3, 7) } });
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toMatchObject({ step: "4", text: "Step 4", segments: "dddrppp" });
    expect(Number(last().seq)).toBeGreaterThan(Number(sent()[0]!.seq));
  });

  it("coalesces word-only changes to one send per gap, but sends a new step or state at once", async () => {
    const run = await call("jarvis_run_start", { itemId, title: "Quiet run" });
    await vi.advanceTimersByTimeAsync(1);
    expect(sent()).toHaveLength(1);
    expect(last()).toMatchObject({ step: "0", steps: "0", text: "Working" });
    for (const s of ["one", "two", "three"]) await call("jarvis_run_event", { runId: run.value.ref, type: "progress", summary: s });
    await vi.advanceTimersByTimeAsync(1);
    expect(sent()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    expect(sent()).toHaveLength(2);
    expect(last().text).toBe("three");

    await call("jarvis_run_update", { runId: run.value.ref, state: "waiting" });
    await vi.advanceTimersByTimeAsync(1);
    expect(sent()).toHaveLength(3);
    expect(last().state).toBe("waiting");
    expect(vi.mocked(sendFcmToUser).mock.calls.at(-1)![2]).toEqual({ urgency: "high" });

    await call("jarvis_run_update", { runId: run.value.ref, state: "done", summary: "Campaign ready for your review" });
    await vi.advanceTimersByTimeAsync(1);
    expect(last()).toMatchObject({ state: "done", text: "Campaign ready for your review" });
  });

  it("reads an ended session as failed, so the phone takes the card down", async () => {
    const run = await call("jarvis_run_start", { itemId, title: "Ends" });
    await call("jarvis_run_update", { runId: run.value.ref, state: "interrupted" });
    await vi.advanceTimersByTimeAsync(1);
    expect(last().state).toBe("failed");
  });

  it("never sends credential-like text to the push service", async () => {
    const run = await call("jarvis_run_start", { itemId, title: "Secrets", steps: [{ title: "password: hunter2hunter2", state: "running" }] });
    await vi.advanceTimersByTimeAsync(1);
    expect(JSON.stringify(last())).not.toContain("hunter2");
    expect(run.isError).toBe(false);
  });

  it("follows the owner's setting: tasks only by default, sub-agents with all, nothing when off", async () => {
    expect(liveProgressSettings(owner.id)).toEqual({ mode: "tasks" });
    const parent = await call("jarvis_run_start", { itemId, title: "Parent" });
    await call("jarvis_run_start", { itemId, title: "Child", parentRunId: parent.value.ref });
    await vi.advanceTimersByTimeAsync(1);
    expect(sent().map((d) => d.runId)).toEqual([parent.value.runId]);

    setLiveProgress(owner.id, "all");
    await call("jarvis_run_start", { itemId, title: "Child 2", parentRunId: parent.value.ref });
    await vi.advanceTimersByTimeAsync(1);
    expect(sent()).toHaveLength(2);

    setLiveProgress(owner.id, "off");
    noteRunProgress(parent.value.runId);
    await call("jarvis_run_update", { runId: parent.value.ref, state: "done" });
    await vi.advanceTimersByTimeAsync(MIN_GAP_MS);
    expect(sent()).toHaveLength(2);
  });

  it("rejects a bad plan", async () => {
    const r = await call("jarvis_run_start", { itemId, title: "Bad", steps: [{ title: "x", state: "maybe" }] });
    expect(r.value.error).toBe("validation");
  });
});

describe("settings route", () => {
  it("reads and saves the owner's choice", async () => {
    const ctx = { params: Promise.resolve({}) };
    const put = await liveRoute.PUT(
      new NextRequest("http://localhost/api/devices/live-progress", {
        method: "PUT",
        headers: { cookie: `jarvis_session=${session}`, "x-jarvis-csrf": "1", "content-type": "application/json" },
        body: JSON.stringify({ mode: "off" }),
      }),
      ctx,
    );
    expect(await put.json()).toEqual({ mode: "off" });
    const get = await liveRoute.GET(new NextRequest("http://localhost/api/devices/live-progress", { headers: { cookie: `jarvis_session=${session}` } }), ctx);
    expect(await get.json()).toEqual({ mode: "off" });
  });
});
