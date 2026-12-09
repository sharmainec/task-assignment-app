import { z } from "zod";

const MAX_ID = 2_147_483_647;

export const Id = z.number().int().min(1, "Must be a positive whole number").max(MAX_ID, `Must be at most ${MAX_ID}`);

const IdText = z
  .string()
  .regex(/^[1-9][0-9]*$/, "Must be a positive whole number")
  .transform(Number)
  .pipe(Id);

export const IdParams = z.object({ id: IdText });
