"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, ButtonLink, EmptyState, Field, Input, LoadingState, Page, Row, SectionHeader, Segmented, useNow, useToast } from "@/components/ui";
import { ExternalIcon } from "@/components/icons";
import { api } from "@/lib/client/api";
import { ARTIFACT_KIND_LABEL, ARTIFACT_STATE_LABEL, madeBy, prLabel, reviseText, type Artifact, type ArtifactState } from "@/lib/artifacts";
import { relativeTime } from "@/lib/time";
import { ARTIFACTS_KEY, askAtlas } from "./MakeView";
import "@/components/sessions/sessions.css";

type Detail = { artifact: Artifact; versions: Artifact[] };

/**
 * One artifact (objects plan, "Artifact view"): what it is and where it came from, how to open it, its versions, and
 * Revise, which asks Atlas for the next version the same way the create bar does.
 */
export function ArtifactView({ id }: { id: string }) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const now = useNow(60_000);
  const key = [...ARTIFACTS_KEY, "one", id];
  const q = useQuery({ queryKey: key, queryFn: ({ signal }) => api.get<Detail>(`/api/artifacts/${encodeURIComponent(id)}`, signal) });
  const [what, setWhat] = useState("");
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState<{ from: ArtifactState; to: ArtifactState; undone?: boolean } | null>(null);

  if (q.isLoading)
    return (
      <Page width="narrow">
        <LoadingState label="Loading artifact" />
      </Page>
    );
  const a = q.data?.artifact;
  if (!a)
    return (
      <Page width="narrow">
        <EmptyState
          title="Nothing here"
          action={
            <ButtonLink size="sm" variant="secondary" href="/make">
              Back to Make
            </ButtonLink>
          }
        >
          It may belong to a task that is archived, or the link is wrong.
        </EmptyState>
      </Page>
    );
  const versions = q.data?.versions ?? [a];

  const setState = async (to: ArtifactState, undo = false) => {
    setBusy(true);
    try {
      const r = await api.patch<{ artifact: Artifact; undo: { state: ArtifactState } }>(`/api/artifacts/${encodeURIComponent(a.id)}`, { state: to });
      setLast(undo && last ? { ...last, undone: true } : { from: r.undo.state, to });
      await qc.invalidateQueries({ queryKey: ARTIFACTS_KEY });
    } catch (err) {
      toast((err as Error).message, "danger");
    } finally {
      setBusy(false);
    }
  };
  const revise = (e: React.FormEvent) => {
    e.preventDefault();
    askAtlas(reviseText(a, what));
    setWhat("");
  };
  const label = a.kind === "pr" ? (prLabel(a.url) ?? "Open pull request") : `Open ${ARTIFACT_KIND_LABEL[a.kind].toLowerCase()}`;

  return (
    <Page width="narrow">
      <header className="ses-head" data-testid="artifact-head">
        <div className="ses-head-main">
          <span className="ses-eyebrow">
            <span>{ARTIFACT_KIND_LABEL[a.kind]}</span>
            <span>v{a.version}</span>
            <span data-testid="artifact-state">{ARTIFACT_STATE_LABEL[a.state]}</span>
            {a.area ? <span>{a.area.title}</span> : null}
          </span>
          <h1 className="ses-title">{a.title}</h1>
          <p className="ses-prov">
            {a.session ? (
              <>
                Made by <Link href={`/sessions/${encodeURIComponent(a.session.id)}`}>{a.session.ref ?? a.session.title}</Link>
              </>
            ) : (
              madeBy({ ...a, task: null, area: null })
            )}
            {a.task ? (
              <>
                {" "}
                for <Link href={`/areas?item=${encodeURIComponent(a.task.id)}`}>{a.task.title}</Link>
              </>
            ) : null}
            {" · "}updated {relativeTime(a.updatedAt, now)}
          </p>
        </div>
      </header>

      <div className="ses-acts">
        {a.url ? (
          <ButtonLink size="sm" variant="secondary" href={a.url} external icon={<ExternalIcon className="h-3.5 w-3.5" />}>
            {label}
          </ButtonLink>
        ) : null}
        {a.state !== "superseded" ? (
          <Segmented
            label="State"
            value={a.state}
            options={[
              { value: "draft", label: "Draft" },
              { value: "live", label: "Live" },
            ]}
            onChange={(v) => (busy || v === a.state ? undefined : void setState(v))}
          />
        ) : null}
      </div>
      {a.path ? <p className="ses-path">{a.path}</p> : null}
      {last ? (
        <div className="ses-acts" data-testid="artifact-state-saved">
          <span role="status" className="ses-note">
            {last.undone ? `Back to ${ARTIFACT_STATE_LABEL[last.from]}.` : `Marked ${ARTIFACT_STATE_LABEL[last.to]}.`}
          </span>
          {last.undone ? null : (
            <Button size="sm" variant="ghost" loading={busy} onClick={() => void setState(last.from, true)}>
              Undo
            </Button>
          )}
        </div>
      ) : null}

      {a.state !== "superseded" ? (
        <form className="mk-create ses-block" onSubmit={revise} aria-label="Revise" data-testid="artifact-revise">
          <div className="mk-what">
            <Field id="artifact-revise" label="What should change?" hint="Atlas drafts the next version; nothing is sent until you send it.">
              <Input
                id="artifact-revise"
                value={what}
                onChange={(e) => setWhat(e.target.value)}
                placeholder="e.g. add last week's numbers"
                autoComplete="off"
              />
            </Field>
          </div>
          <Button type="submit" variant="primary">
            Revise
          </Button>
        </form>
      ) : (
        <p className="ses-note">A newer version replaced this one.</p>
      )}

      <section className="ses-block" aria-label="Versions">
        <SectionHeader label="Versions" count={versions.length} />
        {versions
          .slice()
          .reverse()
          .map((v) => (
            <Row
              key={v.id}
              href={`/make/${encodeURIComponent(v.id)}`}
              current={v.id === a.id}
              title={`v${v.version} · ${v.title}`}
              meta={`${ARTIFACT_STATE_LABEL[v.state]} · ${relativeTime(v.createdAt, now)}`}
            />
          ))}
      </section>
    </Page>
  );
}
