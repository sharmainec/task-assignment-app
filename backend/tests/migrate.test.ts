import { copyFile, mkdtemp, readdir, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MigrationError, defaultMigrationsDir, migrate } from "../src/db/migrate.js";
import { createTestDatabase, type TestDatabase } from "./helpers/testDatabase.js";

let testDatabase: TestDatabase;
let db: pg.Client;
let dir: string;
const extraClients: pg.Client[] = [];

async function writeMigration(name: string, sql: string): Promise<void> {
  await writeFile(join(dir, name), sql);
}

async function recorded(): Promise<string[]> {
  return (await db.query<{ name: string }>("SELECT name FROM schema_migrations ORDER BY name")).rows.map((row) => row.name);
}

async function tableExists(name: string): Promise<boolean> {
  return (await db.query<{ found: string | null }>("SELECT to_regclass($1) AS found", [name])).rows[0]!.found !== null;
}

beforeEach(async () => {
  testDatabase = await createTestDatabase("migrate_test");
  db = await testDatabase.connect();
  dir = await mkdtemp(join(tmpdir(), "migrations-"));
}, 30_000);

afterEach(async () => {
  await Promise.all([db, ...extraClients.splice(0)].map((client) => client.end()));
  await testDatabase.drop();
  await rm(dir, { recursive: true, force: true });
}, 30_000);

