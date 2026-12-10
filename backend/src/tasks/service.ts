import type pg from "pg";
import { withTransaction } from "../db/transaction.js";
import { ApiError } from "../errors.js";
import { SkillIdentificationError, type Classify, type SkillIdentificationFailure } from "../llm/skills.js";
import { listSkillDescriptions } from "../skills/queries.js";
import type { TaskTree } from "../types.js";
import { createTask, unknownSkills, type TaskToInsert } from "./queries.js";
import type { CreateTaskInput } from "./schemas.js";

const unavailableMessages: Record<SkillIdentificationFailure, string> = {
  not_configured: "Skills can't be identified automatically on this server. Choose skills, or ask the administrator to set an API key.",
  rate_limited: "Too many requests to the skill service. Wait a minute and try again, or choose skills yourself.",
  timeout: "Identifying skills took too long. Try again, or choose skills yourself.",
  unavailable: "The skill service is unavailable. Try again, or choose skills yourself.",
  invalid_output: "Skills couldn't be identified from these titles. Choose skills yourself.",
};

function allTasks(task: CreateTaskInput): CreateTaskInput[] {
  return [task, ...task.subtasks.flatMap(allTasks)];
}

function withIdentifiedSkills(task: CreateTaskInput, identified: Map<CreateTaskInput, number[]>): TaskToInsert {
  const skillIds = identified.get(task);
  return {
    title: task.title,
    skillIds: skillIds ?? task.skillIds,
    skillSource: skillIds ? "llm" : "user",
    subtasks: task.subtasks.map((subtask) => withIdentifiedSkills(subtask, identified)),
  };
}

async function identifySkills(pool: pg.Pool, input: CreateTaskInput, classify: Classify): Promise<TaskToInsert> {
  const tasks = allTasks(input);
  const skills = await listSkillDescriptions(pool);
  const known = new Set(skills.map((skill) => skill.id));
  const missing = [...new Set(tasks.flatMap((task) => task.skillIds).filter((id) => !known.has(id)))];
  if (missing.length > 0) throw unknownSkills(missing);

  const unlabelled = tasks.filter((task) => task.skillIds.length === 0);
  if (unlabelled.length === 0) return withIdentifiedSkills(input, new Map());

  let answers: string[][];
  try {
    answers = await classify(
      unlabelled.map((task) => task.title),
      skills,
    );
  } catch (error) {
    if (error instanceof SkillIdentificationError) {
      throw new ApiError(503, "SKILL_IDENTIFICATION_UNAVAILABLE", unavailableMessages[error.reason], { reason: error.reason });
    }
    throw error;
  }

  const idByName = new Map(skills.map((skill) => [skill.name, skill.id]));
  const identified = new Map(unlabelled.map((task, index) => [task, answers[index]!.map((name) => idByName.get(name)!)]));
  return withIdentifiedSkills(input, identified);
}

export async function createTaskWithSkills(pool: pg.Pool, input: CreateTaskInput, classify: Classify): Promise<TaskTree> {
  const task = await identifySkills(pool, input, classify);
  return withTransaction(pool, (client) => createTask(client, task));
}
