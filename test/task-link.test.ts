import { describe, expect, it } from "vitest";
import { taskLinkOf } from "@/lib/task-link";

describe("task links in a reply", () => {
  it("reads the item and the session from an Atlas item link", () => {
    expect(taskLinkOf("/areas?item=wk_1&tab=chat")).toEqual({ id: "wk_1", session: null });
    expect(taskLinkOf("/areas?item=wk_1&tab=chat&session=R-12")).toEqual({ id: "wk_1", session: "R-12" });
    expect(taskLinkOf("/work?item=wk_2")).toEqual({ id: "wk_2", session: null });
  });

  it("leaves every other link alone", () => {
    for (const href of [
      "https://example.com/areas?item=wk_1",
      "//evil.example/areas?item=wk_1",
      "/areas",
      "/areas?view=tree",
      "/chat/s1",
      "#x",
      "/areas?item=../x",
    ])
      expect(taskLinkOf(href)).toBeNull();
    expect(taskLinkOf("/areas?item=wk_1&session=bad%20id")).toEqual({ id: "wk_1", session: null });
  });
});
