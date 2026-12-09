import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { resetData } from "./database.ts";
import { row } from "./helpers.ts";

type StoredTask = { title: string; status: string; skills: { name: string }[]; assignee: { name: string } | null };

async function storedTasks(page: Page): Promise<StoredTask[]> {
  const response = await page.request.get("/api/tasks");
  expect(response.ok()).toBe(true);
  return (await response.json()) as StoredTask[];
}

async function seriousViolations(page: Page): Promise<string[]> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map((violation) => `${violation.id}: ${violation.help}`);
}

test.beforeEach(async () => {
  await resetData();
});

test("creates a task with skills, lists it, and keeps it after a reload", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "New task" }).click();

  await page.getByRole("textbox", { name: "Title" }).fill("  Build the responsive homepage  ");
  await page.getByRole("checkbox", { name: "Frontend" }).check();
  await page.getByRole("button", { name: "Save task" }).click();

  await expect(page).toHaveURL("/");
  await expect(page.getByRole("status").filter({ hasText: "Task created" })).toHaveText("Task created: Build the responsive homepage");
  await expect(row(page, "Build the responsive homepage").getByRole("listitem")).toHaveText(["Frontend"]);

  await page.reload();
  await expect(page.getByText("Task created")).toHaveCount(0);
  await expect(row(page, "Build the responsive homepage")).toBeVisible();
  expect(await storedTasks(page)).toMatchObject([
    { title: "Build the responsive homepage", status: "To-do", skills: [{ name: "Frontend" }], assignee: null },
  ]);
});

test("creates a task without skills", async ({ page }) => {
  await page.goto("/tasks/new");

  await page.getByRole("textbox", { name: "Title" }).fill("Write the release notes");
  await page.getByRole("textbox", { name: "Title" }).press("Enter");

  await expect(row(page, "Write the release notes").getByText("No skills")).toBeVisible();
  expect(await storedTasks(page)).toMatchObject([{ title: "Write the release notes", skills: [] }]);
});

test("a blank title is stopped in the browser with an accessible message", async ({ page }) => {
  await page.goto("/tasks/new");
  const title = page.getByRole("textbox", { name: "Title" });

  await title.fill("   ");
  await page.getByRole("button", { name: "Save task" }).click();

  await expect(title).toBeFocused();
  await expect(title).toHaveAccessibleDescription(/Enter a title\./);
  expect(await seriousViolations(page)).toEqual([]);
  expect(await storedTasks(page)).toEqual([]);
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 375, height: 812 },
]) {
  test(`the create page has no serious accessibility violations on ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/tasks/new");
    await expect(page.getByRole("checkbox", { name: "Frontend" })).toBeVisible();

    expect(await seriousViolations(page)).toEqual([]);
  });
}

test("the create page fits a 320px wide screen without sideways scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/tasks/new");
  await expect(page.getByRole("checkbox", { name: "Frontend" })).toBeVisible();

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBe(0);
});

test("a keyboard user can create a task, assign it and change its status", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "No tasks yet" })).toBeVisible();

  async function tabTo(name: string, locator = page.getByRole("link", { name })) {
    for (let presses = 0; presses < 15; presses += 1) {
      await page.keyboard.press("Tab");
      if (await locator.evaluate((element) => element === document.activeElement)) return;
    }
    throw new Error(`Tab never reached ${name}`);
  }

  await tabTo("New task");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Create task" })).toBeVisible();

  await tabTo("Title", page.getByRole("textbox", { name: "Title" }));
  await page.keyboard.type("Build the responsive homepage");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("checkbox", { name: "Frontend" })).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Enter");

  const task = row(page, "Build the responsive homepage");
  const assignee = task.getByRole("combobox", { name: "Assignee" });
  const status = task.getByRole("combobox", { name: "Status" });
  await expect(assignee).toBeVisible();
  await expect(assignee.getByRole("option")).toHaveText(["Unassigned", "Alice", "Carol"]);

  await tabTo("Assignee", assignee);
  await page.keyboard.type("C");
  await expect(assignee.locator("option:checked")).toHaveText("Carol");
  await expect(assignee).toHaveAttribute("aria-disabled", "false");
  await expect(assignee).toBeFocused();

  await page.keyboard.down("Shift");
  await page.keyboard.press("Tab");
  await page.keyboard.up("Shift");
  await expect(status).toBeFocused();
  await page.keyboard.type("D");
  await expect(status).toHaveValue("Done");
  await expect(status).toHaveAttribute("aria-disabled", "false");
  await expect(status).toBeFocused();

  expect(await storedTasks(page)).toMatchObject([
    { title: "Build the responsive homepage", status: "Done", skills: [{ name: "Frontend" }], assignee: { name: "Carol" } },
  ]);
});
