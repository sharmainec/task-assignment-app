import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const DATABASE_URL = "postgres://taskapp:taskapp@localhost:5432/taskapp";

describe("loadConfig", () => {
  it("reads DATABASE_URL and defaults PORT and the LLM settings", () => {
    expect(loadConfig({ DATABASE_URL })).toEqual({
      DATABASE_URL,
      PORT: 3000,
      LLM_API_KEY: undefined,
      LLM_MODEL: "gemini-3.5-flash-lite",
      LLM_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      LLM_TIMEOUT_MS: 20000,
    });
  });

  it("reads the LLM settings and adds a trailing slash to the base URL", () => {
    expect(
      loadConfig({
        DATABASE_URL,
        LLM_API_KEY: " key-123 ",
        LLM_MODEL: "openai/gpt-oss-20b",
        LLM_BASE_URL: "https://api.groq.com/openai/v1",
        LLM_TIMEOUT_MS: "15000",
      }),
    ).toMatchObject({
      LLM_API_KEY: "key-123",
      LLM_MODEL: "openai/gpt-oss-20b",
      LLM_BASE_URL: "https://api.groq.com/openai/v1/",
      LLM_TIMEOUT_MS: 15000,
    });
  });

  it("treats blank LLM settings, as copied from .env.example, as not set", () => {
    expect(loadConfig({ DATABASE_URL, LLM_API_KEY: "", LLM_MODEL: " ", LLM_BASE_URL: "", LLM_TIMEOUT_MS: "" })).toMatchObject({
      LLM_API_KEY: undefined,
      LLM_MODEL: "gemini-3.5-flash-lite",
      LLM_BASE_URL: "https://generativelanguage.googleapis.com/v1beta/openai/",
      LLM_TIMEOUT_MS: 20000,
    });
  });

  it.each([
    ["LLM_BASE_URL", "not a url"],
    ["LLM_BASE_URL", "ftp://llm.example/"],
    ["LLM_TIMEOUT_MS", "999"],
    ["LLM_TIMEOUT_MS", "30001"],
    ["LLM_TIMEOUT_MS", "ten"],
  ])("refuses %s=%s", (name, value) => {
    expect(() => loadConfig({ DATABASE_URL, [name]: value })).toThrow(new RegExp(name));
  });

  it("never prints the API key in a configuration error", () => {
    expect(() => loadConfig({ DATABASE_URL, LLM_API_KEY: "secret-key-42", LLM_TIMEOUT_MS: "0" })).toThrow(
      expect.objectContaining({ message: expect.not.stringContaining("secret-key-42") as string }),
    );
  });

  it("reads PORT as a number", () => {
    expect(loadConfig({ DATABASE_URL, PORT: "8080" }).PORT).toBe(8080);
  });

  it("refuses to start without DATABASE_URL and says how to fix it", () => {
    expect(() => loadConfig({})).toThrow(/DATABASE_URL is not set\. Copy \.env\.example to \.env/);
  });

  it.each(["abc", "0", "65536", "80.5"])("refuses PORT=%s", (PORT) => {
    expect(() => loadConfig({ DATABASE_URL, PORT })).toThrow(/PORT/);
  });
});
