"use client";

import Link from "next/link";
import { useState, type PointerEvent as ReactPointerEvent } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/client/api";
import {
  Button,
  Checkbox,
  ChipButton,
  Dialog,
  EmptyState,
  ErrorNote,
  Field,
  IconButton,
  Input,
  KSpinner,
  Pill,
  Select,
  Textarea,
  cx,
  PermissionLock,
} from "@/components/ui";
import { CustomHtmlWidget } from "@/components/work/CustomHtmlWidget";
import { MapCanvas } from "@/components/work/WorkMap";
import { fmtWhen } from "@/components/work/conversations";
import { useAccess } from "@/components/access";
import { Gantt } from "@/components/work/Gantt";
import { StatusBadge, StatusDot, WorkPageHeader, fmtDate, useGithubAutoRefresh, useWorkMutation } from "@/components/work/common";
import { KpiStrip } from "@/components/work/today";
import {
  CUSTOM_HTML_MAX_BYTES,
  safeHref,
  STATUS_LABELS,
  utf8Bytes,
  WIDGET_KINDS,
  WIDGET_LABELS,
  WIDGET_SIZES,
  type DashboardResponse,
  type DashboardWidget,
  type MapNode,
  type UnfiledResponse,
  type WidgetConfig,
  type WidgetKind,
  type WidgetSize,
  type WorkStatus,
} from "@/lib/work";

const SIZE_CLS: Record<WidgetSize, string> = {
  sm: "@min-[760px]:col-span-6 @min-[1000px]:col-span-4",
  md: "@min-[560px]:col-span-2 @min-[760px]:col-span-6 @min-[1000px]:col-span-8",
  lg: "@min-[560px]:col-span-2 @min-[760px]:col-span-12",
};
const SIZE_LABEL: Record<WidgetSize, string> = { sm: "Small", md: "Medium", lg: "Large" };
const SCOPED: WidgetKind[] = [
  "priorities",
  "next_actions",
  "awaiting_validation",
  "recently_settled",
  "timeline",
  "project_map",
  "custom_html",
  "validation_overdue",
  "map_snapshot",
  "kpis",
  "status_lanes",
];

