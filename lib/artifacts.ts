/**
 * Artifacts (objects plan): a durable output with a kind, versions and where it came from. Client-safe types,
 * validation and pure helpers; persistence in server/artifacts/store.ts.
 */
import { z } from "zod";

export const ARTIFACT_KINDS = ["doc", "page", "dashboard", "pr", "file", "other"] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];
export const ARTIFACT_KIND_LABEL: Record<ArtifactKind, string> = { doc: "Doc", page: "Page", dashboard: "Dashboard", pr: "PR", file: "File", other: "Other" };
export const ARTIFACT_KIND_PLURAL: Record<ArtifactKind, string> = {
  doc: "Docs",
  page: "Pages",
  dashboard: "Dashboards",
  pr: "Pull requests",
  file: "Files",
  other: "Other",
};

export const ARTIFACT_STATES = ["draft", "live", "superseded"] as const;
export type ArtifactState = (typeof ARTIFACT_STATES)[number];
export const ARTIFACT_STATE_LABEL: Record<ArtifactState, string> = { draft: "Draft", live: "Live", superseded: "Superseded" };

export type Artifact = {
  id: string;
  title: string;
  kind: ArtifactKind;
  state: ArtifactState;
  url: string | null;
  path: string | null;
  area: { id: string; title: string } | null;
  task: { id: string; title: string } | null;
  /** The session that made it (R-n for a run, or the chat it was made in). */
  session: { id: string; ref: string | null; title: string } | null;
  routine: string | null;
  version: number;
  supersedesId: string | null;
  createdVia: string;
  createdAt: string;
  updatedAt: string;
};

/** Only https links are opened or stored; anything else is refused. */
export const httpsUrl = z
  .string()
  .trim()
  .max(2000)
  .regex(/^https:\/\/\S+$/i, "Use an https link");

const id = z.string().trim().min(1).max(64);

export const createArtifactSchema = z
  .object({
    title: z.string().trim().min(1).max(200),
    kind: z.enum(ARTIFACT_KINDS),
    state: z.enum(ARTIFACT_STATES).optional(),
    url: httpsUrl.optional(),
    path: z.string().trim().min(1).max(500).optional(),
    itemId: id.optional(),
    areaId: id.optional(),
    /** R-n or run id of the session that made it */
    run: z.string().trim().min(1).max(64).optional(),
    routine: z
      .string()
      .trim()
      .regex(/^[a-z0-9][a-z0-9-]{0,63}$/)
      .optional(),
  })
  .strict()
  .refine((v) => v.url || v.path, { message: "Give a link or a path", path: ["url"] });

export const updateArtifactSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    state: z.enum(ARTIFACT_STATES).optional(),
  })
  .strict()
  .refine((v) => v.title !== undefined || v.state !== undefined, { message: "Nothing to change" });

/** A new version: it replaces this one (which becomes Superseded) and keeps its kind, task, area and routine. */
export const reviseArtifactSchema = z
  .object({
    title: z.string().trim().min(1).max(200).optional(),
    url: httpsUrl.optional(),
    path: z.string().trim().min(1).max(500).optional(),
    state: z.enum(["draft", "live"]).optional(),
    run: z.string().trim().min(1).max(64).optional(),
  })
  .strict()
  .refine((v) => v.url || v.path, { message: "Give a link or a path", path: ["url"] });

export const listArtifactsSchema = z.object({
  area: id.optional(),
  task: id.optional(),
  kind: z.enum(ARTIFACT_KINDS).optional(),
  state: z.enum(ARTIFACT_STATES).optional(),
});

/** A GitHub pull request link as "owner/repo#n"; null for anything else. */
export function prLabel(url: string | null | undefined): string | null {
  const m = /^https:\/\/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)(?:[/?#]|$)/i.exec(url ?? "");
  return m ? `${m[1]}/${m[2]}#${m[3]}` : null;
}

/** The dedupe key for a PR a run recorded: the PR's own link, without a trailing path or query. */
export function prKey(url: string): string {
  const m = /^(https:\/\/github\.com\/[^/\s]+\/[^/\s]+\/pull\/\d+)/i.exec(url);
  return `pr:${(m ? m[1] : url.trim()).toLowerCase()}`;
}

/** The shelf: kinds in a fixed order, each newest first, superseded versions folded under the live one. */
export function shelfOf(list: readonly Artifact[]): { kind: ArtifactKind; items: Artifact[] }[] {
  return ARTIFACT_KINDS.map((kind) => ({
    kind,
    items: list.filter((a) => a.kind === kind && a.state !== "superseded").sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
  })).filter((g) => g.items.length > 0);
}

/** Versions of one artifact, oldest first, following supersedes links both ways from any version. */
export function lineageOf(all: readonly Pick<Artifact, "id" | "supersedesId" | "version">[], id: string): string[] {
  const byId = new Map(all.map((a) => [a.id, a]));
  const next = new Map(all.flatMap((a) => (a.supersedesId ? [[a.supersedesId, a.id] as const] : [])));
  let first = byId.get(id);
  const seen = new Set<string>();
  while (first?.supersedesId && byId.has(first.supersedesId) && !seen.has(first.id)) {
    seen.add(first.id);
    first = byId.get(first.supersedesId);
  }
  const chain: string[] = [];
  for (let cur = first?.id; cur && !chain.includes(cur); cur = next.get(cur)) chain.push(cur);
  return chain;
}

/** Where an artifact came from, in a line: the session that made it and the task it is for. */
export function madeBy(a: Pick<Artifact, "session" | "task" | "area" | "routine" | "createdVia">): string {
  const by = a.session
    ? `Made by ${a.session.ref ?? a.session.title}`
    : a.routine
      ? `Made by /${a.routine}`
      : a.createdVia === "owner"
        ? "Added by you"
        : "Made by Atlas";
  const where = a.task ? ` for ${a.task.title}` : a.area ? ` in ${a.area.title}` : "";
  return `${by}${where}`;
}

/** The kinds the create bar offers, with the words it asks Atlas in. */
export const MAKE_TYPES: { kind: ArtifactKind; label: string; prompt: (what: string) => string }[] = [
  { kind: "page", label: "Page", prompt: (w) => `Make a page about ${w}. Register it in Make when it's ready.` },
  { kind: "doc", label: "Doc", prompt: (w) => `Write a doc about ${w}. Register it in Make when it's ready.` },
  { kind: "dashboard", label: "Dashboard", prompt: (w) => `Build a dashboard for ${w}. Register it in Make when it's ready.` },
  { kind: "pr", label: "PR", prompt: (w) => `Open a pull request that ${w}. Register it in Make when it's open.` },
  { kind: "file", label: "File", prompt: (w) => `Make a file: ${w}. Register it in Make when it's ready.` },
];

/** What Revise asks Atlas: a new version of this artifact, on the task that made it. */
export function reviseText(a: Pick<Artifact, "title" | "kind" | "version" | "task" | "url" | "id">, what: string): string {
  const said = what.trim().replace(/\s+/g, " ");
  const on = a.task ? ` on the task "${a.task.title}"` : "";
  return `Revise the ${ARTIFACT_KIND_LABEL[a.kind].toLowerCase()} "${a.title}" (v${a.version}, artifact ${a.id})${on}${said ? `: ${said}` : "."} Register the result as its next version in Make.`;
}
