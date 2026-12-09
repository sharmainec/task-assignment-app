import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { removeSkill, resetData } from "./database.ts";
import { createTask, idsByName, row } from "./helpers.ts";

const title = "Build the responsive homepage";

async function createFrontendTask(request: APIRequestContext): Promise<number> {
  const skills = await idsByName(request, "/api/skills");
  return createTask(request, title, [skills.get("Frontend")!]);
}

async function storedTask(request: APIRequestContext, id: number) {
  const response = await request.get(`/api/tasks/${id}`);
  expect(response.ok()).toBe(true);
  return (await response.json()) as { status: string; assignee: { name: string } | null };
}

function controls(page: Page) {
  const task = row(page, title);
  return {
    status: task.getByRole("combobox", { name: "Status" }),
    assignee: task.getByRole("combobox", { name: "Assignee" }),
  };
}

test.beforeEach(async () => {
  await resetData();
});

for (const [required, expected] of [
  [["Frontend"], ["Alice", "Carol"]],
  [["Backend"], ["Bob", "Carol", "Dave"]],
  [["Frontend", "Backend"], ["Carol"]],
] as const) {
  test(`offers only developers with every required skill: ${required.join(" and ")}`, async ({ page, request }) => {
    const skills = await idsByName(request, "/api/skills");
    await createTask(request, title, required.map((name) => skills.get(name)!));
    await page.goto("/");

    await expect(controls(page).assignee.getByRole("option")).toHaveText(["Unassigned", ...expected]);
  });
}

test("a status change and an assignment are saved and survive a reload", async ({ page, request }) => {
  const id = await createFrontendTask(request);
  await page.goto("/");
  const { status, assignee } = controls(page);

  await status.selectOption("In Progress");
  await expect(status).toHaveAttribute("aria-disabled", "false");
  await assignee.selectOption({ label: "Carol" });
  await expect(assignee).toHaveAttribute("aria-disabled", "false");

  expect(await storedTask(request, id)).toMatchObject({ status: "In Progress", assignee: { name: "Carol" } });
  await page.reload();
  await expect(status).toHaveValue("In Progress");
  await expect(assignee.locator("option:checked")).toHaveText("Carol");
});

test("when a developer loses a skill after the page loaded, the API refuses and the list catches up", async ({ page, request }) => {
  const id = await createFrontendTask(request);
  await page.goto("/");
  const { assignee } = controls(page);
  await expect(assignee.getByRole("option")).toHaveText(["Unassigned", "Alice", "Carol"]);

  await removeSkill("Alice", "Frontend");
  await assignee.selectOption({ label: "Alice" });

  await expect(row(page, title).getByRole("alert")).toHaveText("Alice is missing Frontend. Pick someone else.");
  await expect(assignee).toHaveValue("");
  await expect(assignee.getByRole("option")).toHaveText(["Unassigned", "Carol"]);
  expect(await storedTask(request, id)).toMatchObject({ assignee: null });

  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  expect(results.violations.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
});

test("a keyboard user can change a status and keeps focus after it saves", async ({ page, request }) => {
  const id = await createFrontendTask(request);
  await page.goto("/");
  const { status } = controls(page);
  await expect(status).toBeVisible();

  for (let presses = 0; presses < 10; presses += 1) {
    await page.keyboard.press("Tab");
    if (await status.evaluate((element) => element === document.activeElement)) break;
  }
  await expect(status).toBeFocused();

  await page.keyboard.type("In");
  await expect(status).toHaveValue("In Progress");
  await expect(status).toHaveAttribute("aria-disabled", "false");

  await expect(status).toBeFocused();
  expect(await storedTask(request, id)).toMatchObject({ status: "In Progress" });
});
