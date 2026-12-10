import { readFile } from "node:fs/promises";
import type pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { createTestDatabase, type TestDatabase } from "./helpers/testDatabase.js";

const seedSql = await readFile(new URL("../migrations/002_seed_developers_and_skills.sql", import.meta.url), "utf8");

const expectedSkillsByDeveloper = [
  { name: "Alice", skills: ["Frontend"] },
  { name: "Bob", skills: ["Backend"] },
  { name: "Carol", skills: ["Backend", "Frontend"] },
  { name: "Dave", skills: ["Backend"] },
];

let testDatabase: TestDatabase;
let db: pg.Client;

async function count(table: string): Promise<number> {
  return Number((await db.query<{ count: string }>(`SELECT count(*) FROM ${table}`)).rows[0]!.count);
}

async function skillsByDeveloper(): Promise<{ name: string; skills: string[] }[]> {
  const result = await db.query<{ name: string; skills: string[] }>(
    `SELECT d.name, array_agg(s.name ORDER BY s.name) AS skills
     FROM developers d
     JOIN developer_skills ds ON ds.developer_id = d.id
     JOIN skills s ON s.id = ds.skill_id
     GROUP BY d.name
     ORDER BY d.name`,
  );
  return result.rows;
}

beforeAll(async () => {
  testDatabase = await createTestDatabase("seed_test");
  db = await testDatabase.connect();
  await migrate(db);
}, 30_000);

afterAll(async () => {
  await db?.end();
  await testDatabase?.drop();
}, 30_000);

beforeEach(async () => {
  await db.query("BEGIN");
});

afterEach(async () => {
  await db.query("ROLLBACK");
});

describe("seed migration", () => {
  it("creates the brief's skills and developers with their skill links", async () => {
    const skills = await db.query<{ name: string }>("SELECT name FROM skills ORDER BY name");
    expect(skills.rows.map((row) => row.name)).toEqual(["Backend", "Frontend"]);
    expect(await skillsByDeveloper()).toEqual(expectedSkillsByDeveloper);
    expect(await count("developer_skills")).toBe(5);
  });

  it("describes each seeded skill for skill identification", async () => {
    const { rows } = await db.query<{ name: string; description: string | null }>("SELECT name, description FROM skills ORDER BY name");
    expect(rows).toEqual([
      { name: "Backend", description: expect.stringMatching(/^Server work: APIs, databases/) },
      { name: "Frontend", description: expect.stringMatching(/^User interface work in the browser/) },
    ]);
  });

  it("leaves tasks empty", async () => {
    expect(await count("tasks")).toBe(0);
    expect(await count("task_skills")).toBe(0);
  });

  it("can run again without errors or duplicate rows", async () => {
    await db.query(seedSql);

    expect(await count("skills")).toBe(2);
    expect(await count("developers")).toBe(4);
    expect(await count("developer_skills")).toBe(5);
    expect(await skillsByDeveloper()).toEqual(expectedSkillsByDeveloper);
  });

  it("keeps rows that already exist and fills in only what is missing", async () => {
    await db.query("TRUNCATE skills, developers RESTART IDENTITY CASCADE");
    const { id: backendId } = (await db.query<{ id: number }>("INSERT INTO skills (name) VALUES ('Backend') RETURNING id"))
      .rows[0]!;
    const { id: carolId } = (await db.query<{ id: number }>("INSERT INTO developers (name) VALUES ('Carol') RETURNING id"))
      .rows[0]!;
    await db.query("INSERT INTO developer_skills (developer_id, skill_id) VALUES ($1, $2)", [carolId, backendId]);

    await db.query(seedSql);

    const ids = await db.query<{ skill_id: number; carol_id: number }>(
      "SELECT (SELECT id FROM skills WHERE name = 'Backend') AS skill_id, (SELECT id FROM developers WHERE name = 'Carol') AS carol_id",
    );
    expect(ids.rows[0]).toEqual({ skill_id: backendId, carol_id: carolId });
    expect(await skillsByDeveloper()).toEqual(expectedSkillsByDeveloper);
  });
});
