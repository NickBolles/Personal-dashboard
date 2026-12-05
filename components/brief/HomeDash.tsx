"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, newIdempotencyKey } from "@/lib/client/api";
import type { SessionSummary } from "@/lib/hermes";
import { SMART_CAPABILITY } from "@/lib/jarvis-ui/types";
import { Button, Dot, Input, useToast } from "@/components/ui";
import type { CoordinatorResponse } from "@/components/coordinator/CoordinatorThread";
import { SendIcon } from "@/components/icons";
import { OPEN_COORDINATOR_EVENT } from "@/components/navigation/commands";
import { useCoordinatorRuns } from "@/components/coordinator/running/useCoordinatorRuns";
import { RUNNING_MAX, runningNow } from "@/lib/home-dash";

/** Atlas thread's address from the global coordinator, made (and pinned as Atlas thread) when there is none yet. */
async function atlasThread(): Promise<string> {
  const g = await api.get<CoordinatorResponse | { area: null }>("/api/work/coordinator/global");
  if (!g.area) throw new Error("There's no Atlas yet");
  const d = g as CoordinatorResponse;
  if (d.excluded) throw new Error("Atlas is turned off for this area");
  if (d.sessionId) return d.sessionId;
  const s = await api.post<SessionSummary>("/api/hermes/sessions", { title: `${d.area.title} coordinator`, areaId: d.area.id });
  await api.put(`/api/work/items/${encodeURIComponent(d.area.id)}/coordinator`, { sessionId: s.id });
  return s.id;
}

/**
 * Home's Atlas call-out: say something to Atlas without leaving Home. What is typed goes to Atlas thread as it is,
 * then Atlas opens so the reply is in view; nothing is sent until Send. The send is the call-out's own, so it does
 * not wait on the panel being on screen.
 */
export function AtlasCallout() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [text, setText] = useState("");
  const send = useMutation({
    mutationFn: async (input: string) => {
      const sid = await atlasThread();
      await api.post(`/api/hermes/sessions/${encodeURIComponent(sid)}/runs`, {
        input,
        idempotencyKey: newIdempotencyKey("callout"),
        capabilities: [SMART_CAPABILITY],
      });
      return sid;
    },
    onSuccess: (sid) => {
      setText("");
      void qc.invalidateQueries({ queryKey: ["work", "coordinator"] });
      void qc.invalidateQueries({ queryKey: ["session", sid] });
      window.dispatchEvent(new Event(OPEN_COORDINATOR_EVENT));
    },
    onError: (err) => toast(`Not sent: ${(err as Error).message}`, "danger"),
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value || send.isPending) return;
    send.mutate(value.slice(0, 8000));
  };
  return (
    <section className="home-callout" aria-labelledby="home-callout-h" data-testid="home-callout">
      <div className="home-callout-h">
        <span className="home-callout-mark" aria-hidden="true">
          A
        </span>
        <h2 id="home-callout-h">Atlas</h2>
        <Button variant="ghost" size="sm" onClick={() => window.dispatchEvent(new Event(OPEN_COORDINATOR_EVENT))}>
          Open chat
        </Button>
      </div>
      <p>Ask about anything, or hand me something to do.</p>
      <form className="home-callout-form" onSubmit={submit} autoComplete="off">
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="Ask Atlas" aria-label="Ask Atlas" maxLength={8000} enterKeyHint="send" />
        <Button type="submit" variant="agent" size="sm" iconOnly icon={<SendIcon className="h-4 w-4" />} disabled={!text.trim() || send.isPending}>
          Send to Atlas
        </Button>
      </form>
    </section>
  );
}

/** What is running for the owner right now: one chip per run, linking to its task. Not drawn while nothing runs. */
export function RunningNow() {
  const q = useCoordinatorRuns();
  const chips = runningNow(q.data?.runs ?? []);
  if (!chips.length) return null;
  const shown = chips.slice(0, RUNNING_MAX);
  return (
    <section aria-labelledby="home-running-h" data-testid="home-running">
      <div className="home-running-head">
        <h2 className="brief-h" id="home-running-h">
          Running now
        </h2>
        {chips.length > shown.length ? (
          <Link href="?coord=running" className="home-running-more">
            All {chips.length}
          </Link>
        ) : null}
      </div>
      <ul className="home-running">
        {shown.map((c) => (
          <li key={c.id}>
            <Link
              href={c.href}
              className="home-run"
              data-state={c.state}
              aria-label={`${c.title}: ${c.state === "waiting" ? "waiting on you" : "running"} (${c.ref})`}
            >
              <Dot tone={c.state === "waiting" ? "wn" : "ai"} live={c.state === "running"} />
              <span className="home-run-t">{c.title}</span>
              <span className="home-run-s">{c.state === "waiting" ? "Waiting on you" : "Running"}</span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
