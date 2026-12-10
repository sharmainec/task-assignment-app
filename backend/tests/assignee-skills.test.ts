import { readFile } from "node:fs/promises";
import pg from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "../src/db/migrate.js";
import { createTestDatabase, type TestDatabase } from "./helpers/testDatabase.js";

const seedSql = await readFile(new URL("../migrations/002_seed_developers_and_skills.sql", import.meta.url), "utf8");
const RULE = "task_assignee_has_required_skills";

let testDatabase: TestDatabase;
let db: pg.Client;
const developers: Record<string, number> = {};
const skills: Record<string, number> = {};

async function idsByName(table: "developers" | "skills"): Promise<Record<string, number>> {
  const { rows } = await db.query<{ id: number; name: string }>(`SELECT id, name FROM ${table}`);
  return Object.fromEntries(rows.map((row) => [row.name, row.id]));
}

async function createTask(
  client: pg.Client,
  title: string,
  options: { skills?: string[]; assignee?: string } = {},
): Promise<number> {
  const { rows } = await client.query<{ id: number }>("INSERT INTO tasks (title) VALUES ($1) RETURNING id", [title]);
  const id = rows[0]!.id;
  for (const skill of options.skills ?? []) {
    await client.query("INSERT INTO task_skills (task_id, skill_id) VALUES ($1, $2)", [id, skills[skill]]);
  }
  if (options.assignee) await assign(client, id, options.assignee);
  return id;
}

function assign(client: pg.Client, taskId: number, developer: string | null): Promise<pg.QueryResult> {
  return client.query("UPDATE tasks SET assignee_id = $2 WHERE id = $1", [taskId, developer && developers[developer]]);
}

function requireSkill(client: pg.Client, taskId: number, skill: string): Promise<pg.QueryResult> {
  return client.query("INSERT INTO task_skills (task_id, skill_id) VALUES ($1, $2)", [taskId, skills[skill]]);
}

function removeSkill(client: pg.Client, developer: string, skill: string): Promise<pg.QueryResult> {
  return client.query("DELETE FROM developer_skills WHERE developer_id = $1 AND skill_id = $2", [
    developers[developer],
    skills[skill],
  ]);
}

async function checkRuleNow(client: pg.Client = db): Promise<void> {
  await client.query(`SET CONSTRAINTS ${RULE} IMMEDIATE`);
  await client.query(`SET CONSTRAINTS ${RULE} DEFERRED`);
}

async function assigneeOf(taskId: number): Promise<string | null> {
  const { rows } = await db.query<{ name: string | null }>(
    "SELECT d.name FROM tasks t LEFT JOIN developers d ON d.id = t.assignee_id WHERE t.id = $1",
    [taskId],
  );
  return rows[0]?.name ?? null;
}

async function taskCount(): Promise<number> {
  return Number((await db.query<{ count: string }>("SELECT count(*) FROM tasks")).rows[0]!.count);
}

function settle(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (error: unknown) => error,
  );
}

function expectRuleError(outcome: unknown, missingSkills: string): void {
  expect(outcome, "expected the change to be rejected").toBeInstanceOf(pg.DatabaseError);
  expect(outcome).toMatchObject({ code: "23514", constraint: RULE, table: "tasks", detail: `missing_skills=${missingSkills}` });
}

async function expectRuleViolation(work: () => Promise<unknown>, missingSkills: string): Promise<void> {
  await db.query("SAVEPOINT rule_violation");
  const outcome = await settle(work().then(() => checkRuleNow()));
  await db.query(outcome ? "ROLLBACK TO SAVEPOINT rule_violation" : "RELEASE SAVEPOINT rule_violation");
  await db.query(`SET CONSTRAINTS ${RULE} DEFERRED`);
  expectRuleError(outcome, missingSkills);
}

beforeAll(async () => {
  testDatabase = await createTestDatabase("assignee_skills_test");
  db = await testDatabase.connect();
  await migrate(db);
  Object.assign(developers, await idsByName("developers"));
  Object.assign(skills, await idsByName("skills"));
}, 30_000);

afterAll(async () => {
  await db?.end();
  await testDatabase?.drop();
}, 30_000);

