import type { Express } from "express";
import type pg from "pg";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../../src/app.js";
import { createPool } from "../../src/db/pool.js";
import { createTestDatabase, type TestDatabase } from "../helpers/testDatabase.js";

let testDatabase: TestDatabase;
let pool: pg.Pool;
let app: Express;

beforeAll(async () => {
  testDatabase = await createTestDatabase("api_app_test");
  pool = createPool(testDatabase.url);
  app = createApp(pool);
}, 30_000);

afterAll(async () => {
  await pool?.end();
  await testDatabase?.drop();
}, 30_000);

describe("GET /api/health", () => {
  it("reports ok when the database answers", async () => {
    const response = await request(app).get("/api/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("reports unavailable when the database cannot be reached", async () => {
    const unreachable = createPool("postgres://taskapp:taskapp@127.0.0.1:1/taskapp");
    try {
      const response = await request(createApp(unreachable)).get("/api/health");

      expect(response.status).toBe(503);
      expect(response.body).toEqual({ status: "unavailable" });
    } finally {
      await unreachable.end();
    }
  });

  it("reports unavailable within seconds when every pooled connection is busy", async () => {
    const busy = createPool(testDatabase.url);
    const clients = await Promise.all(Array.from({ length: 10 }, () => busy.connect()));
    try {
      const started = Date.now();
      const response = await request(createApp(busy)).get("/api/health");

      expect(response.status).toBe(503);
      expect(Date.now() - started).toBeLessThan(8_000);
    } finally {
      clients.forEach((client) => client.release());
      await busy.end();
    }
  }, 15_000);
});

describe("error responses", () => {
  it("returns INTERNAL_ERROR without the cause when a query fails", async () => {
    const closed = createPool(testDatabase.url);
    await closed.end();

    const response = await request(createApp(closed)).get("/api/skills");

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: { code: "INTERNAL_ERROR", message: "Something went wrong on the server" } });
  });

  it("returns NOT_FOUND for an unknown route", async () => {
    const response = await request(app).get("/api/unknown");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: { code: "NOT_FOUND", message: "No route for GET /api/unknown" } });
  });

  it("returns VALIDATION_ERROR for a path parameter that is not valid percent-encoding", async () => {
    const response = await request(app).get("/api/tasks/%E0");

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: { code: "VALIDATION_ERROR", message: "The URL path is not valid percent-encoding" },
    });
  });

  it("returns VALIDATION_ERROR for a body that is not valid JSON", async () => {
    const response = await request(app).post("/api/unknown").set("Content-Type", "application/json").send("{bad");

    expect(response.status).toBe(400);
    expect(response.body.error.code).toBe("VALIDATION_ERROR");
  });

  it("returns PAYLOAD_TOO_LARGE for a body over 512 KB", async () => {
    const response = await request(app)
      .post("/api/unknown")
      .send({ title: "x".repeat(513 * 1024) });

    expect(response.status).toBe(413);
    expect(response.body.error).toEqual({
      code: "PAYLOAD_TOO_LARGE",
      message: "The request is larger than 512 KB, more than the largest task tree allowed",
    });
  });

  it("returns UNSUPPORTED_MEDIA_TYPE for a charset other than UTF-8", async () => {
    const response = await request(app)
      .post("/api/unknown")
      .set("Content-Type", "application/json; charset=latin1")
      .send('{"title":"x"}');

    expect(response.status).toBe(415);
    expect(response.body.error.code).toBe("UNSUPPORTED_MEDIA_TYPE");
  });

  it("returns UNSUPPORTED_MEDIA_TYPE for a content encoding the server cannot decode", async () => {
    const response = await request(app)
      .post("/api/unknown")
      .set("Content-Type", "application/json")
      .set("Content-Encoding", "compress")
      .send('{"title":"x"}');

    expect(response.status).toBe(415);
    expect(response.body.error.code).toBe("UNSUPPORTED_MEDIA_TYPE");
  });
});
