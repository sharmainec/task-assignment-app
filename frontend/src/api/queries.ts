import { QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, request } from "./client";
import type { CreateTaskBody, Developer, Skill, Task, TaskChange, TaskTree } from "./types";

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

export function useDevelopers() {
  return useQuery({ queryKey: ["developers"], queryFn: () => request<Developer[]>("/api/developers") });
}

export function useSkills() {
  return useQuery({ queryKey: ["skills"], queryFn: () => request<Skill[]>("/api/skills") });
}

function flatten({ subtasks, ...task }: TaskTree): Task[] {
  return [task, ...subtasks.flatMap(flatten)];
}

export function useCreateTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (body: CreateTaskBody) => request<TaskTree>("/api/tasks", { method: "POST", body }),
    onSuccess: async (created) => {
      await queryClient.cancelQueries({ queryKey: ["tasks"] });
      const added = flatten(created);
      const addedIds = new Set(added.map((task) => task.id));
      queryClient.setQueryData<Task[]>(["tasks"], (tasks) => tasks && [...tasks.filter((task) => !addedIds.has(task.id)), ...added]);
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === "UNKNOWN_SKILL") {
        void queryClient.invalidateQueries({ queryKey: ["skills"] });
      }
    },
  });
}

const DEVELOPER_ERRORS = new Set(["SKILL_MISMATCH", "UNKNOWN_DEVELOPER"]);

export function useUpdateTask() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ id, change }: { id: number; change: TaskChange }) =>
      request<Task>(`/api/tasks/${id}`, { method: "PATCH", body: change }),
    onSuccess: async (saved) => {
      const reloading = queryClient.isFetching({ queryKey: ["tasks"] }) > 0;
      await queryClient.cancelQueries({ queryKey: ["tasks"] });
      queryClient.setQueryData<Task[]>(["tasks"], (tasks) => tasks?.map((task) => (task.id === saved.id ? saved : task)));
      if (reloading) void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
    onError: (error) => {
      if (error instanceof ApiError && DEVELOPER_ERRORS.has(error.code)) {
        void queryClient.invalidateQueries({ queryKey: ["developers"] });
      }
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
    },
  });
}
