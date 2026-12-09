import { z } from "zod";

const Environment = z.object({
  DATABASE_URL: z.string({ error: "DATABASE_URL is not set. Copy .env.example to .env and adjust it." }).min(1),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
});

export type Config = z.infer<typeof Environment>;

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = Environment.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}
