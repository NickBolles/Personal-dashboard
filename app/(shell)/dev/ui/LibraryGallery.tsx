"use client";

import { useRef, useState } from "react";
import { ChevronIcon, LogIcon, RetryIcon, SteerIcon, StopIcon } from "@/components/icons";
import {
  AgentSurface,
  AnchoredMenu,
  Dot,
  Hotspot,
  MenuButton,
  useAnchoredMenu,
  useSheetDrag,
  Banner,
  Button,
  ButtonLink,
  ChipButton,
  ChipInput,
  ChipSelect,
  DuePicker,
  EmptyState,
  ErrorNote,
  Field,
  IconButton,
  Input,
  LoadingState,
  MetaPicker,
  Page,
  PageHeader,
  Pill,
  SectionHeader,
  Select,
  RefPill,
  RowAction,
  SelectPicker,
  SheetHandle,
  StateWord,
  StatusPickerDot,
  Tabs,
  TagIcon,
  ThingRow,
  Textarea,
  Toast,
  CoordinatorGlyph,
  Disclosure,
  Sheet,
  SideDock,
  SplitPane,
  useSplitWidth,
} from "@/components/ui";

const STATUS = [
  { value: "todo", label: "To do", dot: <StatusPickerDot status="todo" /> },
  { value: "in_progress", label: "In progress", dot: <StatusPickerDot status="in_progress" /> },
  { value: "blocked", label: "Blocked", dot: <StatusPickerDot status="blocked" /> },
  { value: "done", label: "Done", dot: <StatusPickerDot status="done" /> },
];
const TAGS = ["design", "finance", "house", "kids", "garden", "health", "travel", "admin"];

function Plus() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M8 3v10M3 8h10" />
    </svg>
  );
}

