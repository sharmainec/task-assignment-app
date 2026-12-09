import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const DATABASE_URL = "postgres://taskapp:taskapp@localhost:5432/taskapp";

describe("loadConfig", () => {
  it("reads DATABASE_URL and defaults PORT to 3000", () => {
    expect(loadConfig({ DATABASE_URL })).toEqual({ DATABASE_URL, PORT: 3000 });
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
