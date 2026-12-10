import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { resetData } from "./database.ts";
import { idsByName, row } from "./helpers.ts";

type Draft = { title: string; skillIds?: number[]; subtasks?: Draft[] };
type StoredTree = { id: number; title: string; status: string; parentId: number | null; skills: { name: string }[]; subtasks: StoredTree[] };

async function createTree(request: APIRequestContext, draft: Draft): Promise<StoredTree> {
  const response = await request.post("/api/tasks", { data: draft });
  expect(response.status()).toBe(201);
  return (await response.json()) as StoredTree;
}

function outline(tree: StoredTree): unknown {
  return { title: tree.title, status: tree.status, skills: tree.skills.map((skill) => skill.name), subtasks: tree.subtasks.map(outline) };
}

function subtaskRow(page: Page, title: string, parent: string) {
  const name = new RegExp(`^${title}\\s*, subtask of ${parent}$`);
  return page.getByRole("row").filter({ has: page.getByRole("cell", { name }) });
}

function titleCells(page: Page) {
  return page.getByRole("table", { name: "Tasks" }).getByRole("row").locator("td:first-child");
}

function box(page: Page, name: string) {
  return page.getByRole("group", { name, exact: true });
}

function titleIn(page: Page, name: string) {
  return box(page, name).getByRole("textbox", { name: "Title" }).first();
}

