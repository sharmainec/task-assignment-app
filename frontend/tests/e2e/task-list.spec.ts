import AxeBuilder from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { resetTasks } from "./database.ts";

type Named = { id: number; name: string };

async function idsByName(request: APIRequestContext, path: string): Promise<Map<string, number>> {
  const response = await request.get(path);
  expect(response.ok()).toBe(true);
  const items = (await response.json()) as Named[];
  return new Map(items.map((item) => [item.name, item.id]));
}

async function createTask(request: APIRequestContext, title: string, skillIds: number[]): Promise<number> {
  const response = await request.post("/api/tasks", { data: { title, skillIds } });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: number }).id;
}

const titles = {
  homepage:
    "As a visitor, I want to see a responsive homepage so that I can easily navigate on both desktop and mobile devices.",
  audit:
    "As a system administrator, I want audit logs of all data access and modifications so that I can ensure compliance with data protection regulations and investigate any security incidents.",
  profile:
    "As a logged-in user, I want to update my profile information and upload a profile picture so that my account details are accurate and personalized.",
};

async function seedWireframeTasks(request: APIRequestContext): Promise<void> {
  const skills = await idsByName(request, "/api/skills");
  const developers = await idsByName(request, "/api/developers");
  const frontend = skills.get("Frontend")!;
  const backend = skills.get("Backend")!;

  const homepage = await createTask(request, titles.homepage, [frontend]);
  await createTask(request, titles.audit, [backend]);
  await createTask(request, titles.profile, [frontend, backend]);

  const assigned = await request.patch(`/api/tasks/${homepage}`, {
    data: { assigneeId: developers.get("Alice"), status: "In Progress" },
  });
  expect(assigned.status()).toBe(200);
}

function row(page: Page, title: string) {
  return page.getByRole("row").filter({ has: page.getByRole("cell", { name: title, exact: true }) });
}

test.beforeEach(async () => {
  await resetTasks();
});

test("shows the empty state when the database has no tasks", async ({ page }) => {
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "No tasks yet" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Create the first task" })).toBeVisible();
});

test("lists the tasks stored in the database with their skills, status and assignee", async ({ page, request }) => {
  await seedWireframeTasks(request);

  await page.goto("/");

  await expect(page.getByText("3 tasks")).toBeVisible();
  const homepage = row(page, titles.homepage);
  await expect(homepage.getByRole("listitem")).toHaveText(["Frontend"]);
  await expect(homepage.getByText("In Progress")).toBeVisible();
  await expect(homepage.getByText("Alice")).toBeVisible();

  const audit = row(page, titles.audit);
  await expect(audit.getByRole("listitem")).toHaveText(["Backend"]);
  await expect(audit.getByText("To-do")).toBeVisible();
  await expect(audit.getByText("Unassigned")).toBeVisible();

  await expect(row(page, titles.profile).getByRole("listitem")).toHaveText(["Backend", "Frontend"]);

  await page.reload();
  await expect(row(page, titles.homepage).getByText("Alice")).toBeVisible();
});

for (const viewport of [
  { name: "desktop", width: 1280, height: 800 },
  { name: "phone", width: 375, height: 812 },
]) {
  test(`the task list has no serious accessibility violations on ${viewport.name}`, async ({ page, request }) => {
    await seedWireframeTasks(request);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto("/");
    await expect(page.getByText("3 tasks")).toBeVisible();

    const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
    const serious = results.violations.filter((violation) => violation.impact === "serious" || violation.impact === "critical");

    expect(serious.map((violation) => `${violation.id}: ${violation.help}`)).toEqual([]);
  });
}

for (const width of [320, 375]) {
  test(`the task list shows each task as a card on a ${width}px wide screen`, async ({ page, request }) => {
    await seedWireframeTasks(request);
    await page.setViewportSize({ width, height: 800 });
    await page.goto("/");

    const cells = await row(page, titles.homepage).getByRole("cell").all();
    expect(cells).toHaveLength(4);
    const boxes = [];
    for (const cell of cells) {
      await expect(cell).toBeVisible();
      const box = await cell.boundingBox();
      if (!box) throw new Error("A cell has no layout box");
      boxes.push(box);
    }
    const [title, ...fields] = boxes;
    expect(title!.width).toBeGreaterThan(width * 0.75);
    for (const field of fields) {
      expect(field.y).toBeGreaterThanOrEqual(title!.y + title!.height);
      expect(field.x + field.width).toBeLessThanOrEqual(width);
    }
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBe(0);
  });
}
