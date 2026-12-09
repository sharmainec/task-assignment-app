import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { Task } from "../../src/api/types";

export const frontend = { id: 1, name: "Frontend" };
export const backend = { id: 2, name: "Backend" };

export function task(overrides: Partial<Task> & Pick<Task, "id" | "title">): Task {
  return {
    status: "To-do",
    skills: [],
    assignee: null,
    createdAt: "2026-12-09T10:00:00.000Z",
    updatedAt: "2026-12-09T10:00:00.000Z",
    ...overrides,
  };
}

export const server = setupServer(http.get("/api/tasks", () => HttpResponse.json([])));