/** One block of the gallery: a heading plus the live components (docs/ui-library.md sections). */
function Block({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={`ui-${id}`} className="card flex flex-col gap-3 p-3.5" data-testid={`ui-${id}`}>
      <h2 id={`ui-${id}`} className="text-sm font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/** Anchored menu: the ⋯ trigger, right-click, long press or the Menu key on the card; focus returns on close. */
function MenuDemo() {
  const menu = useAnchoredMenu();
  return (
    <Block id="menus" title="Anchored menu (⋯, right-click, long press, Menu key)">
      <div {...menu.surfaceProps} className="relative flex items-center justify-between gap-2 rounded-lg border border-[var(--bd)] p-3">
        <span className="text-sm">R-12 · Smoke tests on the release branch</span>
        <MenuButton menu={menu} label="Actions for R-12" />
        <AnchoredMenu
          menu={menu}
          label="Actions for R-12"
          items={[
            { label: "R-12 · Working", heading: true },
            { label: "Steer…", icon: <SteerIcon className="h-4 w-4" /> },
            { label: "Review D-4 · Rotate the newsletter key before the next send" },
            { label: "Ask to stop…", icon: <StopIcon className="h-4 w-4" />, danger: true },
          ]}
        />
      </div>
    </Block>
  );
}

/** Hotspot: a mark that is a real button; hover (mouse), tap (pins) or Tab opens its details. */
function HotspotDemo() {
  return (
    <Block id="hotspots" title="Hotspot (hover, tap or Tab a mark for its details)">
      <div className="relative h-24 rounded-lg border border-[var(--bd)]">
        <Hotspot style={{ left: "22%", top: "40%" }} label="Done: Fix the gate" details="Finished in Home at 9:40 AM">
          <Dot tone="ok" />
        </Hotspot>
        <Hotspot style={{ left: "64%", top: "60%" }} label="Decision: Which venue for the party?" details="You chose: the park">
          <Dot tone="wn" />
        </Hotspot>
      </div>
    </Block>
  );
}

/** The one row for a decision, a piece of work or an item; lists run Needs you, Working, Done. */
function ThingRowDemo() {
  const [open, setOpen] = useState(true);
  const [peekOpen, setPeekOpen] = useState(false);
  const ic = "h-4 w-4";
  return (
    <Block id="thing-rows" title="ThingRow (decision, work, item) with state words and icon actions">
      <div className="rounded-lg border border-[var(--bd)]">
        <ThingRow
          state="needs"
          refId="D-52"
          title="What is the budget ceiling for the desk?"
          sub="Standing desk · blocks R-41 · 2 d"
          onOpen={() => undefined}
          actions={<RowAction label="Open D-52" icon={<ChevronIcon className={ic} />} />}
        />
        <ThingRow
          state="stalled"
          refId="R-37"
          title="Price lumber for the garage shelving"
          sub={
            <>
              <StateWord state="stalled" /> · no report for 34 min
            </>
          }
          onOpen={() => undefined}
          actions={
            <>
              <RowAction label="Steer R-37" icon={<SteerIcon className={ic} />} />
              <RowAction label="Retry R-37" icon={<RetryIcon className={ic} />} />
            </>
          }
        />
        <ThingRow
          state="working"
          refId="R-39"
          title="Checkout refactor: smoke tests"
          sub={
            <>
              <StateWord state="working" /> · 4 of 6 checks · @devchief
            </>
          }
          expanded={open}
          onOpen={() => setOpen((v) => !v)}
          actions={
            <>
              <RowAction label="Steer R-39" icon={<SteerIcon className={ic} />} />
              <RowAction label="Stop R-39" tone="danger" icon={<StopIcon className={ic} />} />
            </>
          }
        >
          <p className="text-xs text-[var(--t2)]">12:41 · e2e: 212 of 340 passed, none failed.</p>
          <p className="text-xs">
            Blocks <RefPill id="D-48" onClick={() => undefined} />
          </p>
        </ThingRow>
        <ThingRow state="idle" title="Renew car registration" sub="Next · upload the insurance card · due Mon" href="/dev/ui" />
        {/* A task row: state, title, then the latest activity fading into the one before (it opens the row in place). */}
        <ThingRow
          state="working"
          title="Reconcile the inventory export"
          status={
            <>
              <StateWord state="working" live />
              <span> · 6m · @devchief</span>
            </>
          }
          href="/dev/ui"
          peek={
            <>
              <span>40 mismatches so far, all in one category</span>
              <span>Matched 172 of 212 rows</span>
            </>
          }
          expanded={peekOpen}
          onToggle={() => setPeekOpen((v) => !v)}
          toggleLabel="Timeline for Reconcile the inventory export"
        >
          <p className="text-xs">Started from your message in Chat</p>
        </ThingRow>
        <ThingRow
          state="done"
          refId="R-36"
          title="Recipe box dedupe"
          sub="· merged 14 duplicates"
          tight
          onOpen={() => undefined}
          actions={<RowAction label="Log for R-36" icon={<LogIcon className={ic} />} />}
        />
      </div>
    </Block>
  );
}

/** Bottom-sheet grab bar: drag up for full height, down for half, further down to close (here it reopens). */
/** The agent surface (G1-G5): what a bot proposes (dashed) and what it did by itself (solid, with Undo). Still. */
function AgentSurfaceDemo() {
  const [started, setStarted] = useState(false);
  return (
    <Block id="agent-surface" title="AgentSurface (proposed, done; wash and glow tokens, never moves)">
      <div className="grid gap-3 sm:grid-cols-2">
        {started ? (
          <AgentSurface
            variant="done"
            who="Home coordinator · just now"
            title="Started “Schedule the furnace service visit”"
            actions={
              <>
                <Button size="sm" variant="secondary">
                  Open task
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setStarted(false)}>
                  Undo
                </Button>
              </>
            }
          />
        ) : (
          <AgentSurface
            variant="proposed"
            who="Home coordinator suggests"
            title="Schedule the furnace service visit"
            why="Two of three steps are done and the filter arrived Tuesday. The visit is the one left before the cold week."
            primary={{ label: "Start", onClick: () => setStarted(true) }}
            actions={
              <Button size="sm" variant="ghost">
                Not now
              </Button>
            }
            more={
              <>
                <span>From: Furnace filter · Book a service slot</span>
                <span>Creates “Schedule the furnace service visit” in Home and starts it.</span>
              </>
            }
          />
        )}
        <AgentSurface
          variant="done"
          who="Chief of staff · just now"
          title="Created “Trace the three old links”"
          why="Filed under Portfolio › Preview audit and handed to the Ops bot."
          actions={
            <>
              <Button size="sm" variant="secondary">
                Open task
              </Button>
              <Button size="sm" variant="ghost">
                Undo
              </Button>
            </>
          }
        />
        <AgentSurface
          variant="proposed"
          quiet
          who="Suggests steering"
          title="Tell “Price lumber” to use last month's list"
          why="It has waited 5 days on the store. Last month's prices are in the project files."
          primary={{ label: "Send", onClick: () => undefined }}
          actions={
            <Button size="sm" variant="ghost">
              Not now
            </Button>
          }
        />
      </div>
    </Block>
  );
}

function SheetDemo() {
  const panel = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);
  const [closed, setClosed] = useState(0);
  const { zoneProps, handleProps } = useSheetDrag({
    panel,
    full,
    onFull: setFull,
    onClose: () => setClosed((n) => n + 1),
    heights: () => ({ half: 120, full: 240 }),
  });
  return (
    <Block id="sheets" title="Bottom-sheet grab bar (drag up, swipe down, tap, arrow keys)">
      <div className="flex h-64 items-end rounded-lg border border-[var(--bd)] bg-[var(--s0)]">
        <div
          key={closed}
          ref={panel}
          className="w-full rounded-t-2xl border border-[var(--bd2)] bg-[var(--s1)] data-[dragging]:transition-none"
          style={{ height: full ? 240 : 120, transition: "height var(--d2) var(--ease), transform var(--d2) var(--ease)" }}
        >
          <div {...zoneProps}>
            <SheetHandle {...handleProps} />
            <p className="px-3 text-sm">
              {full ? "Full height" : "Half height"} · closed {closed} times
            </p>
          </div>
        </div>
      </div>
    </Block>
  );
}

