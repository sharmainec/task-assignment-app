import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Dataset, percentile, score } from "../eval/score.js";
import { migrate } from "../src/db/migrate.js";
import { createPool } from "../src/db/pool.js";
import { listSkillDescriptions } from "../src/skills/queries.js";
import { createTestDatabase, type TestDatabase } from "./helpers/testDatabase.js";

const skills = [
  { name: "Frontend", description: "UI" },
  { name: "Backend", description: "Server" },
];

describe("score", () => {
  const dataset: Dataset = {
    skills,
    cases: [
      { title: "Homepage", kind: "frontend", expected: ["Frontend"] },
      { title: "Profile", kind: "both", expected: ["Frontend", "Backend"] },
      { title: "Offsite", kind: "neither", expected: [] },
      { title: "Fix the bug", kind: "ambiguous", expected: null },
    ],
  };

  it("counts exact matches over every repeat, ignoring order, and leaves ambiguous titles unscored", () => {
    const report = score(dataset, [
      [["Frontend"], ["Backend", "Frontend"], [], ["Backend"]],
      [["Frontend"], ["Frontend"], [], ["Frontend"]],
    ]);

    expect(report.scoredAnswers).toBe(6);
    expect(report.exactMatches).toBe(5);
    expect(report.misses).toEqual([{ title: "Profile", expected: ["Frontend", "Backend"], got: [["Backend", "Frontend"], ["Frontend"]] }]);
    expect(report.changed.map((each) => each.title)).toEqual(["Profile", "Fix the bug"]);
  });

  it("computes precision and recall per skill", () => {
    const report = score(dataset, [[["Frontend", "Backend"], ["Frontend"], ["Backend"], []]]);

    expect(report.perSkill).toEqual([
      { skill: "Frontend", precision: 1, recall: 1 },
      { skill: "Backend", precision: 0, recall: 0 },
    ]);
  });

  it("counts a failed call as a wrong answer and reports it", () => {
    const report = score(dataset, [[null, null, [], null]]);

    expect(report.failedAnswers).toBe(3);
    expect(report.exactMatches).toBe(1);
    expect(report.perSkill).toEqual([
      { skill: "Frontend", precision: null, recall: 0 },
      { skill: "Backend", precision: null, recall: 0 },
    ]);
  });
});

describe("percentile", () => {
  it("returns the nearest-rank value, and null for no values", () => {
    expect(percentile([30, 10, 20, 40], 0.5)).toBe(20);
    expect(percentile([30, 10, 20, 40], 0.95)).toBe(40);
    expect(percentile([], 0.5)).toBeNull();
  });
});

describe("skills-dataset.json", () => {
  let testDatabase: TestDatabase;

  beforeAll(async () => {
    testDatabase = await createTestDatabase("eval_dataset_test");
  }, 30_000);

  afterAll(async () => {
    await testDatabase?.drop();
  }, 30_000);

  it("parses, labels only with its own skills, and offers the skills and descriptions the migrations create", async () => {
    const dataset = Dataset.parse(JSON.parse(await readFile(new URL("../eval/skills-dataset.json", import.meta.url), "utf8")));
    const names = dataset.skills.map((skill) => skill.name);
    for (const testCase of dataset.cases) for (const skill of testCase.expected ?? []) expect(names).toContain(skill);

    const client = await testDatabase.connect();
    await migrate(client);
    await client.end();
    const pool = createPool(testDatabase.url);
    const stored = await listSkillDescriptions(pool);
    await pool.end();

    expect(stored.map(({ name, description }) => ({ name, description })).sort((a, b) => a.name.localeCompare(b.name))).toEqual(
      [...dataset.skills].sort((a, b) => a.name.localeCompare(b.name)),
    );
  }, 30_000);
});
