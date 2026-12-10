import { z } from "zod";
import { Id } from "../http.js";
import { TASK_STATUSES } from "../types.js";

const Title = z
  .string()
  .trim()
  .max(500, "Must be at most 500 characters")
  .regex(/[^\s\u0085]/, "Must not be blank")
  .refine((title) => !title.includes("\u0000"), "Must not contain a NUL character");

export const MAX_TASK_DEPTH = 10;
export const MAX_TASKS_PER_REQUEST = 100;

export type CreateTaskInput = {
  title: string;
  skillIds: number[];
  subtasks: CreateTaskInput[];
};

const NoDeeperSubtasks = z
  .array(z.unknown())
  .max(0, `Subtasks can be nested at most ${MAX_TASK_DEPTH} levels deep`)
  .default([])
  .transform((): CreateTaskInput[] => []);

function taskAtLevel(level: number): z.ZodType<CreateTaskInput, unknown> {
  return z
    .object({
      title: Title,
      skillIds: z
        .array(Id)
        .default([])
        .transform((ids) => [...new Set(ids)]),
      subtasks: level < MAX_TASK_DEPTH ? z.array(taskAtLevel(level + 1)).default([]) : NoDeeperSubtasks,
    })
    .strict();
}

function countTasks(task: CreateTaskInput): number {
  return 1 + task.subtasks.reduce((total, subtask) => total + countTasks(subtask), 0);
}

export const CreateTask = taskAtLevel(1).superRefine((task, context) => {
  if (countTasks(task) > MAX_TASKS_PER_REQUEST) {
    context.addIssue({
      code: "custom",
      path: ["subtasks"],
      message: `A request can create at most ${MAX_TASKS_PER_REQUEST} tasks, counting subtasks`,
    });
  }
});

export const UpdateTask = z
  .object({
    assigneeId: Id.nullable().optional(),
    status: z.enum(TASK_STATUSES).optional(),
  })
  .strict()
  .refine((input) => input.assigneeId !== undefined || input.status !== undefined, "Provide assigneeId, status or both");

export type UpdateTaskInput = z.infer<typeof UpdateTask>;
