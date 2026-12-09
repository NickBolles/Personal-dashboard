"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { ButtonLink, Segmented, Sheet } from "@/components/ui";
import { useCurrentScope } from "@/components/navigation/AtlasBar";
import { inScope } from "@/lib/area-scope";
import { OPEN_SESSIONS_EVENT } from "./events";
import { SessionList } from "./SessionList";
import { useSessions } from "./useSessions";

/** The Sessions sheet's body: scoped to the area or project the page stands in, with Every area one tap away. */
export function SessionsScoped({ onOpen, live = true }: { onOpen?: () => void; live?: boolean }) {
  const { items, scope: area } = useCurrentScope(true);
  const [every, setEvery] = useState(false);
  const q = useSessions(live);
  const all = q.data?.sessions ?? [];
  const scoped = area && !every ? inScope(all, items, area.id) : all;
  return (
    <div className="ses-scoped">
      {area ? (
        <div className="ses-scope">
          <Segmented
            label="Which sessions"
            value={every ? "all" : "area"}
            onChange={(v) => setEvery(v === "all")}
            options={[
              { value: "area", label: area.title },
              { value: "all", label: "Every area" },
            ]}
          />
        </div>
      ) : null}
      {q.isLoading ? <p className="ses-note">Loading sessions…</p> : null}
      {q.error && !q.data ? (
        <p role="alert" className="ses-note">
          Couldn&apos;t load sessions.
        </p>
      ) : null}
      {q.data ? (
        <SessionList
          sessions={scoped}
          onOpen={onOpen}
          emptyHint={area && !every ? `Nothing is running in ${area.title}. Every area shows the rest.` : undefined}
        />
      ) : null}
    </div>
  );
}

/** Mounted once in the shell: the Sessions entry (phone bar, sidebar, Jump to) opens it. Bottom sheet on phones, side sheet wider. */
export function SessionsSheetHost() {
  const [open, setOpen] = useState(false);
  const pathname = usePathname();
  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_SESSIONS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SESSIONS_EVENT, onOpen);
  }, []);
  // A row opened a session page: the sheet steps away (state reset on navigation, during render).
  const [at, setAt] = useState(pathname);
  if (at !== pathname) {
    setAt(pathname);
    setOpen(false);
  }
  if (!open) return null;
  return (
    <Sheet title="Sessions" onClose={() => setOpen(false)} className="ses-sheet" testId="sessions-sheet">
      <SessionsScoped onOpen={() => setOpen(false)} />
      <div className="ses-foot">
        <ButtonLink size="sm" variant="ghost" href="/sessions" onClick={() => setOpen(false)}>
          Open as a page
        </ButtonLink>
      </div>
    </Sheet>
  );
}