async function addSubtaskTo(page: Page, name: string): Promise<void> {
  await page.getByRole("button", { name: `Add Subtask to ${name}`, exact: true }).click();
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

test("creates a task with nested subtasks in the form, stores the tree, and lists it under its parents after a reload", async ({ page }) => {
  await page.goto("/tasks/new");
  await expect(page.getByRole("heading", { level: 1, name: "Create Task(s)" })).toBeVisible();

  await titleIn(page, "Task 1").fill("Launch the profile page");
  await box(page, "Task 1").getByRole("checkbox", { name: "Frontend" }).first().check();
  await addSubtaskTo(page, "Task 1");
  await expect(titleIn(page, "Subtask 1.1")).toBeFocused();
  await page.keyboard.type("Design the form");
  await addSubtaskTo(page, "Task 1");
  await titleIn(page, "Subtask 1.2").fill("Build the API");
  await box(page, "Subtask 1.2").getByRole("checkbox", { name: "Backend" }).first().check();
  await addSubtaskTo(page, "Subtask 1.2");
  await titleIn(page, "Subtask 1.2.1").fill("Write the query");
  await box(page, "Subtask 1.2.1").getByRole("checkbox", { name: "Backend" }).check();
  await page.getByRole("button", { name: "Save" }).click();

  await expect(page).toHaveURL("/");
  await expect(page.getByRole("status").filter({ hasText: "Task created" })).toHaveText(
    "Task created: Launch the profile page, with 3 subtasks",
  );
  const expectedTitles = [
    "Launch the profile page",
    "Design the form, subtask of Launch the profile page",
    "Build the API, subtask of Launch the profile page",
    "Write the query, subtask of Build the API",
  ];
  await expect(titleCells(page)).toHaveText(expectedTitles);

  await page.reload();
  await expect(titleCells(page)).toHaveText(expectedTitles);

  const list = (await (await page.request.get("/api/tasks")).json()) as StoredTree[];
  const root = list.find((each) => each.parentId === null)!;
  const tree = (await (await page.request.get(`/api/tasks/${root.id}`)).json()) as StoredTree;
  expect(outline(tree)).toEqual({
    title: "Launch the profile page",
    status: "To-do",
    skills: ["Frontend"],
    subtasks: [
      { title: "Design the form", status: "To-do", skills: ["Frontend"], subtasks: [] },
      {
        title: "Build the API",
        status: "To-do",
        skills: ["Backend"],
        subtasks: [{ title: "Write the query", status: "To-do", skills: ["Backend"], subtasks: [] }],
      },
    ],
  });
});

test("offers each subtask only the developers qualified for its own skills, and keeps the assignment", async ({ page }) => {
  const skills = await idsByName(page.request, "/api/skills");
  await createTree(page.request, {
    title: "Launch the profile page",
    skillIds: [skills.get("Frontend")!],
    subtasks: [{ title: "Build the API", skillIds: [skills.get("Backend")!] }],
  });
  await page.goto("/");

  const parent = row(page, "Launch the profile page").getByRole("combobox", { name: "Assignee" });
  const subtask = subtaskRow(page, "Build the API", "Launch the profile page").getByRole("combobox", { name: "Assignee" });
  await expect(parent.getByRole("option")).toHaveText(["Unassigned", "Alice", "Carol"]);
  await expect(subtask.getByRole("option")).toHaveText(["Unassigned", "Bob", "Carol", "Dave"]);

  await subtask.selectOption("Bob");
  await expect(subtask).toHaveAttribute("aria-disabled", "false");
  await page.reload();
  await expect(subtaskRow(page, "Build the API", "Launch the profile page").getByRole("combobox", { name: "Assignee" })).toHaveValue(
    String((await idsByName(page.request, "/api/developers")).get("Bob")),
  );
  await expect(row(page, "Launch the profile page").getByRole("combobox", { name: "Assignee" })).toHaveValue("");
});

test("refuses Done until every subtask is Done, completes the tree from the bottom up, and refuses to reopen under a Done parent", async ({
  page,
}) => {
  await createTree(page.request, {
    title: "Launch the profile page",
    subtasks: [{ title: "Build the API", subtasks: [{ title: "Write the query" }] }],
  });
  await page.goto("/");
  const rows = {
    root: row(page, "Launch the profile page"),
    child: subtaskRow(page, "Build the API", "Launch the profile page"),
    grandchild: subtaskRow(page, "Write the query", "Build the API"),
  };
  type Level = keyof typeof rows;
  const status = (level: Level) => rows[level].getByRole("combobox", { name: "Status" });
  const alert = (level: Level) => rows[level].getByRole("alert");
  const root: Level = "root";
  const child: Level = "child";
  const grandchild: Level = "grandchild";

  await status(root).selectOption("Done");
  await expect(alert(root)).toHaveText("Finish its unfinished subtask first.");
  await expect(status(root)).toHaveValue("To-do");

  await status(child).selectOption("Done");
  await expect(alert(child)).toHaveText("Finish its unfinished subtask first.");
  await expect(status(child)).toHaveValue("To-do");

  for (const title of [grandchild, child, root]) {
    await status(title).selectOption("Done");
    await expect(status(title)).toHaveAttribute("aria-disabled", "false");
    await expect(status(title)).toHaveValue("Done");
  }
  await expect(page.getByRole("alert")).toHaveCount(0);

  await page.reload();
  for (const title of [root, child, grandchild]) await expect(status(title)).toHaveValue("Done");

  await status(child).selectOption("In Progress");
  await expect(alert(child)).toHaveText("Its parent task is Done. Reopen the parent first.");
  await expect(status(child)).toHaveValue("Done");

  await status(root).selectOption("In Progress");
  await expect(status(root)).toHaveAttribute("aria-disabled", "false");
  await status(child).selectOption("In Progress");
  await expect(status(child)).toHaveAttribute("aria-disabled", "false");
  await page.reload();
  await expect(status(root)).toHaveValue("In Progress");
  await expect(status(child)).toHaveValue("In Progress");
  await expect(status(grandchild)).toHaveValue("Done");
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 320, height: 800 },
]) {
  test(`a form with nested subtasks has no serious accessibility violations and no sideways scrolling on ${viewport.name}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/tasks/new");
    await expect(page.getByRole("checkbox", { name: "Frontend" })).toBeVisible();

    let name = "Task 1";
    for (const number of ["1.1", "1.1.1", "1.1.1.1", "1.1.1.1.1"]) {
      await addSubtaskTo(page, name);
      name = `Subtask ${number}`;
    }
    await page.getByRole("button", { name: "Save" }).click();
    await expect(titleIn(page, name)).toHaveAttribute("aria-invalid", "true");

    expect(await seriousViolations(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const form = await page.locator("form").boundingBox();
    const deepest = await titleIn(page, name).boundingBox();
    expect(deepest!.x + deepest!.width).toBeLessThanOrEqual(form!.x + form!.width);
  });
}
