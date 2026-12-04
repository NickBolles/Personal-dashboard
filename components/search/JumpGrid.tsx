"use client";

import Link from "next/link";
import { useAccess } from "@/components/access";
import { BellIcon, ChatIcon, GearIcon, HomeIcon, SessionsIcon, TodoIcon, ToolIcon } from "@/components/icons";
import { allowed, DESTINATIONS, type Dest } from "@/components/navigation/destinations";

/** Spaces the new shell folds in elsewhere: In flight is Sessions, Workflows is Make (under Routines), the Atlas page is the pill. */
const FOLDED = new Set(["resume", "chief", "workflows", "make", "sessions", "initiatives"]);

/** The orb's "Jump to" grid (objects plan): every space, one tap away, above the palette's list. */
export function jumpSpaces(capabilities: string[]): Dest[] {
  const work = capabilities.includes("work.use");
  const core: Dest[] = [
    { key: "home", href: "/home", label: "Home", icon: HomeIcon, match: () => false },
    ...(work
      ? [
          { key: "tasks", href: "/resume", label: "Tasks", icon: TodoIcon, match: () => false },
          { key: "make", href: "/make", label: "Make", icon: ToolIcon, match: () => false },
          { key: "sessions", href: "/sessions", label: "Sessions", icon: SessionsIcon, match: () => false },
          { key: "atlas", href: "/chief", label: "Atlas chat", icon: ChatIcon, match: () => false },
        ]
      : []),
    { key: "alerts", href: "/alerts", label: "Alerts", icon: BellIcon, match: () => false },
  ];
  const spaces = DESTINATIONS.filter((d) => !FOLDED.has(d.key) && allowed(d, capabilities));
  return [...core, ...spaces, { key: "settings", href: "/settings", label: "Settings", icon: GearIcon, match: () => false }];
}

export function JumpGrid({ onPick }: { onPick: (href: string) => void }) {
  const { capabilities } = useAccess();
  const spaces = jumpSpaces(capabilities);
  return (
    <nav aria-label="Jump to" className="jump-grid" data-testid="jump-grid">
      <span className="jump-grid-h">Jump to</span>
      <ul>
        {spaces.map((d) => {
          const Icon = d.icon;
          return (
            <li key={d.key}>
              <Link
                href={d.href}
                className="jump-tile"
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  onPick(d.href);
                }}
              >
                <Icon className="h-5 w-5" />
                <span>{d.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
