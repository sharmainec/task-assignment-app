import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { useCreateTask, useTasks } from "../../src/api/queries";
import type { Task } from "../../src/api/types";
import { server, task } from "./server";

function gate() {
  let open: () => void = () => undefined;
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

describe("creating a task while the task list reloads", () => {
  it("lists the new task once when a reload already returned it", async () => {
    const saved = gate();
    const answer = gate();
    const lastReload = gate();
    const stored: Task[] = [task({ id: 1, title: "Existing" })];
    let loads = 0;
    server.use(
      http.get("/api/tasks", async () => {
        loads += 1;
        if (loads >= 3) await lastReload.promise;
        return HttpResponse.json(stored);
      }),
      http.post("/api/tasks", async () => {
        stored.push(task({ id: 7, title: "New" }));
        saved.open();
        await answer.promise;
        return HttpResponse.json({ ...task({ id: 7, title: "New" }), subtasks: [] }, { status: 201 });
      }),
    );
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>;
    const { result } = renderHook(() => ({ tasks: useTasks(), create: useCreateTask() }), { wrapper });
    await waitFor(() => expect(result.current.tasks.isSuccess).toBe(true));

    act(() => result.current.create.mutate({ title: "New", skillIds: [], subtasks: [] }));
    await saved.promise;
    await act(() => result.current.tasks.refetch());
    expect(client.getQueryData<Task[]>(["tasks"])?.map((each) => each.id)).toEqual([1, 7]);

    answer.open();
    await waitFor(() => expect(result.current.create.isSuccess).toBe(true));
    expect(client.getQueryData<Task[]>(["tasks"])?.map((each) => each.id)).toEqual([1, 7]);
    lastReload.open();
  });
});
