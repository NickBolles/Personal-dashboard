// @vitest-environment jsdom
/** The Steps section of a task's Overview and the segmented bar (components/work/StepProgress.tsx). */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectProgress, taskProgress } from "@/lib/item-progress";
import type { RunSteps } from "@/lib/cw-runs";
import { StepBar, TaskSteps } from "./StepProgress";

afterEach(cleanup);

const plan: RunSteps = [
  { title: "Buy paint", state: "done" },
  { title: "Sand", state: "running" },
  { title: "Paint", state: "pending" },
];

describe("TaskSteps", () => {
  it("draws the label, the bar and the current step, and ticks, removes and adds steps", () => {
    const onChange = vi.fn();
    render(<TaskSteps steps={plan} progress={taskProgress({ status: "in_progress", steps: plan }, [])} onChange={onChange} />);
    const sec = screen.getByTestId("task-steps");
    expect(within(sec).getByRole("heading").textContent).toContain("Step 2 of 3");
    const bar = within(sec).getByRole("progressbar", { name: "Steps done" });
    expect(bar.getAttribute("aria-valuenow")).toBe("1");
    expect(bar.getAttribute("aria-valuemax")).toBe("3");
    expect(bar.querySelectorAll("[data-seg]").length).toBe(3);
    expect(within(sec).getByTestId("step-now").textContent).toBe("Sand");

    fireEvent.click(within(sec).getByRole("checkbox", { name: "Sand" }));
    expect(onChange).toHaveBeenLastCalledWith([plan[0], { title: "Sand", state: "done" }, plan[2]]);
    fireEvent.click(within(sec).getByRole("checkbox", { name: "Buy paint" }));
    expect(onChange).toHaveBeenLastCalledWith([{ title: "Buy paint", state: "pending" }, plan[1], plan[2]]);
    fireEvent.click(within(sec).getAllByRole("button", { name: /Remove/ })[2]!);
    expect(onChange).toHaveBeenLastCalledWith([plan[0], plan[1]]);
    fireEvent.change(within(sec).getByRole("textbox", { name: "Add a step" }), { target: { value: "  Clean up  " } });
    fireEvent.click(within(sec).getByRole("button", { name: "Add" }));
    expect(onChange).toHaveBeenLastCalledWith([...plan, { title: "Clean up", state: "pending" }]);
  });

  it("shows a run's steps read-only and nothing with no steps", () => {
    const runs = [{ ref: "R-4", state: "running", updatedAt: "2026-12-12T10:00:00.000Z", steps: plan }];
    const { rerender } = render(<TaskSteps steps={[]} progress={taskProgress({ status: "in_progress" }, runs)} onChange={vi.fn()} />);
    const sec = screen.getByTestId("task-steps");
    expect(sec.getAttribute("data-source")).toBe("run");
    expect(within(sec).queryByRole("checkbox")).toBeNull();
    expect(within(sec).getByText("Paint")).toBeTruthy();
    rerender(<TaskSteps steps={[]} progress={null} onChange={vi.fn()} />);
    expect(screen.queryByTestId("task-steps")).toBeNull();
    rerender(<TaskSteps steps={[]} progress={null} onChange={vi.fn()} adding />);
    expect(screen.getByRole("textbox", { name: "Add a step" })).toBeTruthy();
  });
});

describe("StepBar", () => {
  it("labels a project's bar by its tasks", () => {
    render(
      <StepBar
        progress={projectProgress([
          { title: "A", state: "done" },
          { title: "B", state: "idle" },
        ])!}
      />,
    );
    const bar = screen.getByRole("progressbar", { name: "Tasks done" });
    expect(bar.getAttribute("aria-valuetext")).toBe("1 of 2 tasks done");
  });
});
