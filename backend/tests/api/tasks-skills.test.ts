import type { Express } from "express";
import pg from "pg";
import request from "supertest";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../src/app.js";
import { migrate } from "../../src/db/migrate.js";
import { createPool } from "../../src/db/pool.js";
import { SkillIdentificationError, type Classify, type SkillIdentificationFailure, type SkillOption } from "../../src/llm/skills.js";
import { createTestDatabase, type TestDatabase } from "../helpers/testDatabase.js";

type Call = { titles: string[]; skills: SkillOption[] };

let testDatabase: TestDatabase;
let pool: pg.Pool;
let ids: Record<string, number>;

function classifier(answer: (title: string) => string[]) {
  const calls: Call[] = [];
  const classify: Classify = (titles, skills) => {
    calls.push({ titles, skills });
    return Promise.resolve(titles.map(answer));
  };
  return { classify, calls };
}

function appWith(classify: Classify): Express {
  return createApp(pool, { classify });
}

async function idsByName(): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ id: number; name: string }>(
    "SELECT id, name FROM skills UNION ALL SELECT id, name FROM developers",
  );
  return Object.fromEntries(rows.map((row) => [row.name, row.id]));
}

async function stored(): Promise<{ title: string; skill_source: string; skills: string[] }[]> {
  const { rows } = await pool.query<{ title: string; skill_source: string; skills: string[] }>(
    `SELECT t.title, t.skill_source,
       COALESCE(array_agg(s.name ORDER BY s.name) FILTER (WHERE s.id IS NOT NULL), '{}') AS skills
     FROM tasks t
     LEFT JOIN task_skills ts ON ts.task_id = t.id
     LEFT JOIN skills s ON s.id = ts.skill_id
     GROUP BY t.id
     ORDER BY t.id`,
  );
  return rows;
}

const byKeyword = (title: string): string[] => {
  const skills: string[] = [];
  if (/page|form|button/i.test(title)) skills.push("Frontend");
  if (/API|log|database/i.test(title)) skills.push("Backend");
  return skills;
};

beforeAll(async () => {
  testDatabase = await createTestDatabase("api_tasks_skills_test");
  const client = await testDatabase.connect();
  await migrate(client);
  await client.end();
  pool = createPool(testDatabase.url);
  ids = await idsByName();
}, 30_000);

afterEach(async () => {
  await pool.query("DELETE FROM tasks");
  await pool.query("DELETE FROM skills WHERE name NOT IN ('Frontend', 'Backend')");
});

afterAll(async () => {
  await pool?.end();
  await testDatabase?.drop();
}, 30_000);

describe("POST /api/tasks keeps the skills a user chose", () => {
  it("saves chosen skills as chosen by the user and never asks the LLM", async () => {
    const { classify, calls } = classifier(byKeyword);

    const response = await request(appWith(classify))
      .post("/api/tasks")
      .send({ title: "Build the login page", skillIds: [ids["Backend"]] });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ skills: [{ id: ids["Backend"], name: "Backend" }], skillSource: "user" });
    expect(calls).toEqual([]);
    expect(await stored()).toEqual([{ title: "Build the login page", skill_source: "user", skills: ["Backend"] }]);
  });

  it("refuses an unknown chosen skill before asking the LLM, and saves nothing", async () => {
    const { classify, calls } = classifier(byKeyword);

    const response = await request(appWith(classify))
      .post("/api/tasks")
      .send({ title: "Root", skillIds: [ids["Frontend"]], subtasks: [{ title: "Needs skills" }, { title: "Bad", skillIds: [999] }] });

    expect(response.status).toBe(422);
    expect(response.body).toEqual({ error: { code: "UNKNOWN_SKILL", message: "Skill 999 does not exist", details: { skillIds: [999] } } });
    expect(calls).toEqual([]);
    expect(await stored()).toEqual([]);
  });
});

