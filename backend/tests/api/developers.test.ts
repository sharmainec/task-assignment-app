import type { Express } from "express";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { migrate } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";
import { createTestDatabase, type TestDatabase } from "../helpers/testDatabase.js";

let testDatabase: TestDatabase;
let pool: pg.Pool;
let app: Express;
let ids: Record<string, number>;

async function idsByName(): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ id: number; name: string }>(
    "SELECT id, name FROM skills UNION ALL SELECT id, name FROM developers",
  );
  return Object.fromEntries(rows.map((row) => [row.name, row.id]));
}

function skill(name: string): { id: number | undefined; name: string } {
  return { id: ids[name], name };
}

beforeAll(async () => {
  testDatabase = await createTestDatabase("api_developers_test");
  const client = await testDatabase.connect();
  await migrate(client);
  await client.end();
  pool = createPool(testDatabase.url);
  app = createApp(pool);
  ids = await idsByName();
}, 30_000);

afterAll(async () => {
  await pool?.end();
  await testDatabase?.drop();
}, 30_000);

describe("GET /api/developers", () => {
  it("lists developers sorted by name, not by id, each with their skills sorted by name", async () => {
    const { rows } = await pool.query<{ id: number }>("INSERT INTO developers (name) VALUES ('Ben') RETURNING id");
    const ben = rows[0]!.id;
    try {
      const response = await request(app).get("/api/developers");

      expect(response.status).toBe(200);
      expect(response.body).toEqual([
        { id: ids["Alice"], name: "Alice", skills: [skill("Frontend")] },
        { id: ben, name: "Ben", skills: [] },
        { id: ids["Bob"], name: "Bob", skills: [skill("Backend")] },
        { id: ids["Carol"], name: "Carol", skills: [skill("Backend"), skill("Frontend")] },
        { id: ids["Dave"], name: "Dave", skills: [skill("Backend")] },
      ]);
    } finally {
      await pool.query("DELETE FROM developers WHERE id = $1", [ben]);
    }
  });
});

describe("GET /api/developers/:id", () => {
  it("returns the developer with their skills and only the tasks assigned to them", async () => {
    const { rows } = await pool.query<{ id: number }>(
      `INSERT INTO tasks (title, status, assignee_id)
       VALUES ('Profile page', 'In Progress', $1), ('Audit logs', 'To-do', $2), ('Homepage', 'To-do', NULL)
       RETURNING id`,
      [ids["Carol"], ids["Bob"]],
    );
    const task = rows[0]!.id;
    try {
      const response = await request(app).get(`/api/developers/${ids["Carol"]}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        id: ids["Carol"],
        name: "Carol",
        skills: [skill("Backend"), skill("Frontend")],
        tasks: [{ id: task, title: "Profile page", status: "In Progress" }],
      });
    } finally {
      await pool.query("DELETE FROM tasks");
    }
  });

  it("returns an empty task list for a developer with no tasks", async () => {
    const response = await request(app).get(`/api/developers/${ids["Dave"]}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: ids["Dave"], name: "Dave", skills: [skill("Backend")], tasks: [] });
  });

  it("returns NOT_FOUND for a developer that does not exist", async () => {
    const response = await request(app).get("/api/developers/2147483647");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: { code: "NOT_FOUND", message: "Developer 2147483647 does not exist" } });
  });

  it("returns VALIDATION_ERROR for an id that is not a positive whole number", async () => {
    const response = await request(app).get("/api/developers/abc");

    expect(response.status).toBe(400);
    expect(response.body.error).toMatchObject({ code: "VALIDATION_ERROR", details: { issues: [{ path: "id" }] } });
  });
});
