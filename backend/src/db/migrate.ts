import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type pg from "pg";

export const defaultMigrationsDir = fileURLToPath(new URL("../../migrations", import.meta.url));

const MIGRATION_LOCK_KEY = 7_315_002;
const MIGRATION_FILE = /^\d{3}_[a-z0-9_]+\.sql$/;

export class MigrationError extends Error {}

interface Migration {
  name: string;
  sql: string;
  checksum: string;
}

async function loadMigrations(dir: string): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith(".sql")).sort();
  const migrations: Migration[] = [];
  for (const name of files) {
    if (!MIGRATION_FILE.test(name)) {
      throw new MigrationError(`Migration file name "${name}" must look like 001_lowercase_words.sql`);
    }
    const sql = await readFile(join(dir, name), "utf8");
    migrations.push({ name, sql, checksum: createHash("sha256").update(sql).digest("hex") });
  }
  const prefixes = migrations.map((migration) => migration.name.slice(0, 3));
  const duplicate = prefixes.find((prefix, index) => prefixes.indexOf(prefix) !== index);
  if (duplicate) throw new MigrationError(`More than one migration is numbered ${duplicate}`);
  return migrations;
}

export async function migrate(client: pg.ClientBase, dir: string = defaultMigrationsDir): Promise<string[]> {
  const migrations = await loadMigrations(dir);

  await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name TEXT PRIMARY KEY,
        checksum CHAR(64) NOT NULL,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const { rows: applied } = await client.query<{ name: string; checksum: string }>(
      "SELECT name, checksum FROM schema_migrations ORDER BY name",
    );

    const byName = new Map(migrations.map((migration) => [migration.name, migration]));
    for (const record of applied) {
      const migration = byName.get(record.name);
      if (!migration) throw new MigrationError(`Applied migration ${record.name} is missing from ${dir}`);
      if (migration.checksum !== record.checksum) {
        throw new MigrationError(`Applied migration ${record.name} has been edited; add a new migration instead`);
      }
    }

    const appliedNames = new Set(applied.map((record) => record.name));
    const pending = migrations.filter((migration) => !appliedNames.has(migration.name));
    const lastApplied = applied.at(-1)?.name;
    const outOfOrder = lastApplied && pending.find((migration) => migration.name < lastApplied);
    if (outOfOrder) {
      throw new MigrationError(`Migration ${outOfOrder.name} sorts before already applied ${lastApplied}; renumber it`);
    }

    for (const migration of pending) {
      await client.query("BEGIN");
      try {
        await client.query(migration.sql);
        await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [
          migration.name,
          migration.checksum,
        ]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new MigrationError(`Migration ${migration.name} failed: ${(error as Error).message}`, { cause: error });
      }
    }
    return pending.map((migration) => migration.name);
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
  }
}