export function DashboardView() {
  const q = useQuery({ queryKey: ["work", "dashboard"], queryFn: () => api.get<DashboardResponse>("/api/work/dashboard") });
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [configuring, setConfiguring] = useState<DashboardWidget | null>(null);
  useGithubAutoRefresh(!!q.data?.githubRefresh);
  const [drag, setDrag] = useState<WidgetDrag | null>(null);
  const reorder = useWorkMutation((v: { id: string; position: number }) =>
    api.patch(`/api/work/dashboard/widgets/${encodeURIComponent(v.id)}`, { position: v.position }),
  );
  return (
    <div className="@container min-w-0 px-3 py-3 sm:px-5 lg:px-6 lg:py-4">
      <WorkPageHeader
        eyebrow="Dashboard · yours"
        title="Dashboard"
        subtitle="Your work at a glance. Widgets read Atlas work data only."
        actions={
          <>
            {editing ? (
              <Button size="sm" className="max-w-full whitespace-normal" onClick={() => setAdding(true)}>
                Add widget
              </Button>
            ) : null}
            <Button
              size="sm"
              className="max-w-full whitespace-normal"
              variant={editing ? "primary" : "secondary"}
              aria-pressed={editing}
              onClick={() => setEditing((e) => !e)}
            >
              {editing ? "Done editing" : "Edit dashboard"}
            </Button>
          </>
        }
      />
      {q.error ? <ErrorNote error={q.error} retry={() => q.refetch()} /> : null}
      {q.isPending ? (
        <span role="status" className="inline-flex items-center gap-2">
          <KSpinner />
          Loading dashboard…
        </span>
      ) : q.data ? (
        q.data.widgets.length ? (
          <ul className="grid grid-cols-1 gap-3 @min-[560px]:grid-cols-2 @min-[760px]:grid-cols-12">
            {q.data.widgets.map((w, i) => (
              <WidgetCard
                key={w.id}
                w={w}
                index={i}
                editing={editing}
                first={i === 0}
                last={i === q.data.widgets.length - 1}
                onConfigure={() => setConfiguring(w)}
                drag={drag}
                setDrag={setDrag}
                onDrop={(id, position) => reorder.mutate({ id, position })}
              />
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No widgets"
            action={
              <Button className="max-w-full whitespace-normal" onClick={() => (setEditing(true), setAdding(true))}>
                Add widget
              </Button>
            }
          />
        )
      ) : null}
      {q.data && adding ? <WidgetDialog areas={q.data.areas} onClose={() => setAdding(false)} /> : null}
      {q.data && configuring ? <WidgetDialog areas={q.data.areas} widget={configuring} onClose={() => setConfiguring(null)} /> : null}
    </div>
  );
}

type WidgetDrag = { id: string; x: number; y: number; active: boolean; over: number | null };

function WidgetCard({
  w,
  index,
  editing,
  first,
  last,
  onConfigure,
  drag,
  setDrag,
  onDrop,
}: {
  w: DashboardWidget;
  index: number;
  editing: boolean;
  first: boolean;
  last: boolean;
  onConfigure: () => void;
  drag: WidgetDrag | null;
  setDrag: (d: WidgetDrag | null) => void;
  onDrop: (id: string, position: number) => void;
}) {
  const url = `/api/work/dashboard/widgets/${encodeURIComponent(w.id)}`;
  const move = useWorkMutation((direction: "up" | "down") => api.patch(url, { direction }));
  const resize = useWorkMutation((size: WidgetSize) => api.patch(url, { size }));
  const remove = useWorkMutation(() => api.del(url), { ok: "Widget removed" });
  const headingId = `widget-${w.id}`;
  const mine = drag?.id === w.id;
  const overIndex = (x: number, y: number) => {
    const el = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>("[data-widget-index]");
    return el ? Number(el.dataset.widgetIndex) : null;
  };
  const handlers = {
    onPointerDown: (e: ReactPointerEvent<HTMLSpanElement>) => {
      if (e.button !== 0) return;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      setDrag({ id: w.id, x: e.clientX, y: e.clientY, active: false, over: null });
    },
    onPointerMove: (e: ReactPointerEvent<HTMLSpanElement>) => {
      if (!mine || !drag) return;
      const active = drag.active || Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 4;
      if (active) setDrag({ ...drag, active, over: overIndex(e.clientX, e.clientY) });
    },
    onPointerUp: () => {
      if (mine && drag?.active && drag.over !== null && drag.over !== index) onDrop(w.id, drag.over);
      setDrag(null);
    },
    onPointerCancel: () => setDrag(null),
  };
  return (
    <li className={cx("min-w-0", SIZE_CLS[w.size], mine && drag?.active && "opacity-50")} data-widget-index={index} data-size={w.size}>
      <section
        aria-labelledby={headingId}
        className={cx(
          "wk-card @container h-full p-3.5",
          editing && "outline-2 outline-offset-2 outline-dashed outline-line-strong",
          drag?.active && drag.over === index && !mine && "ring-2 ring-accent",
        )}
        data-widget={w.kind}
      >
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 id={headingId} className="flex min-w-0 items-center gap-1 text-sm font-semibold wrap-anywhere">
            {editing ? (
              <span
                aria-hidden="true"
                title="Drag to reorder"
                data-widget-handle={w.id}
                className="inline-flex h-9 w-6 cursor-grab touch-none items-center justify-center text-muted select-none active:cursor-grabbing"
                {...handlers}
              >
                <svg viewBox="0 0 12 16" className="h-4 w-3" fill="currentColor">
                  <circle cx="3" cy="3" r="1.3" />
                  <circle cx="9" cy="3" r="1.3" />
                  <circle cx="3" cy="8" r="1.3" />
                  <circle cx="9" cy="8" r="1.3" />
                  <circle cx="3" cy="13" r="1.3" />
                  <circle cx="9" cy="13" r="1.3" />
                </svg>
              </span>
            ) : null}
            {w.title}
          </h2>
          {editing ? (
            <div className="flex min-w-0 max-w-full flex-wrap gap-1">
              <div
                role="group"
                aria-label={`Size of ${w.title}`}
                className="inline-flex max-w-full flex-wrap overflow-hidden rounded-xl border border-line-strong"
              >
                {WIDGET_SIZES.map((sz) => (
                  <ChipButton
                    key={sz}
                    type="button"
                    aria-pressed={w.size === sz}
                    onClick={() => resize.mutate(sz)}
                    title={SIZE_LABEL[sz]}
                    className={cx("px-2 text-xs font-medium", w.size === sz ? "bg-accent text-accent-contrast" : "bg-surface hover:bg-surface-2")}
                  >
                    <span aria-hidden="true">{sz.toUpperCase()}</span>
                    <span className="sr-only">{SIZE_LABEL[sz]}</span>
                  </ChipButton>
                ))}
              </div>
              <IconButton disabled={first} onClick={() => move.mutate("up")} label={`Move ${w.title} earlier`} icon={<span aria-hidden="true">↑</span>} />
              <IconButton disabled={last} onClick={() => move.mutate("down")} label={`Move ${w.title} later`} icon={<span aria-hidden="true">↓</span>} />
              <Button size="sm" variant="ghost" className="max-w-full whitespace-normal" onClick={onConfigure} aria-label={`Configure ${w.title}`}>
                Configure
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="max-w-full whitespace-normal"
                onClick={() => remove.mutate(undefined)}
                aria-label={`Remove ${w.title}`}
              >
                Remove
              </Button>
            </div>
          ) : null}
        </div>
        <WidgetBody w={w} />
      </section>
    </li>
  );
}

function UnfiledWidget() {
  const canChat = useAccess().can("hermes.chat");
  const q = useQuery({ queryKey: ["work", "unfiled"], queryFn: () => api.get<UnfiledResponse>("/api/work/conversations/unfiled"), enabled: canChat });
  if (!canChat) return <PermissionLock capability="hermes.chat" label="Chat" />;
  if (q.isPending)
    return (
      <span role="status" className="inline-flex items-center gap-2">
        <KSpinner />
        Loading conversations…
      </span>
    );
  if (q.error) return <ErrorNote error={q.error} retry={() => q.refetch()} />;
  const d = q.data;
  return (
    <div>
      <p className="flex flex-wrap items-baseline gap-2">
        <span className="text-2xl font-semibold tabular-nums">{d.total}</span>
        <span className="text-sm text-muted">not filed under any work</span>
      </p>
      {d.unavailable.length ? <p className="text-sm text-warn">{d.unavailable.join(", ")} didn&apos;t answer.</p> : null}
      <ul className="wk-rows mt-1.5">
        {d.conversations.slice(0, 5).map((c) => (
          <li key={c.id} className="py-2">
            <Link href={`/chat/${encodeURIComponent(c.id)}`} className="font-medium break-words hover:underline">
              {c.title}
            </Link>
            <p className="text-xs text-muted">
              {fmtWhen(c.lastActiveAt)}
              {c.suggestions[0] ? ` · maybe ${c.suggestions[0].title}` : ""}
            </p>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-sm">
        <Link href="/areas" className="text-accent underline">
          File them in Work
        </Link>
      </p>
    </div>
  );
}

/** Status lanes: an overview with lane filters (owner decision: lanes are widgets/filters, not navigation). */
function StatusLanes({ lanes }: { lanes: Extract<DashboardWidget["data"], { kind: "lanes" }>["lanes"] }) {
  const [only, setOnly] = useState<WorkStatus | null>(null);
  const shown = only ? lanes.filter((l) => l.status === only) : lanes.filter((l) => l.count > 0);
  return (
    <div>
      <div role="group" aria-label="Filter lanes" className="mb-2 flex flex-wrap gap-1">
        {lanes.map((l) => (
          <ChipButton
            key={l.status}
            type="button"
            aria-pressed={only === l.status}
            onClick={() => setOnly(only === l.status ? null : l.status)}
            className={cx(
              "inline-flex min-w-0 max-w-full flex-wrap items-center gap-1.5 whitespace-normal rounded-full border px-2.5 text-xs font-medium",
              only === l.status ? "border-accent bg-accent-soft text-accent" : "border-line text-muted hover:bg-surface-2",
            )}
          >
            <StatusDot status={l.status} />
            {STATUS_LABELS[l.status]} <span className="tabular-nums">{l.count}</span>
          </ChipButton>
        ))}
      </div>
      {shown.length ? (
        <div className="grid grid-cols-1 gap-2 @min-[560px]:grid-cols-2 @min-[1000px]:grid-cols-4">
          {shown.map((l) => (
            <section key={l.status} aria-label={`${STATUS_LABELS[l.status]} lane`} className="min-w-0 rounded-lg bg-surface-2 p-2" data-lane={l.status}>
              <h4 className="mb-1 flex items-center gap-1.5 text-xs font-semibold text-muted">
                <StatusDot status={l.status} />
                {STATUS_LABELS[l.status]} · {l.count}
              </h4>
              {l.items.length ? (
                <ul className="space-y-1">
                  {l.items.map((i) => (
                    <li key={i.id}>
                      <Link href={`/areas?item=${encodeURIComponent(i.id)}`} className="card block p-2 text-sm break-words hover:underline">
                        {i.title}
                      </Link>
                    </li>
                  ))}
                  {l.count > l.items.length ? <li className="text-xs text-muted">+{l.count - l.items.length} more</li> : null}
                </ul>
              ) : (
                <p className="text-xs text-muted">Empty</p>
              )}
            </section>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted">No work in these lanes.</p>
      )}
    </div>
  );
}

function WidgetBody({ w }: { w: DashboardWidget }) {
  const d = w.data;
  if (d.kind === "items") {
    if (!d.items.length) return <p className="text-sm text-muted">Nothing here right now.</p>;
    return (
      <ul className="wk-rows">
        {d.items.map((i) => (
          <li key={i.id} className="py-1.5">
            <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
              <Link
                href={`/areas?item=${encodeURIComponent(i.id)}`}
                className="flex min-w-0 items-center gap-2 text-sm font-medium break-words hover:underline"
              >
                <StatusDot status={i.status} />
                <span className="min-w-0">{i.title}</span>
              </Link>
              <span className="flex min-w-0 flex-wrap items-center gap-2">
                {i.targetDate && w.kind === "priorities" ? <span className="text-xs text-muted tabular-nums">Target {fmtDate(i.targetDate)}</span> : null}
                <StatusBadge status={i.status} auto={i.settledKind === "auto"} agent={i.settledKind === "agent"} />
              </span>
            </div>
            {w.kind === "next_actions" || w.kind === "priorities" ? (
              <p className="pl-4 text-xs break-words text-muted">{i.nextAction || "No next action"}</p>
            ) : null}
            {i.detail ? <p className="pl-4 text-xs break-words text-muted">{i.detail}</p> : null}
          </li>
        ))}
      </ul>
    );
  }
  if (d.kind === "overdue")
    return (
      <div>
        <p className="flex flex-wrap items-baseline gap-2">
          <span className={cx("text-2xl font-semibold tabular-nums", d.count ? "text-danger" : "")} data-testid="overdue-count">
            {d.count}
          </span>
          <span className="text-sm text-muted">validation{d.count === 1 ? "" : "s"} past due</span>
        </p>
        {d.items.length ? (
          <ul className="wk-rows mt-1.5">
            {d.items.map((i) => (
              <li key={i.id} className="py-2">
                <Link href={`/areas?item=${encodeURIComponent(i.id)}`} className="font-medium break-words hover:underline">
                  {i.title}
                </Link>
                {i.detail ? <p className="text-sm break-words text-muted">{i.detail}</p> : null}
              </li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm text-muted">Nothing overdue.</p>
        )}
      </div>
    );
  if (d.kind === "timeline")
    return d.rows.length ? <Gantt rows={d.rows} today={d.today} zoom="month" compact /> : <p className="text-sm text-muted">No dated work.</p>;
  if (d.kind === "map") return d.root ? <MiniMap node={d.root} /> : <p className="text-sm text-muted">Choose an area or project in Configure.</p>;
  if (d.kind === "metric") {
    const href = w.config.href ? safeHref(w.config.href) : null;
    return (
      <div>
        <p className="text-2xl font-semibold tabular-nums">{w.config.value || "—"}</p>
        {w.config.label ? <p className="text-sm text-muted">{w.config.label}</p> : null}
        {w.config.target ? <Pill className="mt-2 max-w-full whitespace-normal wrap-anywhere">Target {w.config.target}</Pill> : null}
        {href ? (
          <p className="mt-2 text-sm">
            {href.startsWith("/") ? (
              <Link href={href} className="text-accent underline">
                Details
              </Link>
            ) : (
              <a href={href} target="_blank" rel="noreferrer noopener" className="text-accent underline">
                Details<span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
          </p>
        ) : null}
        <p className="mt-2 text-xs text-muted">Entered manually.</p>
      </div>
    );
  }
  if (d.kind === "unfiled") return <UnfiledWidget />;
  if (d.kind === "kpis")
    return (
      <KpiStrip
        kpis={[
          { key: "in_progress", label: "In progress", value: d.inProgress, tone: "accent" },
          { key: "awaiting_validation", label: "Awaiting proof", value: d.awaitingValidation, tone: "warn" },
          { key: "overdue", label: "Overdue", value: d.overdue, tone: "danger" },
          { key: "in_review", label: "In review", value: d.inReview, tone: "accent" },
          { key: "ready_to_settle", label: "Ready to settle", value: d.readyToSettle, tone: "ok" },
        ]}
      />
    );
  if (d.kind === "lanes") return <StatusLanes lanes={d.lanes} />;
  if (d.kind === "map_snapshot")
    return d.graph && d.graph.nodes.length ? (
      <div>
        <MapCanvas nodes={d.graph.nodes} edges={d.graph.edges} interactive={false} height={200} label={`Map of ${d.graph.root?.title ?? "work"}`} />
        <p className="mt-2 text-sm">
          <Link href={d.graph.root ? `/areas?item=${encodeURIComponent(d.graph.root.id)}&tab=graph` : "/areas?tab=graph"} className="text-accent underline">
            Open the map<span className="sr-only"> of {d.graph.root?.title}</span>
          </Link>
          {d.graph.truncated ? <span className="text-xs text-muted"> · showing the first {d.graph.nodes.length} items</span> : null}
        </p>
      </div>
    ) : (
      <p className="text-sm text-muted">Choose an area or project in Configure.</p>
    );
  return <CustomHtmlWidget html={w.config.html ?? ""} title={w.title} snapshot={d.snapshot} />;
}

function MiniMap({ node, depth = 0 }: { node: MapNode; depth?: number }) {
  return (
    <div className={depth ? "border-l border-line pl-3" : ""}>
      <Link href={`/areas?item=${encodeURIComponent(node.id)}`} className="flex min-h-8 items-center gap-2 text-sm hover:underline">
        <StatusDot status={node.status} />
        <span className={cx("break-words", depth === 0 && "font-semibold")}>{node.title}</span>
      </Link>
      {node.children.length ? (
        <ul className="space-y-0.5">
          {node.children.map((c) => (
            <li key={c.id}>
              <MiniMap node={c} depth={depth + 1} />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function WidgetDialog({ areas, widget, onClose }: { areas: DashboardResponse["areas"]; widget?: DashboardWidget; onClose: () => void }) {
  const [kind, setKind] = useState<WidgetKind>(widget?.kind ?? "priorities");
  const [title, setTitle] = useState(widget?.title ?? "");
  const [size, setSize] = useState<WidgetSize>(widget?.size ?? "md");
  const [c, setC] = useState<WidgetConfig>(widget?.config ?? {});
  const body = { title: title.trim() || undefined, size, config: clean(kind, c) };
  const save = useWorkMutation(
    () =>
      widget ? api.patch(`/api/work/dashboard/widgets/${encodeURIComponent(widget.id)}`, body) : api.post("/api/work/dashboard/widgets", { kind, ...body }),
    {
      ok: widget ? "Widget saved" : "Widget added",
      onSuccess: onClose,
    },
  );
  const htmlBytes = utf8Bytes(c.html ?? "");
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={widget ? `Configure ${widget.title}` : "Add widget"}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            type="submit"
            form="widget-form"
            loading={save.isPending}
            disabled={htmlBytes > CUSTOM_HTML_MAX_BYTES}
            className="max-w-full whitespace-normal"
          >
            {widget ? "Save widget" : "Add widget"}
          </Button>
        </>
      }
    >
      <form
        id="widget-form"
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate(undefined);
        }}
      >
        {!widget ? (
          <Field id="wg-kind" label="Widget type">
            <Select id="wg-kind" data-autofocus className="w-full min-w-0" value={kind} onChange={(e) => setKind(e.target.value as WidgetKind)}>
              {WIDGET_KINDS.map((k) => (
                <option key={k} value={k}>
                  {WIDGET_LABELS[k]}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field id="wg-title" label="Title">
            <Input id="wg-title" className="w-full min-w-0" value={title} placeholder={WIDGET_LABELS[kind]} onChange={(e) => setTitle(e.target.value)} />
          </Field>
          <Field id="wg-size" label="Size">
            <Select id="wg-size" className="w-full min-w-0" value={size} onChange={(e) => setSize(e.target.value as WidgetSize)}>
              {WIDGET_SIZES.map((s) => (
                <option key={s} value={s}>
                  {SIZE_LABEL[s]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        {SCOPED.includes(kind) ? (
          <Field
            id="wg-root"
            label="Area or project"
            hint={kind === "project_map" || kind === "map_snapshot" ? "Required for the map." : "Leave empty for all of your work."}
          >
            <Select id="wg-root" className="w-full min-w-0" value={c.rootId ?? ""} onChange={(e) => setC({ ...c, rootId: e.target.value || null })}>
              <option value="">All work</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.title}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        {kind === "metric" ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="wg-value" label="Value">
              <Input id="wg-value" className="w-full min-w-0" value={c.value ?? ""} onChange={(e) => setC({ ...c, value: e.target.value })} />
            </Field>
            <Field id="wg-label" label="Label">
              <Input id="wg-label" className="w-full min-w-0" value={c.label ?? ""} onChange={(e) => setC({ ...c, label: e.target.value })} />
            </Field>
            <Field id="wg-target" label="Target">
              <Input id="wg-target" className="w-full min-w-0" value={c.target ?? ""} onChange={(e) => setC({ ...c, target: e.target.value })} />
            </Field>
            <Field id="wg-href" label="Link (optional)">
              <Input
                id="wg-href"
                className="w-full min-w-0"
                value={c.href ?? ""}
                onChange={(e) => setC({ ...c, href: e.target.value })}
                placeholder="https://… or /work"
              />
            </Field>
          </div>
        ) : null}
        {kind === "custom_html" ? (
          <>
            <Field
              id="wg-html"
              label="HTML"
              hint={`Runs in a sandboxed frame with no network access, cookies or Atlas APIs. ${Math.ceil(htmlBytes / 1024)} of 100 KB.`}
              error={htmlBytes > CUSTOM_HTML_MAX_BYTES ? "Too large: custom HTML is limited to 100 KB." : undefined}
            >
              <Textarea
                id="wg-html"
                spellCheck={false}
                className="w-full min-w-0 font-mono text-sm"
                rows={8}
                value={c.html ?? ""}
                onChange={(e) => setC({ ...c, html: e.target.value })}
              />
            </Field>
            <Checkbox
              checked={!!c.injectData}
              onChange={(injectData) => setC({ ...c, injectData })}
              label={
                <span className="min-w-0 wrap-anywhere">
                  Send this widget a read-only snapshot of the chosen work (titles, statuses, dates, next actions) via <code>postMessage</code> (
                  <code>{'{ type: "jarvis.work.snapshot", data }'}</code>). No links or finance data.
                </span>
              }
            />
          </>
        ) : null}
      </form>
    </Dialog>
  );
}

function clean(kind: WidgetKind, c: WidgetConfig): WidgetConfig {
  const out: WidgetConfig = {};
  if (SCOPED.includes(kind) && c.rootId) out.rootId = c.rootId;
  if (kind === "metric") Object.assign(out, { value: c.value ?? "", label: c.label ?? "", target: c.target ?? "", ...(c.href ? { href: c.href } : {}) });
  if (kind === "custom_html") Object.assign(out, { html: c.html ?? "", injectData: !!c.injectData });
  return out;
}
