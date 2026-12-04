"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  Button,
  ButtonLink,
  Chip,
  EmptyState,
  Field,
  Input,
  LoadingState,
  Page,
  PageHeader,
  Row,
  SectionHeader,
  SelectPicker,
  TwoLineRow,
} from "@/components/ui";
import { useCurrentArea } from "@/components/navigation/AtlasBar";
import { api } from "@/lib/client/api";
import { COORDINATOR_PROMPT } from "@/lib/quick-actions";
import {
  ARTIFACT_KIND_LABEL,
  ARTIFACT_KIND_PLURAL,
  ARTIFACT_KINDS,
  ARTIFACT_STATE_LABEL,
  MAKE_TYPES,
  madeBy,
  shelfOf,
  type Artifact,
  type ArtifactKind,
} from "@/lib/artifacts";
import "@/components/sessions/sessions.css";

type Routine = {
  id: string;
  slug: string;
  name: string;
  status: "draft" | "active" | "archived";
  area: string | null;
  description: string | null;
  triggers: string[];
};

export const ARTIFACTS_KEY = ["artifacts"] as const;

/** Ask Atlas for something new: prefill its composer with the type up front. It never sends by itself. */
export function askAtlas(text: string) {
  window.dispatchEvent(new CustomEvent(COORDINATOR_PROMPT, { detail: { text, target: "chief" } }));
}

function CreateBar() {
  const [kind, setKind] = useState<ArtifactKind>("page");
  const [what, setWhat] = useState("");
  const type = MAKE_TYPES.find((t) => t.kind === kind) ?? MAKE_TYPES[0];
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const said = what.trim().replace(/\s+/g, " ");
    if (!said) return;
    askAtlas(type.prompt(said));
    setWhat("");
  };
  return (
    <form className="mk-create" onSubmit={submit} aria-label="Make something" data-testid="make-create">
      <SelectPicker
        id="make-type"
        label="Type"
        testId="make-type"
        value={kind}
        active
        options={MAKE_TYPES.map((t) => ({ value: t.kind, label: t.label }))}
        onChange={(v) => setKind(v as ArtifactKind)}
      />
      <div className="mk-what">
        <Field id="make-what" label={`What should the ${type.label.toLowerCase()} be?`}>
          <Input id="make-what" value={what} onChange={(e) => setWhat(e.target.value)} placeholder="e.g. this week's training plan" autoComplete="off" />
        </Field>
      </div>
      <Button type="submit" variant="primary" disabled={!what.trim()}>
        Ask Atlas
      </Button>
    </form>
  );
}

function Routines() {
  const q = useQuery({
    queryKey: ["workflows"],
    queryFn: ({ signal }) => api.get<{ workflows: Routine[] }>("/api/workflows", signal),
    select: (r) => r.workflows.filter((w) => w.status === "active"),
  });
  return (
    <section aria-label="Routines" data-testid="make-routines">
      <SectionHeader
        label="Routines"
        count={q.data?.length}
        action={
          <ButtonLink size="sm" variant="ghost" href="/workflows">
            See all
          </ButtonLink>
        }
      />
      {q.isLoading ? (
        <LoadingState label="Loading routines" />
      ) : q.data?.length ? (
        <div className="mk-routines">
          {q.data.map((w) => (
            <Row key={w.id} href={`/workflows/${encodeURIComponent(w.slug)}`} title={w.name} meta={w.triggers.length ? w.triggers.join(" · ") : `/${w.slug}`} />
          ))}
        </div>
      ) : (
        <p className="ses-note">No routines are switched on. Workflows you turn on run here on their schedule.</p>
      )}
    </section>
  );
}

/** One thing on the shelf: its title, then what made it and for which task, then version and state. */
export function ArtifactRow({ a }: { a: Artifact }) {
  return (
    <TwoLineRow
      href={`/make/${encodeURIComponent(a.id)}`}
      title={a.title}
      sub={madeBy(a)}
      meta={`${a.version > 1 ? `v${a.version} · ` : ""}${ARTIFACT_STATE_LABEL[a.state]}`}
      className="mk-row"
    />
  );
}

function Shelf() {
  const { areas } = useCurrentArea(true, true);
  const [area, setArea] = useState("");
  const [kind, setKind] = useState<ArtifactKind | null>(null);
  const qs = new URLSearchParams();
  if (area) qs.set("area", area);
  if (kind) qs.set("kind", kind);
  const q = useQuery({
    queryKey: [...ARTIFACTS_KEY, "shelf", area, kind],
    queryFn: ({ signal }) => api.get<{ artifacts: Artifact[] }>(`/api/artifacts${qs.size ? `?${qs}` : ""}`, signal),
  });
  const shelf = shelfOf(q.data?.artifacts ?? []);
  return (
    <section aria-label="Made" data-testid="make-shelf">
      <SectionHeader label="Made" />
      <div className="mk-filters">
        <SelectPicker
          id="make-area"
          label="Area"
          testId="make-area"
          value={area}
          options={[{ value: "", label: "Every area" }, ...areas.map((a) => ({ value: a.id, label: a.title }))]}
          onChange={setArea}
        />
        {ARTIFACT_KINDS.map((k) => (
          <Chip key={k} selected={kind === k} onClick={() => setKind(kind === k ? null : k)}>
            {ARTIFACT_KIND_PLURAL[k]}
          </Chip>
        ))}
      </div>
      {q.isLoading ? (
        <LoadingState label="Loading what Atlas made" />
      ) : shelf.length ? (
        shelf.map((g) => (
          <section key={g.kind} aria-label={ARTIFACT_KIND_PLURAL[g.kind]} data-kind={g.kind}>
            <SectionHeader label={ARTIFACT_KIND_PLURAL[g.kind]} count={g.items.length} />
            {g.items.map((a) => (
              <ArtifactRow key={a.id} a={a} />
            ))}
          </section>
        ))
      ) : (
        <EmptyState title={kind ? `No ${ARTIFACT_KIND_PLURAL[kind].toLowerCase()} yet` : "Nothing made yet"}>
          {kind === "pr" || !kind
            ? "Pull requests that agent runs open show up here by themselves. Ask Atlas above for a page, doc or dashboard and it lands here when it's registered."
            : `Ask Atlas above for a ${ARTIFACT_KIND_LABEL[kind].toLowerCase()} and it lands here when it's registered.`}
        </EmptyState>
      )}
    </section>
  );
}

/**
 * Make (objects plan, "Make and the artifact registry"): ask for something new with its type named up front, the
 * routines that run on their own, and the shelf of what agents made, grouped by kind, each with where it came from.
 */
export function MakeView() {
  return (
    <Page>
      <PageHeader title="Make" subtitle="Ask for something new, see your routines, and find what your agents made." />
      <CreateBar />
      <Routines />
      <Shelf />
    </Page>
  );
}
