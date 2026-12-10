import { describe, expect, it } from "vitest";
import type { Task } from "../../src/api/types";
import { inTreeOrder } from "../../src/tasks/taskTree";

function task(id: number, parentId: number | null = null): Task {
  return {
    id,
    title: `Task ${id}`,
    status: "To-do",
    skills: [],
    assignee: null,
    parentId,
    skillSource: "user",
    createdAt: "2026-12-10T00:00:00.000Z",
    updatedAt: "2026-12-10T00:00:00.000Z",
  };
}

function outline(tasks: Task[]): [number, number, number | undefined][] {
  return inTreeOrder(tasks).map(({ task, depth, parent }) => [task.id, depth, parent?.id]);
}

describe("inTreeOrder", () => {
  it("keeps root tasks in the order given when there are no subtasks", () => {
    expect(outline([task(1), task(2), task(3)])).toEqual([
      [1, 0, undefined],
      [2, 0, undefined],
      [3, 0, undefined],
    ]);
  });

  it("puts each subtask right after its parent and its earlier siblings' subtasks, at every depth", () => {
    const tasks = [task(1), task(2, 1), task(3), task(4, 2), task(5, 1), task(6, 3), task(7, 4)];
    expect(outline(tasks)).toEqual([
      [1, 0, undefined],
      [2, 1, 1],
      [4, 2, 2],
      [7, 3, 4],
      [5, 1, 1],
      [3, 0, undefined],
      [6, 1, 3],
    ]);
  });

  it("keeps the order given among siblings", () => {
    expect(outline([task(1), task(9, 1), task(4, 1)]).map(([id]) => id)).toEqual([1, 9, 4]);
  });

  it("shows a subtask whose parent is not in the list as a root task, so no task disappears", () => {
    expect(outline([task(2, 1), task(3, 2)])).toEqual([
      [2, 0, undefined],
      [3, 1, 2],
    ]);
  });

  it("returns nothing for no tasks", () => {
    expect(inTreeOrder([])).toEqual([]);
  });
});
