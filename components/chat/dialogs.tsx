"use client";
import { refreshSessionLists } from "@/lib/client/session-lists";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api, newIdempotencyKey } from "@/lib/client/api";
import type { RunView, SessionSummary, TimelineItem } from "@/lib/hermes";
import { Dialog, Field, useToast } from "@/components/ui";
import { Button, inputCls } from "@/components/ui/legacy";

export function RenameDialog({ open, onClose, session }: { open: boolean; onClose: () => void; session: SessionSummary }) {
  const [title, setTitle] = useState(session.title);
  const qc = useQueryClient();
  const { toast } = useToast();
  useEffect(() => setTitle(session.title), [session.title, open]);
  const m = useMutation({
    mutationFn: () => api.patch(`/api/hermes/sessions/${encodeURIComponent(session.id)}`, { title: title.trim() || null }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["session", session.id] });
      refreshSessionLists(qc);
      toast("Renamed", "ok");
      onClose();
    },
    onError: (e) => toast((e as Error).message, "danger"),
  });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Rename conversation"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={m.isPending} onClick={() => m.mutate()}>
            Save
          </Button>
        </>
      }
    >
      <Field id="rename-title" label="Title">
        <input
          id="rename-title"
          data-autofocus
          className={inputCls}
          value={title}
          maxLength={200}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && m.mutate()}
        />
      </Field>
    </Dialog>
  );
}

export function ForkDialog({
  open,
  onClose,
  session,
  fromMessage,
  onForked,
}: {
  open: boolean;
  onClose: () => void;
  session: SessionSummary;
  fromMessage?: TimelineItem;
  /** The fork exists. Left out, the dialog opens it as a chat page. */
  onForked?: (session: SessionSummary) => void;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [prompt, setPrompt] = useState("");
  const [key] = useState(() => newIdempotencyKey("fork"));
  useEffect(() => {
    if (open) {
      setTitle(`${session.title} (fork)`);
      setPrompt("");
    }
  }, [open, session.title]);
  const needsPrompt = Boolean(fromMessage);
  const isHermes = session.source !== "claude";
  const m = useMutation({
    mutationFn: () =>
      api.post<{ session: SessionSummary; run?: RunView }>(`/api/hermes/sessions/${encodeURIComponent(session.id)}/fork`, {
        title: title.trim() || undefined,
        fromMessageId: fromMessage?.id,
        prompt: prompt.trim() || undefined,
        idempotencyKey: key,
      }),
    onSuccess: (res) => {
      refreshSessionLists(qc);
      qc.invalidateQueries({ queryKey: ["session", session.id] });
      toast(
        fromMessage
          ? "Text restart created. The original conversation is unchanged."
          : isHermes
            ? "Fork created. Hermes marks the source as branched; its messages are unchanged."
            : "Fork created. The original conversation is unchanged.",
        "ok",
      );
      onClose();
      if (onForked) onForked(res.session);
      else router.push(`/chat/${encodeURIComponent(res.session.id)}${res.run ? `?run=${encodeURIComponent(res.run.runId)}` : ""}`);
    },
    onError: (e) => toast((e as Error).message, "danger"),
  });
  const preview = fromMessage && "text" in fromMessage ? fromMessage.text : undefined;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={fromMessage ? (isHermes ? "Restart with text through this message" : "Fork from this message") : "Fork latest state"}
      description={
        fromMessage
          ? isHermes
            ? "Seeds a new conversation with text through this message, not a full Hermes fork. Requires a complete transcript under 500 messages and a text-only prefix; tool, reasoning, or non-text context is refused. Parent model and system settings are not copied."
            : "Starts a new conversation that carries the context up to and including the selected message."
          : isHermes
            ? "Copies the full transcript with Hermes’ native fork. Hermes marks the source as branched; its messages stay unchanged."
            : "Starts a new conversation with a copy of the full transcript."
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" busy={m.isPending} disabled={needsPrompt && !prompt.trim()} onClick={() => m.mutate()}>
            {fromMessage && isHermes ? "Restart with text" : "Create fork"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <p className="rounded-xl bg-ok-soft p-3 text-sm text-ok">
          The original conversation’s messages stay exactly as they are. Both conversations link to each other.
        </p>
        {preview ? (
          <div className="rounded-xl border border-line bg-surface-2 p-3">
            <p className="text-xs font-medium text-muted">Fork point</p>
            <p className="[overflow-wrap:anywhere] mt-1 whitespace-pre-wrap line-clamp-4 text-sm">{preview}</p>
          </div>
        ) : null}
        <Field id="fork-title" label="Title (optional)">
          <input id="fork-title" data-autofocus className={inputCls} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
        </Field>
        <Field
          id="fork-prompt"
          label={needsPrompt ? "First prompt" : "First prompt (optional)"}
          hint={needsPrompt ? "Required: the context is sent together with your first message." : undefined}
        >
          <textarea id="fork-prompt" rows={3} className={inputCls} value={prompt} onChange={(e) => setPrompt(e.target.value)} />
        </Field>
      </div>
    </Dialog>
  );
}
