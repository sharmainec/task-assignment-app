import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/api": process.env.API_PROXY_TARGET ?? "http://localhost:3000",
    },
  },
  test: {
    environment: "jsdom",
    include: ["tests/{unit,component}/**/*.test.{ts,tsx}"],
    setupFiles: ["tests/setup.ts"],
  },
});