/** Layout pieces: a section that opens in place, a bottom sheet, and two panes (side by side with room, swipe without). */
function LayoutDemo() {
  const [sheet, setSheet] = useState(false);
  const [pane, setPane] = useState("overview");
  const frame = useRef<HTMLDivElement>(null);
  const split = useSplitWidth(frame, 600);
  return (
    <Block id="layout" title="Layout (Disclosure, Sheet, SplitPane with a SideDock)">
      <Disclosure summary="Log" meta="Status set to In progress · 2h ago">
        <p className="text-sm text-muted">Captured by you on 18 Nov, filed under Office by the Home coordinator.</p>
      </Disclosure>
      <div>
        <Button size="sm" onClick={() => setSheet(true)}>
          Open sheet
        </Button>
        {sheet ? (
          <Sheet title="In this chat" onClose={() => setSheet(false)} closeLabel="Collapse">
            <p className="p-3 text-sm text-muted">Drag the bar up for full height, down to close.</p>
          </Sheet>
        ) : null}
      </div>
      <div ref={frame} className="overflow-hidden rounded-lg border border-[var(--bd)]" data-testid="ui-split">
        {split ? null : (
          <div className="px-3">
            <Tabs
              label="Panes"
              value={pane}
              onChange={setPane}
              tabs={[
                { id: "overview", label: "Overview" },
                { id: "chat", label: "Chat" },
              ]}
            />
          </div>
        )}
        <SplitPane
          split={split}
          value={pane}
          onChange={setPane}
          panes={[
            { id: "overview", label: "Overview", content: <p className="p-3 text-sm">Overview: the details of the task. Swipe left for Chat.</p> },
            { id: "chat", label: "Chat", content: <p className="p-3 text-sm">Chat: the task&apos;s conversation. Swipe right for Overview.</p> },
          ]}
        />
      </div>
      <div className="overflow-hidden rounded-lg border border-[var(--bd)]">
        <SideDock
          label="Example dock"
          className="h-32"
          header={<p className="p-2 text-xs text-muted">Header</p>}
          footer={<p className="p-2 text-xs text-muted">Footer</p>}
        >
          <p className="p-2 text-sm">A docked column: header, a body that scrolls, footer.</p>
        </SideDock>
      </div>
    </Block>
  );
}

