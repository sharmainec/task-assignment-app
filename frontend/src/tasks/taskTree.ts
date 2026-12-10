import type { Task } from "../api/types";

export type TaskListEntry = { task: Task; depth: number; parent: Task | undefined };

export function inTreeOrder(tasks: Task[]): TaskListEntry[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const children = new Map<number, Task[]>();
  const roots: Task[] = [];
  for (const task of tasks) {
    const parent = task.parentId === null ? undefined : byId.get(task.parentId);
    if (parent) children.set(parent.id, [...(children.get(parent.id) ?? []), task]);
    else roots.push(task);
  }

  const entries: TaskListEntry[] = [];
  const visit = (task: Task, depth: number, parent: Task | undefined) => {
    entries.push({ task, depth, parent });
    for (const child of children.get(task.id) ?? []) visit(child, depth + 1, task);
  };
  for (const root of roots) visit(root, 0, undefined);
  return entries;
}
