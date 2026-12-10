import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { Developer, Task } from "../../src/api/types";

export const frontend = { id: 1, name: "Frontend" };
export const backend = { id: 2, name: "Backend" };

export const developers: Developer[] = [
  { id: 1, name: "Alice", skills: [frontend] },
  { id: 2, name: "Bob", skills: [backend] },
  { id: 3, name: "Carol", skills: [backend, frontend] },
  { id: 4, name: "Dave", skills: [backend] },
];

export function task(overrides: Partial<Task> & Pick<Task, "id" | "title">): Task {
  return {
    status: "To-do",
    skills: [],
    assignee: null,
    parentId: null,
    skillSource: "user",
    createdAt: "2026-12-09T10:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

export const server = setupServer(
  http.get("/api/tasks", () => HttpResponse.json([])),
  http.get("/api/developers", () => HttpResponse.json(developers)),
  http.get("/api/skills", () => HttpResponse.json([backend, frontend])),
);
