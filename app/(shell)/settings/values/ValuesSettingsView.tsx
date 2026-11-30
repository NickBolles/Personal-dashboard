"use client";

import { useState } from "react";
import { Button, ButtonLink, Card, Disclosure, ErrorNote, Field, Input, LoadingState, PageHeader, Textarea, Toggle, useToast } from "@/components/ui";
import { useBalance, useValueActions, useValues } from "@/components/insights/useValues";
import { hours } from "@/components/insights/LifeBalance";
import { valuesPutSchema, type LifeValue } from "@/lib/values";

type Row = { key: string; lifeArea: string; statement: string; weight: string; calendars: string; keywords: string; countsWorkouts: boolean };

const toRow = (v: LifeValue): Row => ({
  key: v.id,
  lifeArea: v.lifeArea,
  statement: v.statement,
  weight: String(v.weight),
  calendars: v.calendars.join(", "),
  keywords: v.keywords.join(", "),
  countsWorkouts: v.countsWorkouts,
});
const list = (s: string) =>
  s
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
let n = 0;
const blank = (): Row => ({ key: `new${++n}`, lifeArea: "", statement: "", weight: "0", calendars: "", keywords: "", countsWorkouts: false });

/**
 * Settings → Values (docs/values.md): each part of life you care about, how much (the weights add up to 100),
 * and which calendars, title words and workouts count as time spent on it. Life balance on Insights reads it.
 */
