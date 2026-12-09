import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { afterAll, afterEach, beforeAll } from "vitest";
import { server } from "./component/server";

const unhandledRequests: string[] = [];

beforeAll(() => {
  server.listen({
    onUnhandledFrame({ frame, defaults }) {
      const { data } = frame;
      const described =
        typeof data === "object" && data !== null && "request" in data && data.request instanceof Request
          ? `${data.request.method} ${data.request.url}`
          : frame.protocol;
      unhandledRequests.push(described);
      defaults.error();
    },
  });
});

afterEach(() => {
  cleanup();
  server.resetHandlers();
  const found = unhandledRequests.splice(0);
  if (found.length > 0) throw new Error(`Requests with no MSW handler: ${found.join(", ")}`);
});

afterAll(() => {
  server.close();
});
