import { QueryClient, useQuery } from "@tanstack/react-query";
import { request } from "./client";
import type { Task } from "./types";

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: 1 },
      mutations: { retry: 0 },
    },
  });
}

export function useTasks() {
  return useQuery({ queryKey: ["tasks"], queryFn: () => request<Task[]>("/api/tasks") });
}
