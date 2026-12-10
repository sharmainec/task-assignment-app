import { describe, expect, it } from "vitest";
import {
  addSubtask,
  countDrafts,
  locateIssue,
  newDraft,
  removeDraft,
  toCreateBody,
  updateDraft,
  validateDraft,
  validateTree,
  type TaskDraft,
} from "../../src/tasks/taskDraft";

function draft(title: string, skillIds: number[] = [], subtasks: TaskDraft[] = []): TaskDraft {
  return { ...newDraft(), title, skillIds, subtasks };
}

function titleError(title: string): string | undefined {
  return validateDraft({ title }).title;
}

describe("validateDraft", () => {
  it.each([
    ["empty", ""],
    ["spaces", "   "],
    ["a tab and a newline", "\t\n"],
    ["a no-break space", " "],
    ["U+0085, which PostgreSQL treats as space", "\u0085"],
  ])("rejects a title of only %s", (_name, title) => {
    expect(titleError(title)).toBe("Enter a title.");
  });

  it("accepts 500 characters after trimming and rejects 501", () => {
    expect(titleError(` ${"a".repeat(500)} `)).toBeUndefined();
    expect(titleError("a".repeat(501))).toBe("Use 500 characters or fewer.");
  });

  it("rejects a NUL character", () => {
    expect(titleError("a\u0000b")).toBe("Remove the NUL character from the title.");
  });

  it("accepts a title with a visible character and no skills", () => {
    expect(validateDraft({ title: " Write docs " })).toEqual({});
  });
});

describe("toCreateBody", () => {
  it("trims the title and keeps the chosen skill ids", () => {
    expect(toCreateBody(draft("  Write docs\n", [2, 1]))).toEqual({ title: "Write docs", skillIds: [2, 1], subtasks: [] });
  });

  it("sends every subtask, nested, in order, without the form's keys", () => {
    const tree = draft("Launch", [1], [draft(" Design "), draft("Build", [2], [draft("Query", [2]), draft("Tests")])]);
    expect(toCreateBody(tree)).toEqual({
      title: "Launch",
      skillIds: [1],
      subtasks: [
        { title: "Design", skillIds: [], subtasks: [] },
        {
          title: "Build",
          skillIds: [2],
          subtasks: [
            { title: "Query", skillIds: [2], subtasks: [] },
            { title: "Tests", skillIds: [], subtasks: [] },
          ],
        },
      ],
    });
  });
});

describe("changing the draft tree", () => {
  it("gives every new draft its own key", () => {
    expect(new Set([newDraft().key, newDraft().key, newDraft().key]).size).toBe(3);
  });

  it("adds a subtask at the end of the right task, at any depth", () => {
    const child = draft("Child");
    const root = draft("Root", [], [child, draft("Sibling")]);
    const grandchild = draft("Grandchild");

    const next = addSubtask(root, child.key, grandchild);

    expect(next.subtasks[0]!.subtasks).toEqual([grandchild]);
    expect(next.subtasks[1]!.subtasks).toEqual([]);
    expect(root.subtasks[0]!.subtasks).toEqual([]);
  });

  it("updates only the draft with the given key", () => {
    const child = draft("Child");
    const root = draft("Root", [], [child]);
    const next = updateDraft(root, child.key, (each) => ({ ...each, title: "Renamed" }));
    expect([next.title, next.subtasks[0]!.title]).toEqual(["Root", "Renamed"]);
  });

  it("removes a subtask with everything below it", () => {
    const doomed = draft("Doomed", [], [draft("Below")]);
    const root = draft("Root", [], [draft("Keep"), doomed]);
    const next = removeDraft(root, doomed.key);
    expect(next.subtasks.map((each) => each.title)).toEqual(["Keep"]);
    expect(countDrafts(next)).toBe(2);
  });
});

describe("validateTree", () => {
  it("returns an error for every blank title, keyed by draft, and nothing for valid ones", () => {
    const blankChild = draft(" ");
    const blankGrandchild = draft("");
    const root = draft("Root", [], [blankChild, draft("Fine", [], [blankGrandchild])]);
    expect(validateTree(root)).toEqual({
      [blankChild.key]: { title: "Enter a title." },
      [blankGrandchild.key]: { title: "Enter a title." },
    });
    expect(validateTree(draft("Root", [], [draft("Fine")]))).toEqual({});
  });
});

describe("locateIssue", () => {
  const grandchild = draft("Grandchild");
  const second = draft("Second", [], [draft("Other"), grandchild]);
  const root = draft("Root", [], [draft("First"), second]);

  it.each([
    ["title", root.key, "title"],
    ["skillIds.0", root.key, "skills"],
    ["subtasks.1.title", second.key, "title"],
    ["subtasks.1.subtasks.1.skillIds", grandchild.key, "skills"],
    ["subtasks.1.subtasks.1", grandchild.key, undefined],
    ["subtasks", root.key, undefined],
    ["subtasks.7.title", root.key, undefined],
  ])("maps the API path %s to the right draft and field", (path, key, field) => {
    expect(locateIssue(root, path)).toEqual({ key, field });
  });
});
