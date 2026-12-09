import { z } from "zod";
import { Id } from "../http.js";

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
