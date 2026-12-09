import { expect, type APIRequestContext, type Page } from "@playwright/test";

type Named = { id: number; name: string };

export async function idsByName(request: APIRequestContext, path: string): Promise<Map<string, number>> {
  const response = await request.get(path);
  expect(response.ok()).toBe(true);
  const items = (await response.json()) as Named[];
  return new Map(items.map((item) => [item.name, item.id]));
}

export async function createTask(request: APIRequestContext, title: string, skillIds: number[]): Promise<number> {
  const response = await request.post("/api/tasks", { data: { title, skillIds } });
  expect(response.status()).toBe(201);
  return ((await response.json()) as { id: number }).id;
}

export function row(page: Page, title: string) {
  return page.getByRole("row").filter({ has: page.getByRole("cell", { name: title, exact: true }) });
}
