import { describe, expect, it } from "vitest";
import { toCreateBody, validateDraft } from "../../src/tasks/taskDraft";

function titleError(title: string): string | undefined {
  return validateDraft({ title, skillIds: [] }).title;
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
    expect(validateDraft({ title: " Write docs ", skillIds: [] })).toEqual({});
  });
});

describe("toCreateBody", () => {
  it("trims the title and keeps the chosen skill ids", () => {
    expect(toCreateBody({ title: "  Write docs\n", skillIds: [2, 1] })).toEqual({ title: "Write docs", skillIds: [2, 1] });
  });
});
