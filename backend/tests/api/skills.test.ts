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

beforeAll(async () => {
  testDatabase = await createTestDatabase("api_skills_test");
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

describe("GET /api/skills", () => {
  it("lists every skill sorted by name, not by id", async () => {
    const { rows } = await pool.query<{ id: number }>("INSERT INTO skills (name) VALUES ('Data') RETURNING id");
    const data = rows[0]!.id;
    try {
      const response = await request(app).get("/api/skills");

      expect(response.status).toBe(200);
      expect(response.body).toEqual([
        { id: ids["Backend"], name: "Backend" },
        { id: data, name: "Data" },
        { id: ids["Frontend"], name: "Frontend" },
      ]);
    } finally {
      await pool.query("DELETE FROM skills WHERE id = $1", [data]);
    }
  });
});

describe("GET /api/skills/:id", () => {
  it("returns the skill with the developers who have it, sorted by name", async () => {
    const response = await request(app).get(`/api/skills/${ids["Frontend"]}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: ids["Frontend"],
      name: "Frontend",
      developers: [
        { id: ids["Alice"], name: "Alice" },
        { id: ids["Carol"], name: "Carol" },
      ],
    });
  });

  it("returns an empty developer list for a skill nobody has", async () => {
    const { rows } = await pool.query<{ id: number }>("INSERT INTO skills (name) VALUES ('DevOps') RETURNING id");
    const devops = rows[0]!.id;
    try {
      const response = await request(app).get(`/api/skills/${devops}`);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ id: devops, name: "DevOps", developers: [] });
    } finally {
      await pool.query("DELETE FROM skills WHERE id = $1", [devops]);
    }
  });

  it("returns NOT_FOUND for a skill that does not exist", async () => {
    const response = await request(app).get("/api/skills/2147483647");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: { code: "NOT_FOUND", message: "Skill 2147483647 does not exist" } });
  });

  it.each(["0", "-1", "abc", "1.5", "01", "2147483648"])("returns VALIDATION_ERROR for the id %s", async (id) => {
    const response = await request(app).get(`/api/skills/${id}`);

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
    expect(response.body.error.details.issues[0].path).toBe("id");
  });
});