describe("migrate", () => {
  it("applies the project's migrations to an empty database, then finds nothing left to do", async () => {
    const applied = await migrate(db, defaultMigrationsDir);

    expect(applied[0]).toBe("001_create_core_schema.sql");
    expect(await recorded()).toEqual(applied);
    expect(await migrate(db, defaultMigrationsDir)).toEqual([]);
  });

  it("applies pending migrations in file name order and only new ones on later runs", async () => {
    await writeMigration("002_second.sql", "CREATE TABLE second (id INT REFERENCES first (id));");
    await writeMigration("001_first.sql", "CREATE TABLE first (id INT PRIMARY KEY);");

    expect(await migrate(db, dir)).toEqual(["001_first.sql", "002_second.sql"]);

    await writeMigration("003_third.sql", "CREATE TABLE third (id INT);");
    expect(await migrate(db, dir)).toEqual(["003_third.sql"]);
    expect(await recorded()).toEqual(["001_first.sql", "002_second.sql", "003_third.sql"]);
  });

  it("rolls back a failing migration completely and keeps the ones before it", async () => {
    await writeMigration("001_first.sql", "CREATE TABLE first (id INT);");
    await writeMigration("002_broken.sql", "CREATE TABLE half_done (id INT); SELECT * FROM no_such_table;");
    await writeMigration("003_never_reached.sql", "CREATE TABLE never_reached (id INT);");

    await expect(migrate(db, dir)).rejects.toThrow(/Migration 002_broken\.sql failed: .*no_such_table/);

    expect(await recorded()).toEqual(["001_first.sql"]);
    expect(await tableExists("first")).toBe(true);
    expect(await tableExists("half_done")).toBe(false);
    expect(await tableExists("never_reached")).toBe(false);
  });

  it("refuses to run when an applied migration has been edited", async () => {
    await writeMigration("001_first.sql", "CREATE TABLE first (id INT);");
    await migrate(db, dir);
    await writeMigration("001_first.sql", "CREATE TABLE first (id BIGINT);");
    await writeMigration("002_second.sql", "CREATE TABLE second (id INT);");

    await expect(migrate(db, dir)).rejects.toThrow(new MigrationError("Applied migration 001_first.sql has been edited; add a new migration instead"));
    expect(await tableExists("second")).toBe(false);
  });

  it("refuses to run when an applied migration file is missing", async () => {
    await writeMigration("001_first.sql", "CREATE TABLE first (id INT);");
    await migrate(db, dir);
    await unlink(join(dir, "001_first.sql"));

    await expect(migrate(db, dir)).rejects.toThrow(/Applied migration 001_first\.sql is missing/);
  });

  it("refuses a new migration numbered before one already applied", async () => {
    await writeMigration("002_second.sql", "CREATE TABLE second (id INT);");
    await migrate(db, dir);
    await writeMigration("001_late.sql", "CREATE TABLE late (id INT);");

    await expect(migrate(db, dir)).rejects.toThrow(/001_late\.sql sorts before already applied 002_second\.sql/);
    expect(await tableExists("late")).toBe(false);
  });

  it.each([
    ["a badly named file", ["1_first.sql"], /must look like 001_lowercase_words\.sql/],
    ["two files with the same number", ["001_first.sql", "001_other.sql"], /More than one migration is numbered 001/],
  ])("refuses %s before touching the database", async (_label, files, message) => {
    for (const file of files) await writeMigration(file, "CREATE TABLE should_not_exist (id INT);");

    await expect(migrate(db, dir)).rejects.toThrow(message);
    expect(await tableExists("schema_migrations")).toBe(false);
  });

  it("adds subtasks to a database already at migration 004 and keeps its tasks as root tasks", async () => {
    const earlier = (await readdir(defaultMigrationsDir)).filter((file) => file < "005");
    for (const file of earlier) await copyFile(join(defaultMigrationsDir, file), join(dir, file));
    await migrate(db, dir);
    await db.query(`
      INSERT INTO tasks (title, status, assignee_id)
      VALUES ('Old open task', 'To-do', NULL),
             ('Old finished task', 'Done', (SELECT id FROM developers WHERE name = 'Carol'))
    `);
    await db.query(
      "INSERT INTO task_skills (task_id, skill_id) SELECT t.id, s.id FROM tasks t, skills s WHERE t.title = 'Old finished task' AND s.name = 'Backend'",
    );
    const before = (await db.query<{ id: number }>("SELECT id, title, status, assignee_id, created_at, updated_at FROM tasks ORDER BY id")).rows;

    await copyFile(join(defaultMigrationsDir, "005_add_subtasks.sql"), join(dir, "005_add_subtasks.sql"));
    expect(await migrate(db, dir)).toEqual(["005_add_subtasks.sql"]);

    const after = await db.query<{ parent_id: number | null }>(
      "SELECT id, title, status, assignee_id, created_at, updated_at, parent_id FROM tasks ORDER BY id",
    );
    expect(after.rows).toEqual(before.map((row) => ({ ...row, parent_id: null })));
    expect((await db.query("SELECT 1 FROM task_skills")).rows).toHaveLength(1);
    const oldDone = before[1]!.id;
    await db.query("INSERT INTO tasks (title, parent_id, status) VALUES ('Finished later', $1, 'Done')", [oldDone]);
    await expect(db.query("INSERT INTO tasks (title, parent_id) VALUES ('Too late', $1)", [oldDone])).rejects.toMatchObject({
      code: "23514",
      constraint: "subtask_reopen_requires_parent_not_done",
    });
  });

  it("adds skill sources and descriptions to a database already at migration 005, keeping its tasks and skills", async () => {
    const earlier = (await readdir(defaultMigrationsDir)).filter((file) => file < "006");
    for (const file of earlier) await copyFile(join(defaultMigrationsDir, file), join(dir, file));
    await migrate(db, dir);
    await db.query(`
      INSERT INTO tasks (title) VALUES ('Old task with a skill'), ('Old task without skills');
      INSERT INTO task_skills (task_id, skill_id)
      SELECT t.id, s.id FROM tasks t, skills s WHERE t.title = 'Old task with a skill' AND s.name = 'Frontend';
      INSERT INTO skills (name) VALUES ('Design');
    `);
    const tasksBefore = (await db.query("SELECT id, title, status, assignee_id, parent_id, created_at, updated_at FROM tasks ORDER BY id")).rows;
    const skillsBefore = (await db.query<{ id: number; name: string }>("SELECT id, name FROM skills ORDER BY id")).rows;

    expect(await migrate(db, defaultMigrationsDir)).toEqual(["006_add_skill_source_and_descriptions.sql"]);

    const tasksAfter = await db.query(
      "SELECT id, title, status, assignee_id, parent_id, created_at, updated_at, skill_source FROM tasks ORDER BY id",
    );
    expect(tasksAfter.rows).toEqual(tasksBefore.map((row) => ({ ...row, skill_source: "user" })));
    expect((await db.query("SELECT 1 FROM task_skills")).rows).toHaveLength(1);
    const skillsAfter = await db.query<{ id: number; name: string; described: boolean }>(
      "SELECT id, name, description IS NOT NULL AS described FROM skills ORDER BY id",
    );
    expect(skillsAfter.rows).toEqual(skillsBefore.map((row) => ({ ...row, described: row.name !== "Design" })));
  });

  it("applies each migration once when two runners start at the same time", async () => {
    await writeMigration("001_first.sql", "CREATE TABLE first (id INT); SELECT pg_sleep(0.2);");
    await writeMigration("002_second.sql", "CREATE TABLE second (id INT);");
    const other = await testDatabase.connect();
    extraClients.push(other);

    const results = await Promise.all([migrate(db, dir), migrate(other, dir)]);

    expect(results.flat().sort()).toEqual(["001_first.sql", "002_second.sql"]);
    expect(await recorded()).toEqual(["001_first.sql", "002_second.sql"]);
  });
});
