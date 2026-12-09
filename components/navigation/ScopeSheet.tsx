"use client";

import { useMemo, useState } from "react";
import { ChevronIcon, SearchIcon } from "@/components/icons";
import { Button, IconButton, Input, Sheet } from "@/components/ui";
import { areaColor } from "@/lib/area-color";
import { flattenScopes, searchScopes, type ScopeNode } from "@/lib/area-scope";
import "./scope-sheet.css";

/** With more scopes than this, the sheet offers a search box. */
const SEARCH_FROM = 10;

/**
 * Switch area: every area with the areas and projects nested inside it, as deep as they are filed. A row opens that
 * area or project; its chevron shows what is inside. The scope the page stands in is marked and its branch is open.
 * A number on a row counts the sessions under it that need you.
 */
export function ScopeSheet({
  tree,
  currentPath,
  needs,
  onPick,
  onClose,
}: {
  tree: readonly ScopeNode[];
  /** The scopes from the top area down to the current one (ids). */
  currentPath: readonly string[];
  needs: ReadonlyMap<string, number>;
  /** null: Every area. */
  onPick: (id: string | null) => void;
  onClose: () => void;
}) {
  const current = currentPath.at(-1) ?? null;
  const [open, setOpen] = useState<Set<string>>(() => new Set(currentPath));
  const [query, setQuery] = useState("");
  const count = useMemo(() => flattenScopes(tree).length, [tree]);
  const found = useMemo(() => searchScopes(tree, query), [tree, query]);
  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const row = (node: ScopeNode, path?: string) => {
    const kids = node.children.length > 0 && !path;
    const isOpen = open.has(node.id);
    const n = needs.get(node.id) ?? 0;
    return (
      <div className="scope-row" style={{ ["--depth" as string]: path ? 0 : node.depth }} data-current={node.id === current || undefined}>
        {kids ? (
          <IconButton
            className="scope-twist"
            label={`${isOpen ? "Hide" : "Show"} what is inside ${node.title}`}
            aria-expanded={isOpen}
            icon={<ChevronIcon className={isOpen ? "h-4 w-4 rotate-90" : "h-4 w-4"} />}
            onClick={() => toggle(node.id)}
          />
        ) : (
          <span className="scope-twist-gap" aria-hidden="true" />
        )}
        <Button
          variant="ghost"
          className="scope-name"
          aria-current={node.id === current ? "page" : undefined}
          data-testid="scope-row"
          data-scope={node.id}
          onClick={() => onPick(node.id)}
        >
          {node.depth === 0 && !path ? <span className="atlas-area-dot" style={{ background: areaColor(node.id) }} aria-hidden="true" /> : null}
          <span className="scope-title">
            {path ?? node.title}
            {node.kind === "project" && !path ? <span className="sr-only"> (project)</span> : null}
          </span>
          {n ? (
            <span className="scope-needs" data-dynamic aria-label={`${n} need you`}>
              {n > 9 ? "9+" : n}
            </span>
          ) : null}
        </Button>
      </div>
    );
  };

  const branch = (nodes: readonly ScopeNode[]) => (
    <ul className="scope-list">
      {nodes.map((node) => (
        <li key={node.id}>
          {row(node)}
          {node.children.length && open.has(node.id) ? branch(node.children) : null}
        </li>
      ))}
    </ul>
  );

  return (
    <Sheet title="Switch area" onClose={onClose} testId="scope-sheet" bodyClassName="scope-body">
      {count >= SEARCH_FROM ? (
        <Input
          type="search"
          className="scope-search"
          icon={<SearchIcon className="h-4 w-4" />}
          placeholder="Find an area or project"
          aria-label="Find an area or project"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      ) : null}
      {query.trim() ? (
        found.length ? (
          <ul className="scope-list" aria-label="Matching areas and projects">
            {found.map(({ node, path }) => (
              <li key={node.id}>{row(node, path)}</li>
            ))}
          </ul>
        ) : (
          <p className="scope-empty">Nothing matches “{query.trim()}”.</p>
        )
      ) : (
        <>
          <div className="scope-row" data-current={current === null || undefined}>
            <span className="scope-twist-gap" aria-hidden="true" />
            <Button
              variant="ghost"
              className="scope-name"
              aria-current={current === null ? "page" : undefined}
              data-testid="scope-every"
              onClick={() => onPick(null)}
            >
              <span className="scope-title">Every area</span>
            </Button>
          </div>
          {branch(tree)}
        </>
      )}
    </Sheet>
  );
}
