import { z } from "zod";

const MAX_ID = 2_147_483_647;

const Id = z
  .string()
  .regex(/^[1-9][0-9]*$/, "Must be a positive whole number")
  .transform(Number)
  .refine((id) => id <= MAX_ID, `Must be at most ${MAX_ID}`);

export const IdParams = z.object({ id: Id });
