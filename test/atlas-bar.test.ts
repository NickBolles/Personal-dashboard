import { describe, expect, it } from "vitest";
import { areaOf } from "@/components/navigation/AtlasBar";
import { jumpSpaces } from "@/components/search/JumpGrid";
import { areaColor } from "@/lib/area-color";
import type { WorkItem } from "@/lib/work";

const item = (id: string, parentId: string | null, kind = "thread") => ({ id, parentId, kind, title: id }) as unknown as WorkItem;

describe("the Atlas pill's area", () => {
  const items = [item("a_home", null, "area"), item("p_garage", "a_home", "project"), item("t_door", "p_garage")];
  it("walks a task up to its area", () => {
    expect(areaOf(items, "t_door")?.id).toBe("a_home");
    expect(areaOf(items, "a_home")?.id).toBe("a_home");
  });
  it("is none off an area page or for an unknown node", () => {
    expect(areaOf(items, null)).toBeNull();
    expect(areaOf(items, "nope")).toBeNull();
  });
  it("keeps one colour per area", () => {
    expect(areaColor("a_home")).toBe(areaColor("a_home"));
    expect(areaColor(null)).toBe("var(--muted)");
  });
});

describe("the orb's Jump to grid", () => {
  it("folds In flight, Atlas and Workflows into Sessions, Atlas chat and Make", () => {
    const keys = jumpSpaces(["work.use", "brief.use", "finance.view"]).map((d) => d.key);
    expect(keys.slice(0, 6)).toEqual(["home", "tasks", "make", "sessions", "atlas", "alerts"]);
    expect(keys).toContain("insights");
    expect(keys).toContain("finance");
    expect(keys).not.toContain("resume");
    expect(keys).not.toContain("chief");
    expect(keys).not.toContain("workflows");
    expect(keys.at(-1)).toBe("settings");
  });
  it("sends Make to its page and Sessions to its own home, each listed once", () => {
    const spaces = jumpSpaces(["work.use"]);
    expect(spaces.find((d) => d.key === "make")?.href).toBe("/make");
    expect(spaces.find((d) => d.key === "sessions")?.href).toBe("/sessions");
    expect(spaces.filter((d) => d.key === "make" || d.key === "sessions")).toHaveLength(2);
  });
  it("shows people without Areas only what they can open", () => {
    const keys = jumpSpaces(["hermes.chat"]).map((d) => d.key);
    expect(keys).toEqual(["home", "alerts", "settings"]);
  });
});