export function ValuesSettingsView() {
  const q = useValues();
  const unsorted = useBalance("4w");
  const { saveValues } = useValueActions();
  const { toast } = useToast();
  // What's being edited; until the first change, the saved list as it is.
  const [edit, setEdit] = useState<Row[] | null>(null);
  const rows = edit ?? q.data?.values.map(toRow) ?? null;
  const setRows = (f: (rs: Row[]) => Row[]) => setEdit((e) => f(e ?? q.data?.values.map(toRow) ?? []));
  const [saving, setSaving] = useState(false);
  const [paste, setPaste] = useState("");

  const total = (rows ?? []).reduce((a, r) => a + (Number(r.weight) || 0), 0);
  const ok = !!rows && (rows.length === 0 || total === 100) && rows.every((r) => r.lifeArea.trim());
  const set = (key: string, patch: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));

  const save = async (body: Parameters<typeof saveValues>[0], message: string) => {
    setSaving(true);
    try {
      const r = await saveValues(body);
      setEdit(r.values.map(toRow));
      toast(message, "ok");
      return true;
    } catch (e) {
      toast((e as Error).message, "danger");
      return false;
    } finally {
      setSaving(false);
    }
  };

  const onSave = () =>
    rows &&
    void save(
      {
        values: rows.map((r) => ({
          lifeArea: r.lifeArea.trim(),
          statement: r.statement.trim(),
          weight: Number(r.weight) || 0,
          calendars: list(r.calendars),
          keywords: list(r.keywords),
          countsWorkouts: r.countsWorkouts,
        })),
      },
      "Values saved",
    );

  const onImport = async () => {
    let raw: unknown;
    try {
      raw = JSON.parse(paste);
    } catch {
      return toast("That isn't JSON. Paste the export as it is.", "danger");
    }
    const parsed = valuesPutSchema.safeParse({ ...(raw as object), source: "import" });
    if (!parsed.success) return toast(parsed.error.issues[0]?.message ?? "That export doesn't look right", "danger");
    if (await save(parsed.data, `Imported ${parsed.data.values.length === 1 ? "1 value" : `${parsed.data.values.length} values`}`)) setPaste("");
  };

  return (
    <div className="mx-auto max-w-3xl space-y-4 px-4 py-5 sm:px-6">
      <PageHeader
        title="Values"
        actions={
          <ButtonLink href="/insights#ins-balance-h" size="sm" variant="ghost">
            See your balance
          </ButtonLink>
        }
      />
      {q.isLoading ? <LoadingState label="Loading your values…" /> : null}
      {q.error ? <ErrorNote error={q.error} retry={() => q.refetch()} /> : null}

      {rows ? (
        <Card title="What you value" meta={rows.length ? `Weights add up to ${total} of 100` : undefined}>
          <div className="flex flex-col gap-4">
            {rows.length === 0 ? (
              <p className="text-sm text-muted">Add the parts of your life you care about, like Family, Health or Work, and give each a weight.</p>
            ) : null}
            {rows.map((r, i) => (
              <fieldset key={r.key} className="flex flex-col gap-3 rounded-lg border border-line p-3" data-testid="value-row">
                <legend className="sr-only">{r.lifeArea || `Value ${i + 1}`}</legend>
                <div className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <Field id={`v-${r.key}-area`} label="Life area">
                      <Input id={`v-${r.key}-area`} value={r.lifeArea} maxLength={60} onChange={(e) => set(r.key, { lifeArea: e.target.value })} />
                    </Field>
                  </div>
                  <Field id={`v-${r.key}-w`} label="Weight">
                    <Input
                      id={`v-${r.key}-w`}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={100}
                      value={r.weight}
                      onChange={(e) => set(r.key, { weight: e.target.value })}
                    />
                  </Field>
                </div>
                <Field id={`v-${r.key}-s`} label="Why it matters">
                  <Textarea id={`v-${r.key}-s`} rows={2} maxLength={400} value={r.statement} onChange={(e) => set(r.key, { statement: e.target.value })} />
                </Field>
                <Field id={`v-${r.key}-c`} label="Calendars that count here" hint="Calendar names, separated by commas">
                  <Input id={`v-${r.key}-c`} value={r.calendars} onChange={(e) => set(r.key, { calendars: e.target.value })} />
                </Field>
                <Field id={`v-${r.key}-k`} label="Words in an event's title" hint="Used when the calendar doesn't decide, separated by commas">
                  <Input id={`v-${r.key}-k`} value={r.keywords} onChange={(e) => set(r.key, { keywords: e.target.value })} />
                </Field>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Toggle
                    label="Workouts count here"
                    checked={r.countsWorkouts}
                    onChange={(v) => setRows((rs) => rs.map((x) => ({ ...x, countsWorkouts: x.key === r.key ? v : v ? false : x.countsWorkouts })))}
                  />
                  <Button size="sm" variant="ghost" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}>
                    Remove<span className="sr-only">: {r.lifeArea || `value ${i + 1}`}</span>
                  </Button>
                </div>
              </fieldset>
            ))}
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="secondary" onClick={() => setRows((rs) => [...rs, blank()])} disabled={rows.length >= 12}>
                Add a life area
              </Button>
              <Button size="sm" variant="primary" onClick={onSave} disabled={!ok} loading={saving}>
                Save
              </Button>
              {!ok && rows.length ? (
                <p className="text-sm text-muted" role="status">
                  {rows.some((r) => !r.lifeArea.trim()) ? "Name every life area." : `The weights add up to ${total}; make them 100.`}
                </p>
              ) : null}
            </div>
          </div>
        </Card>
      ) : null}

      {unsorted.data?.unsortedCalendars.length ? (
        <Card title="Time no rule matched" meta="Last 4 weeks">
          <ul className="space-y-1 text-sm">
            {unsorted.data.unsortedCalendars.map((c) => (
              <li key={c.calendar} className="flex justify-between gap-3">
                <span>{c.calendar}</span>
                <span className="text-muted">{hours(c.minutes)}</span>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Disclosure summary="Import from Life Progress">
        <div className="flex flex-col gap-3">
          <p className="text-sm text-muted">
            Paste an export of your Core Values and Life Areas as JSON, in the form {"{"}&quot;values&quot;: [{"{"}&quot;lifeArea&quot;, &quot;statement&quot;,
            &quot;weight&quot;{"}"}]{"}"}. It replaces the list above.
          </p>
          <Field id="values-import" label="Export">
            <Textarea id="values-import" rows={5} value={paste} onChange={(e) => setPaste(e.target.value)} />
          </Field>
          <div>
            <Button size="sm" variant="secondary" onClick={() => void onImport()} disabled={!paste.trim()} loading={saving}>
              Import
            </Button>
          </div>
        </div>
      </Disclosure>
    </div>
  );
}
