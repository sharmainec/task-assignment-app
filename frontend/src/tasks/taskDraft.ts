import type { CreateTaskBody } from "../api/types";

export const TITLE_MAX_LENGTH = 500;

export type TaskDraft = { title: string; skillIds: number[] };

export type DraftErrors = { title?: string; skills?: string };

export function validateDraft(draft: TaskDraft): DraftErrors {
  const title = draft.title.trim();
  if (!/[^\s\u0085]/.test(title)) return { title: "Enter a title." };
  if (title.length > TITLE_MAX_LENGTH) return { title: `Use ${TITLE_MAX_LENGTH} characters or fewer.` };
  if (title.includes("\u0000")) return { title: "Remove the NUL character from the title." };
  return {};
}

export function toCreateBody(draft: TaskDraft): CreateTaskBody {
  return { title: draft.title.trim(), skillIds: draft.skillIds };
}
