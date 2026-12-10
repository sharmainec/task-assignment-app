import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { Task } from "../../src/api/types";
import { renderApp } from "./renderApp";
import { backend, developers, frontend, server, task } from "./server";

const homepage = task({ id: 1, title: "Build the homepage", skills: [frontend] });

type Recorded = { patches: unknown[]; taskLoads: number; developerLoads: number };

function serve(initial: Task[], patch: (body: Record<string, unknown>, current: Task) => Promise<Response> | Response): Recorded {
  let tasks = initial;
  const recorded: Recorded = { patches: [], taskLoads: 0, developerLoads: 0 };
  server.use(
    http.get("/api/tasks", () => {
      recorded.taskLoads += 1;
      return HttpResponse.json(tasks);
    }),
    http.get("/api/developers", () => {
      recorded.developerLoads += 1;
      return HttpResponse.json(developers);
    }),
    http.patch("/api/tasks/:id", async ({ request, params }) => {
      const body = (await request.json()) as Record<string, unknown>;
      recorded.patches.push(body);
      const current = tasks.find((each) => each.id === Number(params.id))!;
      const response = await patch(body, current);
      if (response.ok) {
        const saved = (await response.clone().json()) as Task;
        tasks = tasks.map((each) => (each.id === saved.id ? saved : each));
      }
      return response;
    }),
  );
  return recorded;
}

function apply(body: Record<string, unknown>, current: Task): Response {
  const next = { ...current };
  if ("status" in body) next.status = body.status as Task["status"];
  if ("assigneeId" in body) {
    next.assignee = body.assigneeId === null ? null : developers.find((each) => each.id === body.assigneeId)!;
  }
  return HttpResponse.json(next);
}

async function selects(title: string) {
  const cell = await screen.findByRole("cell", { name: title });
  const row = within(cell.closest("tr")!);
  return {
    status: row.getByRole("combobox", { name: "Status" }),
    assignee: row.getByRole("combobox", { name: "Assignee" }),
    row,
  };
}

function optionNames(select: HTMLElement): string[] {
  return within(select)
    .getAllByRole("option")
    .map((option) => option.textContent ?? "");
}

