import type { CreateTaskBody } from "../api/types";

export const TITLE_MAX_LENGTH = 500;
export const MAX_TASK_DEPTH = 10;
export const MAX_TASKS_PER_SAVE = 100;

export type TaskDraft = { key: number; title: string; skillIds: number[]; subtasks: TaskDraft[] };

export type DraftField = "title" | "skills";

export type DraftErrors = Partial<Record<DraftField, string>>;

export type TreeErrors = Record<number, DraftErrors>;

let lastKey = 0;

export function newDraft(): TaskDraft {
  lastKey += 1;
  return { key: lastKey, title: "", skillIds: [], subtasks: [] };
}

export function updateDraft(root: TaskDraft, key: number, change: (draft: TaskDraft) => TaskDraft): TaskDraft {
  if (root.key === key) return change(root);
  return { ...root, subtasks: root.subtasks.map((subtask) => updateDraft(subtask, key, change)) };
}

export function addSubtask(root: TaskDraft, parentKey: number, subtask: TaskDraft): TaskDraft {
  return updateDraft(root, parentKey, (parent) => ({ ...parent, subtasks: [...parent.subtasks, subtask] }));
}

export function removeDraft(root: TaskDraft, key: number): TaskDraft {
  return {
    ...root,
    subtasks: root.subtasks.filter((subtask) => subtask.key !== key).map((subtask) => removeDraft(subtask, key)),
  };
}

export function countDrafts(draft: TaskDraft): number {
  return 1 + draft.subtasks.reduce((total, subtask) => total + countDrafts(subtask), 0);
}

export function allDrafts(draft: TaskDraft): TaskDraft[] {
  return [draft, ...draft.subtasks.flatMap(allDrafts)];
}

export function validateDraft(draft: Pick<TaskDraft, "title">): DraftErrors {
  const title = draft.title.trim();
  if (!/[^\s\u0085]/.test(title)) return { title: "Enter a title." };
  if (title.length > TITLE_MAX_LENGTH) return { title: `Use ${TITLE_MAX_LENGTH} characters or fewer.` };
  if (title.includes("\u0000")) return { title: "Remove the NUL character from the title." };
  return {};
}

export function validateTree(root: TaskDraft): TreeErrors {
  const errors: TreeErrors = {};
  for (const draft of allDrafts(root)) {
    const found = validateDraft(draft);
    if (found.title !== undefined) errors[draft.key] = found;
  }
  return errors;
}

export function toCreateBody(draft: TaskDraft): CreateTaskBody {
  return { title: draft.title.trim(), skillIds: draft.skillIds, subtasks: draft.subtasks.map(toCreateBody) };
}

export function locateIssue(root: TaskDraft, path: string): { key: number; field: DraftField | undefined } {
  const parts = path.split(".");
  let draft = root;
  while (parts[0] === "subtasks" && parts[1] !== undefined && /^\d+$/.test(parts[1])) {
    const next = draft.subtasks[Number(parts[1])];
    if (!next) break;
    draft = next;
    parts.splice(0, 2);
  }
  const field = parts[0] === "title" ? "title" : parts[0] === "skillIds" ? "skills" : undefined;
  return { key: draft.key, field };
}
