import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { ApiError, request, UNREACHABLE_MESSAGE } from "../../src/api/client";
import { server } from "../component/server";

async function failure(path: string): Promise<ApiError> {
  try {
    await request(path);
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error("The request did not fail");
}

describe("request", () => {
  it("returns the parsed JSON body of a successful response", async () => {
    server.use(http.get("/api/things", () => HttpResponse.json([{ id: 1 }])));

    await expect(request("/api/things")).resolves.toEqual([{ id: 1 }]);
  });

  it("turns the API's error body into an ApiError with its status, code, message and details", async () => {
    server.use(
      http.get("/api/things", () =>
        HttpResponse.json(
          { error: { code: "SKILL_MISMATCH", message: "Missing Frontend", details: { missingSkills: ["Frontend"] } } },
          { status: 422 },
        ),
      ),
    );

    const error = await failure("/api/things");

    expect(error).toMatchObject({
      status: 422,
      code: "SKILL_MISMATCH",
      message: "Missing Frontend",
      details: { missingSkills: ["Frontend"] },
    });
  });

  it("treats a reply that is not the API's JSON, such as a proxy's 502, as the server being unreachable", async () => {
    server.use(http.get("/api/things", () => new HttpResponse("", { status: 502, headers: { "Content-Type": "text/plain" } })));

    const error = await failure("/api/things");

    expect(error).toMatchObject({ status: 502, code: "SERVER_UNREACHABLE", message: UNREACHABLE_MESSAGE });
  });

  it("treats an HTML error page as the server being unreachable", async () => {
    server.use(http.get("/api/things", () => HttpResponse.html("<h1>502 Bad Gateway</h1>", { status: 502 })));

    expect(await failure("/api/things")).toMatchObject({ code: "SERVER_UNREACHABLE" });
  });

  it("treats a JSON body without the error shape as the server being unreachable", async () => {
    server.use(http.get("/api/things", () => HttpResponse.json({ message: "nope" }, { status: 500 })));

    expect(await failure("/api/things")).toMatchObject({ status: 500, code: "SERVER_UNREACHABLE" });
  });

  it("reports a request that never gets a response as a network error", async () => {
    server.use(http.get("/api/things", () => HttpResponse.error()));

    expect(await failure("/api/things")).toMatchObject({ status: 0, code: "NETWORK_ERROR", message: UNREACHABLE_MESSAGE });
  });
});