describe("within one transaction", () => {
  beforeEach(() => db.query("BEGIN"));
  afterEach(() => db.query("ROLLBACK"));

  describe("assigning a task", () => {
    it("allows a developer who has the one skill the task requires", async () => {
      const task = await createTask(db, "Responsive homepage", { skills: ["Frontend"], assignee: "Alice" });
      await checkRuleNow();
      expect(await assigneeOf(task)).toBe("Alice");
    });

    it("allows only a developer with every required skill when a task needs several", async () => {
      const task = await createTask(db, "Profile page with picture upload", { skills: ["Frontend", "Backend"] });
      await checkRuleNow();

      await expectRuleViolation(() => assign(db, task, "Alice"), "Backend");
      await expectRuleViolation(() => assign(db, task, "Bob"), "Frontend");
      await assign(db, task, "Carol");
      await checkRuleNow();

      expect(await assigneeOf(task)).toBe("Carol");
    });

    it("rejects a developer with none of the required skills and keeps the previous assignee", async () => {
      const task = await createTask(db, "Audit logs", { skills: ["Backend"], assignee: "Bob" });
      await checkRuleNow();

      await expectRuleViolation(() => assign(db, task, "Alice"), "Backend");

      expect(await assigneeOf(task)).toBe("Bob");
    });

    it("allows any developer when the task requires no skills", async () => {
      const task = await createTask(db, "Unclassified task");
      for (const name of ["Alice", "Bob", "Carol", "Dave"]) {
        await assign(db, task, name);
        await checkRuleNow();
        expect(await assigneeOf(task)).toBe(name);
      }
    });

    it("always allows unassigning a task", async () => {
      const task = await createTask(db, "Audit logs", { skills: ["Backend"], assignee: "Dave" });
      await assign(db, task, null);
      await checkRuleNow();
      expect(await assigneeOf(task)).toBeNull();
    });

    it("names every missing skill in the error message", async () => {
      const devops = (await db.query<{ id: number }>("INSERT INTO skills (name) VALUES ('DevOps') RETURNING id")).rows[0]!.id;
      const task = await createTask(db, "Deploy pipeline", { skills: ["Backend"] });
      await db.query("INSERT INTO task_skills (task_id, skill_id) VALUES ($1, $2)", [task, devops]);

      await db.query("SAVEPOINT message");
      const error = await settle(assign(db, task, "Alice").then(() => checkRuleNow()));
      await db.query("ROLLBACK TO SAVEPOINT message");

      expect((error as Error).message).toBe(
        `Developer ${developers.Alice} cannot be assigned task ${task}: missing required skill(s) Backend, DevOps`,
      );
    });
  });

  describe("changing skills after a task is assigned", () => {
    it("rejects requiring a skill the current assignee does not have", async () => {
      const task = await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Alice" });
      await checkRuleNow();

      await expectRuleViolation(() => requireSkill(db, task, "Backend"), "Backend");
    });

    it("allows requiring a skill the assignee has, or any skill while the task is unassigned", async () => {
      const carolsTask = await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Carol" });
      const openTask = await createTask(db, "Something", { skills: ["Frontend"] });

      await requireSkill(db, carolsTask, "Backend");
      await requireSkill(db, openTask, "Backend");
      await checkRuleNow();

      const { rows } = await db.query("SELECT 1 FROM task_skills WHERE skill_id = $1", [skills.Backend]);
      expect(rows).toHaveLength(2);
    });

    it("rejects swapping a required skill for one the assignee does not have", async () => {
      const task = await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Alice" });
      await checkRuleNow();

      await expectRuleViolation(
        () => db.query("UPDATE task_skills SET skill_id = $2 WHERE task_id = $1", [task, skills.Backend]),
        "Backend",
      );
    });

    it("allows removing a required skill from an assigned task", async () => {
      const task = await createTask(db, "Profile page", { skills: ["Frontend", "Backend"], assignee: "Carol" });
      await db.query("DELETE FROM task_skills WHERE task_id = $1 AND skill_id = $2", [task, skills.Backend]);
      await checkRuleNow();
      expect(await assigneeOf(task)).toBe("Carol");
    });

    it("rejects removing a developer's skill that one of their assigned tasks requires", async () => {
      await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Carol" });
      await checkRuleNow();

      await expectRuleViolation(() => removeSkill(db, "Carol", "Frontend"), "Frontend");
    });

    it("rejects changing a developer's skill that one of their assigned tasks requires", async () => {
      await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Alice" });
      await checkRuleNow();

      await expectRuleViolation(
        () =>
          db.query("UPDATE developer_skills SET skill_id = $3 WHERE developer_id = $1 AND skill_id = $2", [
            developers.Alice,
            skills.Frontend,
            skills.Backend,
          ]),
        "Frontend",
      );
    });

    it("rejects moving a skill to another developer when an assigned task still requires it", async () => {
      await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Alice" });
      await checkRuleNow();

      await expectRuleViolation(
        () =>
          db.query("UPDATE developer_skills SET developer_id = $2 WHERE developer_id = $1 AND skill_id = $3", [
            developers.Alice,
            developers.Dave,
            skills.Frontend,
          ]),
        "Frontend",
      );
    });

    it("allows changing a developer's skill that none of their assigned tasks requires", async () => {
      await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Carol" });

      await db.query("UPDATE developer_skills SET developer_id = $2 WHERE developer_id = $1 AND skill_id = $3", [
        developers.Carol,
        developers.Alice,
        skills.Backend,
      ]);
      await checkRuleNow();

      const { rows } = await db.query("SELECT 1 FROM developer_skills WHERE developer_id = $1 AND skill_id = $2", [
        developers.Alice,
        skills.Backend,
      ]);
      expect(rows).toHaveLength(1);
    });

    it("allows removing a developer's skill that none of their assigned tasks requires", async () => {
      await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Carol" });
      await createTask(db, "Audit logs", { skills: ["Backend"], assignee: "Bob" });

      await removeSkill(db, "Carol", "Backend");
      await checkRuleNow();

      const { rows } = await db.query("SELECT 1 FROM developer_skills WHERE developer_id = $1", [developers.Carol]);
      expect(rows).toHaveLength(1);
    });

    it("allows deleting a skill that no task requires, removing it from developers", async () => {
      const devops = (await db.query<{ id: number }>("INSERT INTO skills (name) VALUES ('DevOps') RETURNING id")).rows[0]!.id;
      await db.query("INSERT INTO developer_skills (developer_id, skill_id) VALUES ($1, $2)", [developers.Carol, devops]);
      await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Carol" });

      await db.query("DELETE FROM skills WHERE id = $1", [devops]);
      await checkRuleNow();

      const { rows } = await db.query("SELECT 1 FROM developer_skills WHERE skill_id = $1", [devops]);
      expect(rows).toHaveLength(0);
    });

    it("still allows deleting a developer, which unassigns their tasks", async () => {
      const task = await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Alice" });
      await db.query("DELETE FROM developers WHERE id = $1", [developers.Alice]);
      await checkRuleNow();
      expect(await assigneeOf(task)).toBeNull();
    });
  });

  describe("checking at the end of the transaction", () => {
    it("allows a temporary violation that is fixed before the check runs", async () => {
      const task = await createTask(db, "Audit logs", { skills: ["Backend"], assignee: "Alice" });
      await db.query("INSERT INTO developer_skills (developer_id, skill_id) VALUES ($1, $2)", [developers.Alice, skills.Backend]);

      await checkRuleNow();

      expect(await assigneeOf(task)).toBe("Alice");
    });
  });
});