describe("updating a task from the list", () => {
  it("offers only developers who have every skill the task requires", async () => {
    serve(
      [homepage, task({ id: 2, title: "Audit logs", skills: [backend] }), task({ id: 3, title: "Profile page", skills: [frontend, backend] }), task({ id: 4, title: "Release notes" })],
      apply,
    );
    renderApp("/");

    await waitFor(async () => expect(optionNames((await selects("Build the homepage")).assignee)).toEqual(["Unassigned", "Alice", "Carol"]));
    expect(optionNames((await selects("Audit logs")).assignee)).toEqual(["Unassigned", "Bob", "Carol", "Dave"]);
    expect(optionNames((await selects("Profile page")).assignee)).toEqual(["Unassigned", "Carol"]);
    expect(optionNames((await selects("Release notes")).assignee)).toEqual(["Unassigned", "Alice", "Bob", "Carol", "Dave"]);
  });

  it("sends only the changed status and shows the saved value without reloading the list", async () => {
    const recorded = serve([homepage], apply);
    const user = userEvent.setup();
    renderApp("/");
    const { status } = await selects("Build the homepage");

    await user.selectOptions(status, "Done");

    await waitFor(() => expect(status).toHaveAttribute("aria-disabled", "false"));
    expect(recorded.patches).toEqual([{ status: "Done" }]);
    expect(status).toHaveDisplayValue("Done");
    expect(recorded.taskLoads).toBe(1);
  });

  it("assigns a developer by id and can unassign again", async () => {
    const recorded = serve([homepage], apply);
    const user = userEvent.setup();
    renderApp("/");
    const { assignee } = await selects("Build the homepage");
    await waitFor(() => expect(optionNames(assignee)).toContain("Carol"));

    await user.selectOptions(assignee, "Carol");
    await waitFor(() => expect(assignee).toHaveDisplayValue("Carol"));
    await waitFor(() => expect(assignee).toHaveAttribute("aria-disabled", "false"));
    await user.selectOptions(assignee, "Unassigned");
    await waitFor(() => expect(recorded.patches).toHaveLength(2));
    await waitFor(() => expect(assignee).toHaveAttribute("aria-disabled", "false"));

    expect(recorded.patches).toEqual([{ assigneeId: 3 }, { assigneeId: null }]);
    expect(assignee).toHaveDisplayValue("Unassigned");
  });

  it("while saving, shows the new value, keeps focus, and ignores further changes", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const recorded = serve([homepage], async (body, current) => {
      await gate;
      return apply(body, current);
    });
    const user = userEvent.setup();
    renderApp("/");
    const { status, assignee, row } = await selects("Build the homepage");
    await waitFor(() => expect(optionNames(assignee)).toContain("Alice"));
    const announcer = row.getByRole("status");
    expect(announcer).toBeEmptyDOMElement();

    await user.selectOptions(status, "In Progress");

    expect(status).toHaveDisplayValue("In Progress");
    expect(status).toHaveAttribute("aria-disabled", "true");
    expect(assignee).toHaveAttribute("aria-disabled", "true");
    expect(announcer).toHaveTextContent("Saving");
    expect(status).toHaveFocus();

    await user.selectOptions(status, "Done");
    await user.selectOptions(assignee, "Alice");
    expect(status).toHaveDisplayValue("In Progress");

    release();
    await waitFor(() => expect(status).toHaveAttribute("aria-disabled", "false"));
    expect(recorded.patches).toEqual([{ status: "In Progress" }]);
    expect(status).toHaveDisplayValue("In Progress");
    expect(announcer).toBeEmptyDOMElement();
    expect(assignee).toHaveDisplayValue("Unassigned");
    expect(assignee).toHaveFocus();
  });

  it("when the API refuses a developer for missing skills, explains why, restores the saved value, and reloads the developers", async () => {
    const recorded = serve([homepage], () =>
      HttpResponse.json(
        {
          error: {
            code: "SKILL_MISMATCH",
            message: "The developer is missing required skills: Frontend",
            details: { missingSkills: ["Frontend"] },
          },
        },
        { status: 422 },
      ),
    );
    const user = userEvent.setup();
    renderApp("/");
    const { assignee } = await selects("Build the homepage");
    await waitFor(() => expect(optionNames(assignee)).toContain("Alice"));

    await user.selectOptions(assignee, "Alice");

    expect(await screen.findByRole("alert")).toHaveTextContent("Alice is missing Frontend. Pick someone else.");
    expect(assignee).toHaveDisplayValue("Unassigned");
    expect(assignee).toHaveAttribute("aria-invalid", "true");
    expect(assignee).toHaveAccessibleDescription("Alice is missing Frontend. Pick someone else.");
    await waitFor(() => expect(recorded.developerLoads).toBe(2));
    await waitFor(() => expect(recorded.taskLoads).toBe(2));
  });

  it.each([
    [{ subtaskIds: [3] }, "Finish its unfinished subtask first."],
    [{ subtaskIds: [3, 4] }, "Finish its 2 unfinished subtasks first."],
  ])("when subtasks are unfinished, refuses Done with %o and keeps the saved status", async (details, message) => {
    const parent = task({ id: 1, title: "Launch the profile page" });
    const recorded = serve([parent, task({ id: 3, title: "Build the API", parentId: 1 })], () =>
      HttpResponse.json({ error: { code: "SUBTASKS_NOT_DONE", message: "Every subtask must be Done first", details } }, { status: 422 }),
    );
    const user = userEvent.setup();
    renderApp("/");
    const { status } = await selects("Launch the profile page");

    await user.selectOptions(status, "Done");

    expect(await screen.findByRole("alert")).toHaveTextContent(message);
    expect(status).toHaveDisplayValue("To-do");
    expect(status).toHaveAccessibleDescription(message);
    await waitFor(() => expect(recorded.taskLoads).toBe(2));
  });

  it("when the parent task is Done, refuses to reopen its subtask and says to reopen the parent", async () => {
    const recorded = serve(
      [
        task({ id: 1, title: "Launch the profile page", status: "Done" }),
        task({ id: 2, title: "Build the API", parentId: 1, status: "Done" }),
      ],
      () =>
        HttpResponse.json(
          { error: { code: "PARENT_TASK_DONE", message: "The parent task 1 is Done", details: { parentId: 1 } } },
          { status: 422 },
        ),
    );
    const user = userEvent.setup();
    renderApp("/");
    const { status } = await selects("Build the API, subtask of Launch the profile page");

    await user.selectOptions(status, "To-do");

    expect(await screen.findByRole("alert")).toHaveTextContent("Its parent task is Done. Reopen the parent first.");
    expect(status).toHaveDisplayValue("Done");
    expect(recorded.patches).toEqual([{ status: "To-do" }]);
  });

  it("when a developer no longer exists, says so and reloads the developers", async () => {
    const recorded = serve([homepage], () =>
      HttpResponse.json({ error: { code: "UNKNOWN_DEVELOPER", message: "Developer 1 does not exist" } }, { status: 422 }),
    );
    const user = userEvent.setup();
    renderApp("/");
    const { assignee } = await selects("Build the homepage");
    await waitFor(() => expect(optionNames(assignee)).toContain("Alice"));

    await user.selectOptions(assignee, "Alice");

    expect(await screen.findByRole("alert")).toHaveTextContent("That developer no longer exists. Pick someone else.");
    await waitFor(() => expect(recorded.developerLoads).toBe(2));
  });

  it("when the server cannot be reached, keeps the saved status, explains, and clears the message on the next successful change", async () => {
    let calls = 0;
    const recorded = serve([homepage], (body, current) => {
      calls += 1;
      return calls === 1 ? HttpResponse.error() : apply(body, current);
    });
    const user = userEvent.setup();
    renderApp("/");
    const { status } = await selects("Build the homepage");

    await user.selectOptions(status, "Done");

    expect(await screen.findByRole("alert")).toHaveTextContent("Can't reach the server. Check your connection and try again.");
    expect(status).toHaveDisplayValue("To-do");
    expect(recorded.developerLoads).toBe(1);

    await user.selectOptions(status, "Done");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(status).toHaveDisplayValue("Done");
  });

  it("when a task was deleted elsewhere, tells the user to reload", async () => {
    serve([homepage], () => HttpResponse.json({ error: { code: "NOT_FOUND", message: "Task 1 does not exist" } }, { status: 404 }));
    const user = userEvent.setup();
    renderApp("/");

    await user.selectOptions((await selects("Build the homepage")).status, "Done");

    expect(await screen.findByRole("alert")).toHaveTextContent("This task no longer exists. Reload the page.");
  });

  it("a save on one row does not stop the reload that a refusal on another row started", async () => {
    const audit = task({ id: 2, title: "Build the audit log", skills: [backend] });
    let tasks = [homepage, audit];
    let taskLoads = 0;
    server.use(
      http.get("/api/tasks", async () => {
        taskLoads += 1;
        if (taskLoads > 1) await delay(300);
        return HttpResponse.json(tasks);
      }),
      http.patch("/api/tasks/1", () => {
        tasks = tasks.map((each) => (each.id === 1 ? { ...each, assignee: { id: 3, name: "Carol" } } : each));
        return HttpResponse.json(
          { error: { code: "SKILL_MISMATCH", message: "Missing skills", details: { missingSkills: ["Frontend"] } } },
          { status: 422 },
        );
      }),
      http.patch("/api/tasks/2", () => {
        const saved = { ...audit, status: "Done" as const };
        tasks = tasks.map((each) => (each.id === 2 ? saved : each));
        return HttpResponse.json(saved);
      }),
    );
    const user = userEvent.setup();
    renderApp("/");
    const first = await selects("Build the homepage");
    const second = await selects("Build the audit log");
    await waitFor(() => expect(optionNames(first.assignee)).toContain("Alice"));

    await user.selectOptions(first.assignee, "Alice");
    await screen.findByRole("alert");
    await user.selectOptions(second.status, "Done");

    await waitFor(() => expect(first.assignee).toHaveDisplayValue("Carol"), { timeout: 2000 });
    expect(second.status).toHaveDisplayValue("Done");
  });

  it("when developers fail to load, shows the current assignee only, blocks changes, and Try again recovers", async () => {
    let developerCalls = 0;
    const recorded = serve([task({ ...homepage, assignee: { id: 1, name: "Alice" } })], apply);
    server.use(
      http.get("/api/developers", () => {
        developerCalls += 1;
        return developerCalls === 1
          ? HttpResponse.json({ error: { code: "INTERNAL_ERROR", message: "Something went wrong" } }, { status: 500 })
          : HttpResponse.json(developers);
      }),
    );
    const user = userEvent.setup();
    renderApp("/");
    const { assignee } = await selects("Build the homepage");

    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("Couldn't load developers, so assignees can't be changed right now.");
    expect(optionNames(assignee)).toEqual(["Unassigned", "Alice"]);
    expect(assignee).toHaveDisplayValue("Alice");
    expect(assignee).toHaveAttribute("aria-disabled", "true");
    await user.selectOptions(assignee, "Unassigned");
    expect(recorded.patches).toEqual([]);

    await user.click(within(notice).getByRole("button", { name: "Try again" }));

    await waitFor(() => expect(optionNames(assignee)).toEqual(["Unassigned", "Alice", "Carol"]));
    expect(assignee).toHaveAttribute("aria-disabled", "false");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});

describe("the message above the task list", () => {
  function banner() {
    return screen.queryByText(/is now|Task created/, { ignore: '[role="status"]' });
  }

  it("after a status change, says which task changed and to what, in the change colour", async () => {
    serve([homepage], apply);
    const user = userEvent.setup();
    renderApp("/");
    const { status } = await selects("Build the homepage");

    await user.selectOptions(status, "Done");

    await waitFor(() => expect(banner()).toHaveTextContent("Build the homepage is now Done"));
    expect(banner()).toHaveAttribute("data-kind", "change");
    expect(screen.getByText("Build the homepage is now Done", { selector: '[role="status"]' })).toBeInTheDocument();
  });

  it("names the developer when someone is assigned, and says when the task is unassigned", async () => {
    serve([homepage], apply);
    const user = userEvent.setup();
    renderApp("/");
    const { assignee } = await selects("Build the homepage");
    await waitFor(() => expect(optionNames(assignee)).toContain("Carol"));

    await user.selectOptions(assignee, "Carol");
    await waitFor(() => expect(banner()).toHaveTextContent("Carol is now assigned to Build the homepage"));
    await waitFor(() => expect(assignee).toHaveAttribute("aria-disabled", "false"));
    await user.selectOptions(assignee, "Unassigned");

    await waitFor(() => expect(banner()).toHaveTextContent("Build the homepage is now unassigned"));
  });

  it("replaces the created message with the latest change", async () => {
    serve([homepage], apply);
    const user = userEvent.setup();
    renderApp({ pathname: "/", state: { created: "Build the homepage" } });
    expect(await screen.findByText("Task created: Build the homepage", { ignore: '[role="status"]' })).toHaveAttribute("data-kind", "created");
    const { status } = await selects("Build the homepage");

    await user.selectOptions(status, "In Progress");

    await waitFor(() => expect(banner()).toHaveTextContent("Build the homepage is now In Progress"));
    expect(screen.queryByText(/Task created/, { ignore: '[role="status"]' })).not.toBeInTheDocument();
  });

  it("clears the message when a change is refused, so it never sits beside the error", async () => {
    serve([homepage], (body, current) =>
      body.status === "Done"
        ? HttpResponse.json({ error: { code: "SUBTASKS_NOT_DONE", message: "Subtasks are not done", details: { subtaskIds: [5] } } }, { status: 422 })
        : apply(body, current),
    );
    const user = userEvent.setup();
    renderApp("/");
    const { status } = await selects("Build the homepage");
    await user.selectOptions(status, "In Progress");
    await waitFor(() => expect(banner()).toHaveTextContent("Build the homepage is now In Progress"));
    await waitFor(() => expect(status).toHaveAttribute("aria-disabled", "false"));

    await user.selectOptions(status, "Done");

    expect(await screen.findByRole("alert")).toHaveTextContent("Finish its unfinished subtask first.");
    expect(banner()).not.toBeInTheDocument();
  });
});