describe("POST /api/tasks identifies skills for tasks without any", () => {
  it("asks the LLM with the title and every skill with its description, and saves the answer", async () => {
    const { classify, calls } = classifier(() => ["Frontend", "Backend"]);

    const response = await request(appWith(classify))
      .post("/api/tasks")
      .send({ title: "As a logged-in user, I want to upload a profile picture" });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      skills: [
        { id: ids["Backend"], name: "Backend" },
        { id: ids["Frontend"], name: "Frontend" },
      ],
      skillSource: "llm",
    });
    expect(calls).toEqual([
      {
        titles: ["As a logged-in user, I want to upload a profile picture"],
        skills: [
          { id: ids["Backend"], name: "Backend", description: expect.stringMatching(/^Server work/) },
          { id: ids["Frontend"], name: "Frontend", description: expect.stringMatching(/^User interface work/) },
        ],
      },
    ]);
    expect(await stored()).toEqual([
      { title: "As a logged-in user, I want to upload a profile picture", skill_source: "llm", skills: ["Backend", "Frontend"] },
    ]);
  });

  it("classifies only the tasks without skills in a mixed three-level tree, in one call, and puts each answer on its task", async () => {
    const { classify, calls } = classifier(byKeyword);

    const response = await request(appWith(classify))
      .post("/api/tasks")
      .send({
        title: "Launch the profile page",
        skillIds: [ids["Frontend"]],
        subtasks: [
          { title: "Build the profile API", subtasks: [{ title: "Write the audit log" }, { title: "Review", skillIds: [ids["Frontend"]] }] },
          { title: "Design the edit form" },
          { title: "Plan the launch party" },
        ],
      });

    expect(response.status).toBe(201);
    expect(calls.map((call) => call.titles)).toEqual([
      ["Build the profile API", "Write the audit log", "Design the edit form", "Plan the launch party"],
    ]);
    expect(await stored()).toEqual([
      { title: "Launch the profile page", skill_source: "user", skills: ["Frontend"] },
      { title: "Build the profile API", skill_source: "llm", skills: ["Backend"] },
      { title: "Write the audit log", skill_source: "llm", skills: ["Backend"] },
      { title: "Review", skill_source: "user", skills: ["Frontend"] },
      { title: "Design the edit form", skill_source: "llm", skills: ["Frontend"] },
      { title: "Plan the launch party", skill_source: "llm", skills: [] },
    ]);
    expect(response.body.subtasks[0]).toMatchObject({
      title: "Build the profile API",
      skillSource: "llm",
      skills: [{ name: "Backend" }],
      subtasks: [
        { title: "Write the audit log", skillSource: "llm", skills: [{ name: "Backend" }] },
        { title: "Review", skillSource: "user", skills: [{ name: "Frontend" }] },
      ],
    });
  });

  it("treats skillIds omitted and skillIds [] the same way", async () => {
    const { classify, calls } = classifier(() => ["Backend"]);
    const app = appWith(classify);

    await request(app).post("/api/tasks").send({ title: "Omitted" }).expect(201);
    await request(app).post("/api/tasks").send({ title: "Empty", skillIds: [] }).expect(201);

    expect(calls.map((call) => call.titles)).toEqual([["Omitted"], ["Empty"]]);
    expect(await stored()).toEqual([
      { title: "Omitted", skill_source: "llm", skills: ["Backend"] },
      { title: "Empty", skill_source: "llm", skills: ["Backend"] },
    ]);
  });

  it("offers skills added to the database later, with or without a description", async () => {
    await pool.query("INSERT INTO skills (name) VALUES ('Design')");
    const { classify, calls } = classifier(() => ["Design"]);

    const response = await request(appWith(classify)).post("/api/tasks").send({ title: "Pick the colour palette" });

    expect(response.status).toBe(201);
    expect(calls[0]!.skills.map((skill) => [skill.name, skill.description === null])).toEqual([
      ["Backend", false],
      ["Design", true],
      ["Frontend", false],
    ]);
    expect(response.body.skills).toEqual([{ id: expect.any(Number), name: "Design" }]);
  });

  it("returns skillSource from GET /api/tasks and GET /api/tasks/:id", async () => {
    const { classify } = classifier(byKeyword);
    const app = appWith(classify);
    const created = await request(app)
      .post("/api/tasks")
      .send({ title: "Root page", skillIds: [ids["Frontend"]], subtasks: [{ title: "Child API" }] })
      .expect(201);

    const list = await request(app).get("/api/tasks").expect(200);
    const tree = await request(app).get(`/api/tasks/${created.body.id}`).expect(200);

    expect(list.body.map((task: { skillSource: string }) => task.skillSource)).toEqual(["user", "llm"]);
    expect(tree.body).toMatchObject({ skillSource: "user", subtasks: [{ skillSource: "llm" }] });
  });

  it("applies the skill rule to identified skills when the task is assigned", async () => {
    const { classify } = classifier(() => ["Backend"]);
    const app = appWith(classify);
    const created = await request(app).post("/api/tasks").send({ title: "Add rate limiting to the API" }).expect(201);

    const refused = await request(app).patch(`/api/tasks/${created.body.id}`).send({ assigneeId: ids["Alice"] });
    const assigned = await request(app).patch(`/api/tasks/${created.body.id}`).send({ assigneeId: ids["Bob"] });

    expect(refused.status).toBe(422);
    expect(refused.body.error).toMatchObject({ code: "SKILL_MISMATCH", details: { missingSkills: ["Backend"] } });
    expect(assigned.status).toBe(200);
    expect(assigned.body.assignee).toEqual({ id: ids["Bob"], name: "Bob" });
  });
});

