"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { TaskStateWord } from "@/components/tasks/TaskList";
import { api } from "@/lib/client/api";
import type { TaskLink } from "@/lib/task-link";
import type { TaskRow } from "@/lib/task-list";
import { taskChatHref } from "@/lib/task-threads";

/**
 * A task named in a coordinator reply: its state and title, one tap into the task's chat (the session the link
 * names picked, when it names one). A project or area opens on its page; a task that can't be read stays a
 * plain link with the reply's own words.
 */
export function TaskChip({ link, label }: { link: TaskLink; label: ReactNode }) {
  const q = useQuery({
    queryKey: ["work", "tasks", "row", link.id],
    queryFn: ({ signal }) => api.get<{ task: TaskRow }>(`/api/work/items/${encodeURIComponent(link.id)}/task`, signal),
    staleTime: 15_000,
    retry: false,
  });
  const row = q.data?.task;
  const words = typeof label === "string" && /^\/|^https?:/.test(label) ? (row?.title ?? label) : label;
  const href = row && !row.project ? taskChatHref(link.id, link.session) : `/areas?item=${encodeURIComponent(link.id)}`;
  return (
    <Link
      href={href}
      className="gc-task-chip no-underline!"
      data-testid="task-chip"
      data-task={link.id}
      title={row && !row.project ? "Open the task chat" : "Open"}
    >
      {row && !row.project ? <TaskStateWord state={row.state} /> : null}
      <span className="gc-task-chip-title">{words}</span>
    </Link>
  );
}
