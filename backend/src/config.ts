import { z } from "zod";

export const DEFAULT_LLM_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_LLM_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai/";

const blankAsUnset = (value: unknown) => (typeof value === "string" && value.trim() === "" ? undefined : value);

const Environment = z.object({
  DATABASE_URL: z.string({ error: "DATABASE_URL is not set. Copy .env.example to .env and adjust it." }).min(1),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LLM_API_KEY: z.preprocess(blankAsUnset, z.string().trim().optional()),
  LLM_MODEL: z.preprocess(blankAsUnset, z.string().trim().default(DEFAULT_LLM_MODEL)),
  LLM_BASE_URL: z.preprocess(
    blankAsUnset,
    z
      .url({ protocol: /^https?$/, error: "LLM_BASE_URL must be an http or https URL" })
      .default(DEFAULT_LLM_BASE_URL)
      .transform((url) => (url.endsWith("/") ? url : `${url}/`)),
  ),
  LLM_TIMEOUT_MS: z.preprocess(blankAsUnset, z.coerce.number().int().min(1000).max(30000).default(20000)),
});

export type Config = z.infer<typeof Environment>;

export function loadConfig(env: Record<string, string | undefined>): Config {
  const result = Environment.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export function loadConfigOrExit(env: Record<string, string | undefined>): Config {
  try {
    return loadConfig(env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}