describe("POST /api/tasks when skills cannot be identified", () => {
  it.each<[SkillIdentificationFailure, string]>([
    ["not_configured", "Skills can't be identified automatically on this server. Choose skills, or ask the administrator to set an API key."],
    ["rate_limited", "Too many requests to the skill service. Wait a minute and try again, or choose skills yourself."],
    ["timeout", "Identifying skills took too long. Try again, or choose skills yourself."],
    ["unavailable", "The skill service is unavailable. Try again, or choose skills yourself."],
    ["invalid_output", "Skills couldn't be identified from these titles. Choose skills yourself."],
  ])("answers 503 for %s and saves no part of the tree", async (reason, message) => {
    const classify: Classify = () => Promise.reject(new SkillIdentificationError(reason, "internal detail"));

    const response = await request(appWith(classify))
      .post("/api/tasks")
      .send({ title: "Root", skillIds: [ids["Frontend"]], subtasks: [{ title: "Needs skills" }] });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: { code: "SKILL_IDENTIFICATION_UNAVAILABLE", message, details: { reason } } });
    expect(await stored()).toEqual([]);
  });

  it("refuses tasks without skills when the app was given no classifier, and still saves tasks with chosen skills", async () => {
    const app = createApp(pool);

    const refused = await request(app).post("/api/tasks").send({ title: "Needs skills" });
    const saved = await request(app).post("/api/tasks").send({ title: "Has skills", skillIds: [ids["Backend"]] });

    expect(refused.status).toBe(503);
    expect(refused.body.error.details).toEqual({ reason: "not_configured" });
    expect(saved.status).toBe(201);
  });

  it("answers 500 without details when the classifier fails in an unexpected way", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const classify: Classify = () => Promise.reject(new Error("bug in the classifier"));

    const response = await request(appWith(classify)).post("/api/tasks").send({ title: "Needs skills" });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: { code: "INTERNAL_ERROR", message: "Something went wrong on the server" } });
    expect(await stored()).toEqual([]);
    errorLog.mockRestore();
  });
});

describe("the database connection while the LLM answers", () => {
  it("holds no connection during the call, so other requests are served on a one-connection pool", async () => {
    const onePool = new pg.Pool({ connectionString: testDatabase.url, max: 1, connectionTimeoutMillis: 2_000 });
    let release: (answer: string[][]) => void = () => undefined;
    let started: () => void = () => undefined;
    const callStarted = new Promise<void>((resolve) => (started = resolve));
    const classify: Classify = () => {
      started();
      return new Promise((resolve) => (release = resolve));
    };
    const app = createApp(onePool, { classify });

    try {
      const saving = request(app).post("/api/tasks").send({ title: "Slow to classify" }).then((response) => response);
      await callStarted;

      const list = await request(app).get("/api/tasks");
      expect(list.status).toBe(200);
      expect(list.body).toEqual([]);

      release([["Backend"]]);
      const saved = await saving;
      expect(saved.status).toBe(201);
      expect(saved.body.skills).toEqual([{ id: ids["Backend"], name: "Backend" }]);
    } finally {
      await onePool.end();
    }
  });
});