describe("committed transactions", () => {
  let first: pg.Client;
  let second: pg.Client;

  beforeEach(async () => {
    [first, second] = await Promise.all([testDatabase.connect(), testDatabase.connect()]);
  });

  afterEach(async () => {
    await Promise.all([first.end(), second.end()]);
    await db.query("DELETE FROM tasks");
    await db.query("DELETE FROM developer_skills");
    await db.query(seedSql);
  });

  async function backendPid(client: pg.Client): Promise<number> {
    return (await client.query<{ pid: number }>("SELECT pg_backend_pid() AS pid")).rows[0]!.pid;
  }

  async function waitForLockWait(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const { rows } = await db.query("SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'", [pid]);
      if (rows.length) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error(`Backend ${pid} never waited for a lock`);
  }

  it("rejects a violation at commit and saves nothing from that transaction", async () => {
    await first.query("BEGIN");
    await createTask(first, "Audit logs", { skills: ["Backend"], assignee: "Alice" });

    expectRuleError(await settle(first.query("COMMIT")), "Backend");
    expect(await taskCount()).toBe(0);
  });

  it("commits a temporary violation that is fixed before commit", async () => {
    await first.query("BEGIN");
    const task = await createTask(first, "Audit logs", { skills: ["Backend"], assignee: "Alice" });
    await first.query("INSERT INTO developer_skills (developer_id, skill_id) VALUES ($1, $2)", [developers.Alice, skills.Backend]);
    await first.query("COMMIT");

    expect(await assigneeOf(task)).toBe("Alice");
  });

  it("rejects assigning a task to a developer whose required skill is being removed at the same time", async () => {
    const task = await createTask(db, "Homepage", { skills: ["Frontend"] });
    const secondPid = await backendPid(second);

    await first.query("BEGIN");
    await removeSkill(first, "Alice", "Frontend");
    await checkRuleNow(first);
    await second.query("BEGIN");
    const assignment = settle(assign(second, task, "Alice").then(() => checkRuleNow(second)));
    await waitForLockWait(secondPid);
    await first.query("COMMIT");

    expectRuleError(await assignment, "Frontend");
    await second.query("ROLLBACK");
    expect(await assigneeOf(task)).toBeNull();
  });

  it("rejects requiring a new skill on a task while it is being assigned to a developer without it", async () => {
    const task = await createTask(db, "Homepage", { skills: ["Frontend"] });
    const secondPid = await backendPid(second);

    await first.query("BEGIN");
    await assign(first, task, "Alice");
    await checkRuleNow(first);
    await second.query("BEGIN");
    const newRequirement = settle(requireSkill(second, task, "Backend").then(() => checkRuleNow(second)));
    await waitForLockWait(secondPid);
    await first.query("COMMIT");

    expectRuleError(await newRequirement, "Backend");
    await second.query("ROLLBACK");
    expect(await assigneeOf(task)).toBe("Alice");
  });

  it("commits two transactions that assign different tasks to the same developer at the same time", async () => {
    const homepage = await createTask(db, "Homepage", { skills: ["Frontend"] });
    const profile = await createTask(db, "Profile page", { skills: ["Frontend"] });

    await Promise.all([first.query("BEGIN"), second.query("BEGIN")]);
    await assign(first, homepage, "Alice");
    await assign(second, profile, "Alice");
    const commits = await Promise.all([settle(first.query("COMMIT")), settle(second.query("COMMIT"))]);

    expect(commits).toEqual([undefined, undefined]);
    expect([await assigneeOf(homepage), await assigneeOf(profile)]).toEqual(["Alice", "Alice"]);
  });

  it("commits two transactions that add different required skills to the same assigned task at the same time", async () => {
    const task = await createTask(db, "Profile page", { assignee: "Carol" });

    await Promise.all([first.query("BEGIN"), second.query("BEGIN")]);
    await requireSkill(first, task, "Frontend");
    await requireSkill(second, task, "Backend");
    const commits = await Promise.all([settle(first.query("COMMIT")), settle(second.query("COMMIT"))]);

    expect(commits).toEqual([undefined, undefined]);
    const { rows } = await db.query("SELECT 1 FROM task_skills WHERE task_id = $1", [task]);
    expect(rows).toHaveLength(2);
  });

  describe("isolation levels other than READ COMMITTED", () => {
    type Change = (client: pg.Client, task: number) => Promise<pg.QueryResult>;
    const assignAlice: Change = (client, task) => assign(client, task, "Alice");
    const removeAlicesFrontend: Change = (client) => removeSkill(client, "Alice", "Frontend");
    const requireBackend: Change = (client, task) => requireSkill(client, task, "Backend");

    const races: [string, Change, Change][] = [
      ["a skill removal committed before an assignment", removeAlicesFrontend, assignAlice],
      ["an assignment committed before a skill removal", assignAlice, removeAlicesFrontend],
      ["a new requirement committed before an assignment", requireBackend, assignAlice],
      ["an assignment committed before a new requirement", assignAlice, requireBackend],
    ];
    const cases = ["REPEATABLE READ", "SERIALIZABLE"].flatMap((level) =>
      races.map(([race, committed, late]) => ({ level, race, committed, late })),
    );

    async function brokenAssignments(): Promise<number> {
      const { rows } = await db.query<{ count: number }>(
        `SELECT count(*)::int AS count
         FROM tasks t
         JOIN task_skills ts ON ts.task_id = t.id
         WHERE NOT EXISTS (
           SELECT 1 FROM developer_skills ds WHERE ds.developer_id = t.assignee_id AND ds.skill_id = ts.skill_id
         )
         AND t.assignee_id IS NOT NULL`,
      );
      return rows[0]!.count;
    }

    it.each(cases)("rejects $level after $race", async ({ level, committed, late }) => {
      const task = await createTask(db, "Homepage", { skills: ["Frontend"] });

      await first.query(`BEGIN ISOLATION LEVEL ${level}`);
      await first.query("SELECT count(*) FROM tasks, task_skills, developer_skills");
      await committed(second, task);
      const outcome = await settle(late(first, task).then(() => first.query("COMMIT")));
      await first.query("ROLLBACK");

      expect(outcome, "expected the late change to be rejected").toBeInstanceOf(pg.DatabaseError);
      expect(outcome).toMatchObject({ code: "0A000", constraint: RULE, table: "tasks" });
      expect(await brokenAssignments()).toBe(0);
    });

    it("still commits a REPEATABLE READ transaction that only reads tasks or changes a status", async () => {
      const task = await createTask(db, "Homepage", { skills: ["Frontend"], assignee: "Alice" });

      await first.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await first.query("SELECT * FROM tasks WHERE id = $1", [task]);
      await first.query("COMMIT");

      await first.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await first.query("UPDATE tasks SET status = 'In Progress' WHERE id = $1", [task]);
      await first.query("COMMIT");

      const { rows } = await db.query("SELECT status FROM tasks WHERE id = $1", [task]);
      expect(rows[0]).toEqual({ status: "In Progress" });
      expect(await assigneeOf(task)).toBe("Alice");
    });
  });
});