export function LibraryGallery() {
  const [status, setStatus] = useState("in_progress");
  const [tags, setTags] = useState<string[]>(["design", "house"]);
  const [filter, setFilter] = useState("all");
  const [tab, setTab] = useState("pickers");
  const [title, setTitle] = useState("Renew passports");
  return (
    <Page width="medium">
      <PageHeader title="UI library" subtitle="Canonical components from @/components/ui — docs/ui-library.md" />
      <div className="flex flex-col gap-3">
        <Tabs
          label="Gallery sections"
          value={tab}
          onChange={setTab}
          tabs={[
            { id: "pickers", label: "Pickers" },
            { id: "forms", label: "Forms" },
            { id: "states", label: "States", count: 4 },
          ]}
        />
        <Block id="buttons" title="Buttons (one primary per view)">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary">Save</Button>
            <Button>Cancel</Button>
            <Button variant="ghost">Skip</Button>
            <Button variant="danger">Delete</Button>
            <Button variant="agent">Ask agent</Button>
            <Button size="sm" icon={<Plus />}>
              Item
            </Button>
            <Button iconOnly icon={<Plus />}>
              Add item
            </Button>
            <ButtonLink href="/dev/kit" size="sm">
              Design-system kit
            </ButtonLink>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <IconButton label="New item" icon={<Plus />} />
            <IconButton label="Chief of staff" icon={<CoordinatorGlyph />} dot="running" />
            <IconButton label="Coordinator" icon={<CoordinatorGlyph />} dot="waiting" />
            <IconButton label="Last run" icon={<CoordinatorGlyph />} dot="failed" />
            <ChipButton>Clear</ChipButton>
            <ChipButton active>Mine</ChipButton>
          </div>
        </Block>
        <Block id="pickers" title="Inline pickers (popover on desktop, sheet on phones, search above 7)">
          <div className="flex flex-wrap items-center gap-2">
            <SelectPicker label="Status" value={status} options={STATUS} onChange={setStatus} />
            <MetaPicker
              label="Tags"
              buttonLabel="Edit tags"
              button={
                <span className="inline-flex items-center gap-1">
                  <TagIcon /> {tags.length} tags
                </span>
              }
              placeholder="Filter tags"
              multi
              options={TAGS.map((t) => ({ value: t, label: t, checked: tags.includes(t) }))}
              onToggle={(v) => setTags((cur) => (cur.includes(v) ? cur.filter((x) => x !== v) : [...cur, v]))}
            />
            <DuePicker value={null} onSave={() => undefined} />
            <ChipSelect
              aria-label="Filter"
              value={filter}
              active={filter !== "all"}
              onChange={(e) => setFilter(e.target.value)}
              className="w-36 [&>select]:w-full"
            >
              <option value="all">All areas</option>
              <option value="home">Home</option>
            </ChipSelect>
            <ChipInput aria-label="Add tag" placeholder="+ tag" />
          </div>
        </Block>
        <Block id="forms" title="Fields (compact; label above, hint/error below)">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Field id="ui-title" label="Title" hint="Shown in lists and search.">
              <Input id="ui-title" value={title} onChange={(e) => setTitle(e.target.value)} />
            </Field>
            <Field id="ui-due" label="Due" error="Pick a date after today.">
              <Input id="ui-due" type="date" invalid defaultValue="2026-01-02" />
            </Field>
            <Field id="ui-notes" label="Notes">
              <Textarea id="ui-notes" placeholder="Anything the agent should know" />
            </Field>
            <Field id="ui-cadence" label="Cadence" hint="Form select (native underneath).">
              <Select id="ui-cadence" defaultValue="monthly">
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </Select>
            </Field>
          </div>
        </Block>
        <Block id="states" title="States (loading, empty, error, banner, toast)">
          <SectionHeader label="Open tasks" count={0} />
          <EmptyState title="Nothing open" action={<Button size="sm">Add item</Button>}>
            New items land here.
          </EmptyState>
          <LoadingState label="Loading items…" />
          <ErrorNote error={new Error("Couldn't load items.")} retry={() => undefined} />
          <Banner tone="wn">Skylight sign-in expires soon.</Banner>
          <div className="flex flex-wrap gap-2">
            <Pill tone="ok">Done</Pill>
            <Pill tone="wn">Waiting</Pill>
            <Pill tone="ai">Agent</Pill>
            <Pill tone="prop">Proposed</Pill>
          </div>
          <Toast message="Saved" action={{ label: "Undo", onClick: () => undefined }} />
        </Block>
        <MenuDemo />
        <HotspotDemo />
        <SheetDemo />
        <LayoutDemo />
        <ThingRowDemo />
        <AgentSurfaceDemo />
        <Block id="sleek" title="Sleek density (small boxes, 44px / 40px tap areas)">
          <div data-density="sleek" className="flex flex-wrap items-center gap-2">
            <Button size="sm">Answer</Button>
            <Button size="sm" variant="ghost">
              Ask in chat
            </Button>
            <Button size="sm" variant="ghost" iconOnly icon={<Plus />}>
              Add
            </Button>
          </div>
        </Block>
      </div>
    </Page>
  );
}
