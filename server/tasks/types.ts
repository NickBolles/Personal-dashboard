import "server-only";
import type { Capable } from "@/server/access";
import type { TaskCapabilities, TaskList, TaskProvider, TaskWriteResult, UnifiedTask, TaskCreateInput, TaskUpdateInput } from "@/lib/tasks";

export type TaskUser = Capable & { id: string };

export type TaskCtx = {
  user: TaskUser;
  correlationId: string;
  timezone: string;
  /** Household day, YYYY-MM-DD. */
  today: string;
};

export type ProviderRead = {
  tasks: UnifiedTask[];
  /** When the data was read from the provider (snapshot time for Skylight). */
  asOf?: string;
  /** Lists that couldn't be read (the rest are returned); reported in `sources`. */
  failed?: string[];
};

/**
 * One task provider (docs/tasks.md). `lists` and `read` never write; every write is confirmed by its caller,
 * recorded with an inverse for Undo and audited (`tasks.write`, plus `skylight.write` for Skylight).
 */
export interface TaskProviderAdapter {
  id: TaskProvider;
  /** Configured, and the person may read it. */
  readable(user: TaskUser): boolean;
  lists(ctx: TaskCtx): Promise<TaskList[]>;
  /** `fresh`: skip short-lived read caches (a write's target is always read fresh). */
  read(ctx: TaskCtx, opts: { listId?: string; includeDone: boolean; fresh?: boolean }): Promise<ProviderRead>;
  create(ctx: TaskCtx, list: TaskList, input: Omit<TaskCreateInput, "list">): Promise<TaskWriteResult>;
  update(ctx: TaskCtx, task: UnifiedTask, list: TaskList, input: Omit<TaskUpdateInput, "id">): Promise<TaskWriteResult>;
  setDone(ctx: TaskCtx, task: UnifiedTask, list: TaskList, done: boolean): Promise<TaskWriteResult>;
  /** Run a logged inverse op (task_writes) for Undo. Skylight undo goes through skylight_writes instead. */
  runInverse?(
    ctx: TaskCtx,
    op: { op: string } & Record<string, unknown>,
  ): Promise<{ target: string; label: string; inverse: ({ op: string } & Record<string, unknown>) | null }>;
}

export const readOnly = (caps: TaskCapabilities): TaskCapabilities => ({
  ...caps,
  create: false,
  rename: false,
  notes: false,
  due: false,
  dueTime: false,
  assign: false,
  complete: false,
  uncomplete: false,
  undo: false,
});
