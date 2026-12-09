import { z } from "zod";
import { Id } from "../http.js";
import { TASK_STATUSES } from "../types.js";

const Title = z
  .string()
  .trim()
  .max(500, "Must be at most 500 characters")
  .regex(/[^\s\u0085]/, "Must not be blank")
  .refine((title) => !title.includes("\u0000"), "Must not contain a NUL character");

export const CreateTask = z
  .object({
    title: Title,
    skillIds: z
      .array(Id)
      .default([])
      .transform((ids) => [...new Set(ids)]),
  })
  .strict();

export type CreateTaskInput = z.infer<typeof CreateTask>;

export const UpdateTask = z
  .object({
    assigneeId: Id.nullable().optional(),
    status: z.enum(TASK_STATUSES).optional(),
  })
  .strict()
  .refine((input) => input.assigneeId !== undefined || input.status !== undefined, "Provide assigneeId, status or both");

export type UpdateTaskInput = z.infer<typeof UpdateTask>;
