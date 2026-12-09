import { describe, expect, it } from "vitest";
import type { Developer } from "../../src/api/types";
import { assigneeOptions } from "../../src/tasks/eligibility";

const frontend = { id: 1, name: "Frontend" };
const backend = { id: 2, name: "Backend" };

const developers: Developer[] = [
  { id: 1, name: "Alice", skills: [frontend] },
  { id: 2, name: "Bob", skills: [backend] },
  { id: 3, name: "Carol", skills: [backend, frontend] },
  { id: 4, name: "Dave", skills: [backend] },
];

function names(options: { name: string }[]): string[] {
  return options.map((option) => option.name);
}

describe("assigneeOptions", () => {
  it("offers only developers with every required skill, in the order the API lists them", () => {
    expect(names(assigneeOptions(developers, [frontend], null))).toEqual(["Alice", "Carol"]);
    expect(names(assigneeOptions(developers, [backend], null))).toEqual(["Bob", "Carol", "Dave"]);
    expect(names(assigneeOptions(developers, [frontend, backend], null))).toEqual(["Carol"]);
  });

  it("offers every developer when the task requires no skills", () => {
    expect(names(assigneeOptions(developers, [], null))).toEqual(["Alice", "Bob", "Carol", "Dave"]);
  });

  it("matches skills by id, not by name", () => {
    expect(names(assigneeOptions(developers, [{ id: 1, name: "Backend" }], null))).toEqual(["Alice", "Carol"]);
  });

  it("keeps the current assignee in place even when they no longer qualify", () => {
    expect(names(assigneeOptions(developers, [frontend], { id: 2, name: "Bob" }))).toEqual(["Alice", "Bob", "Carol"]);
  });

  it("keeps a current assignee missing from the developer list, at the end", () => {
    expect(names(assigneeOptions(developers, [frontend, backend], { id: 9, name: "Erin" }))).toEqual(["Carol", "Erin"]);
  });

  it("offers nobody when no developer qualifies", () => {
    expect(assigneeOptions(developers, [frontend, backend, { id: 3, name: "DevOps" }], null)).toEqual([]);
  });
});
