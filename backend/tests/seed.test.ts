import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://taskapp:taskapp@localhost:5432/postgres";
const migration = (file: string) => readFile(new URL(`../migrations/${file}`, import.meta.url), "utf8");
const schemaSql = await migration("001_create_core_schema.sql");
const seedSql = await migration("002_seed_developers_and_skills.sql");
const databaseName = `seed_test_${randomBytes(6).toString("hex")}`;

const expectedSkillsByDeveloper = [
  { name: "Alice", skills: ["Frontend"] },
  { name: "Bob", skills: ["Backend"] },
  { name: "Carol", skills: ["Backend", "Frontend"] },
  { name: "Dave", skills: ["Backend"] },
];

function urlForDatabase(name: string): string {
  const url = new URL(adminUrl);
  url.pathname = `/${name}`;
  return url.toString();
}

async function withAdmin<T>(work: (admin: pg.Client) => Promise<T>): Promise<T> {
  const admin = new pg.Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    return await work(admin);
  } finally {
    await admin.end();
  }
}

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
  await withAdmin((admin) => admin.query(`CREATE DATABASE "${databaseName}"`));
  db = new pg.Client({ connectionString: urlForDatabase(databaseName) });
  await db.connect();
  const { current_database } = (await db.query<{ current_database: string }>("SELECT current_database()")).rows[0]!;
  if (current_database !== databaseName) throw new Error(`Refusing to run: connected to ${current_database}`);
  await db.query(schemaSql);
}, 30_000);

afterAll(async () => {
  await db?.end();
  await withAdmin((admin) => admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`));
}, 30_000);

beforeEach(async () => {
  await db.query("BEGIN");
});

afterEach(async () => {
  await db.query("ROLLBACK");
});

describe("seed migration", () => {
  it("creates the brief's skills and developers with their skill links", async () => {
    await db.query(seedSql);

    const skills = await db.query<{ name: string }>("SELECT name FROM skills ORDER BY name");
    expect(skills.rows.map((row) => row.name)).toEqual(["Backend", "Frontend"]);
    expect(await skillsByDeveloper()).toEqual(expectedSkillsByDeveloper);
    expect(await count("developer_skills")).toBe(5);
  });

  it("leaves tasks empty", async () => {
    await db.query(seedSql);

    expect(await count("tasks")).toBe(0);
    expect(await count("task_skills")).toBe(0);
  });

  it("can run twice without errors or duplicate rows", async () => {
    await db.query(seedSql);
    await db.query(seedSql);

    expect(await count("skills")).toBe(2);
    expect(await count("developers")).toBe(4);
    expect(await count("developer_skills")).toBe(5);
    expect(await skillsByDeveloper()).toEqual(expectedSkillsByDeveloper);
  });

  it("keeps rows that already exist and fills in only what is missing", async () => {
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
