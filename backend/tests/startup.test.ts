import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDatabase, type TestDatabase } from "./helpers/testDatabase.js";

const backendDir = fileURLToPath(new URL("..", import.meta.url));

type Run = { code: number | null; stdout: string; stderr: string };

function run(script: string, env: Record<string, string>): Promise<Run> {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ["--import", "tsx", script],
      { cwd: backendDir, env: { PATH: process.env.PATH ?? "", ...env }, timeout: 20_000 },
      (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === "number" ? error.code : null) : 0, stdout, stderr }),
    );
  });
}

const stackTraceLine = /^\s+at /m;

let testDatabase: TestDatabase;

beforeAll(async () => {
  testDatabase = await createTestDatabase("startup_test");
});

afterAll(async () => {
  await testDatabase.drop();
});

describe("the migration command", () => {
  it("applies every migration to an empty database", async () => {
    const result = await run("src/db/migrateCli.ts", { DATABASE_URL: testDatabase.url });

    expect(result.code).toBe(0);
    expect(result.stdout).toMatch(/^Applied 001_create_core_schema\.sql, .*006_add_skill_source_and_descriptions\.sql$/m);
  });

  it("names the missing setting in one message, without a stack trace", async () => {
    const result = await run("src/db/migrateCli.ts", {});

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("DATABASE_URL is not set");
    expect(result.stderr).not.toMatch(stackTraceLine);
  });

  it("reports a wrong database password in one message, without a stack trace", async () => {
    const url = new URL(testDatabase.url);
    url.password = "wrong-password";

    const result = await run("src/db/migrateCli.ts", { DATABASE_URL: url.toString() });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("password authentication failed");
    expect(result.stderr).not.toMatch(stackTraceLine);
  });
});

describe("the server", () => {
  it("names an invalid setting in one message, without a stack trace, and exits", async () => {
    const result = await run("src/server.ts", { DATABASE_URL: testDatabase.url, LLM_TIMEOUT_MS: "abc" });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("LLM_TIMEOUT_MS");
    expect(result.stderr).not.toMatch(stackTraceLine);
  });
});
