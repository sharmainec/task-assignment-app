import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { renderApp } from "./renderApp";
import { backend, frontend, server, task } from "./server";

const wireframeTasks = [
  task({
    id: 1,
    title: "As a visitor, I want to see a responsive homepage so that I can easily navigate on both desktop and mobile devices.",
    skills: [frontend],
    assignee: { id: 1, name: "Alice" },
  }),
  task({
    id: 2,
    title: "As a system administrator, I want audit logs of all data access and modifications.",
    skills: [backend],
    status: "In Progress",
  }),
  task({ id: 3, title: "As a logged-in user, I want to update my profile.", skills: [backend, frontend], status: "Done" }),
  task({ id: 4, title: "Write the release notes" }),
];

function rowFor(title: string): HTMLElement {
  const row = screen.getByRole("cell", { name: title }).closest("tr");
  if (!row) throw new Error(`No row for ${title}`);
  return row;
}

describe("task list page", () => {
  it("lists every task with its title, skills, status and assignee, in the order the API returns", async () => {
    server.use(http.get("/api/tasks", () => HttpResponse.json(wireframeTasks)));
    renderApp("/");

    const table = await screen.findByRole("table", { name: "Tasks" });
    expect(within(table).getAllByRole("columnheader").map((header) => header.textContent)).toEqual([
      "Task Title",
      "Skills",
      "Status",
      "Assignee",
    ]);
    const titles = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0]?.textContent);
    expect(titles).toEqual(wireframeTasks.map((each) => each.title));

    const first = within(rowFor(wireframeTasks[0]!.title));
    expect(first.getByRole("listitem")).toHaveTextContent("Frontend");
    expect(first.getByRole("combobox", { name: "Status" })).toHaveDisplayValue("To-do");
    expect(first.getByRole("combobox", { name: "Assignee" })).toHaveDisplayValue("Alice");

    const second = within(rowFor(wireframeTasks[1]!.title));
    expect(second.getByRole("combobox", { name: "Status" })).toHaveDisplayValue("In Progress");
    expect(second.getByRole("combobox", { name: "Assignee" })).toHaveDisplayValue("Unassigned");

    const third = within(rowFor(wireframeTasks[2]!.title));
    expect(third.getAllByRole("listitem").map((item) => item.textContent)).toEqual(["Backend", "Frontend"]);
    expect(third.getByRole("combobox", { name: "Status" })).toHaveDisplayValue("Done");

    expect(within(rowFor("Write the release notes")).getByText("No skills")).toBeInTheDocument();
    expect(screen.getByText("4 tasks")).toBeInTheDocument();
  });

  it("marks skills the backend identified, and only those", async () => {
    server.use(
      http.get("/api/tasks", () =>
        HttpResponse.json([
          task({ id: 1, title: "Build the login page", skills: [frontend], skillSource: "llm" }),
          task({ id: 2, title: "Plan the launch party", skillSource: "llm" }),
          task({ id: 3, title: "Add rate limiting", skills: [backend] }),
        ]),
      ),
    );
    renderApp("/");
    await screen.findByRole("table", { name: "Tasks" });

    const login = within(rowFor("Build the login page"));
    expect(login.getByRole("listitem")).toHaveTextContent("Frontend");
    expect(login.getByText("Identified automatically")).toBeInTheDocument();
    const party = within(rowFor("Plan the launch party"));
    expect(party.getByText("No skills")).toBeInTheDocument();
    expect(party.getByText("Identified automatically")).toBeInTheDocument();
    expect(within(rowFor("Add rate limiting")).queryByText("Identified automatically")).not.toBeInTheDocument();
  });

  it("shows each subtask under its parent, indented, and tells screen readers whose subtask it is", async () => {
    server.use(
      http.get("/api/tasks", () =>
        HttpResponse.json([
          task({ id: 1, title: "Launch the profile page" }),
          task({ id: 2, title: "Write the release notes" }),
          task({ id: 3, title: "Build the API", parentId: 1, skills: [backend], status: "In Progress" }),
          task({ id: 4, title: "Write the query", parentId: 3, assignee: { id: 2, name: "Bob" } }),
        ]),
      ),
    );
    renderApp("/");

    const table = await screen.findByRole("table", { name: "Tasks" });
    const titleCells = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0]!);
    expect(titleCells.map((cell) => cell.textContent)).toEqual([
      "Launch the profile page",
      "Build the API, subtask of Launch the profile page",
      "Write the query, subtask of Build the API",
      "Write the release notes",
    ]);
    expect(within(titleCells[1]!).getByText(", subtask of Launch the profile page")).toHaveClass("visually-hidden");
    expect(titleCells.map((cell) => cell.closest("tr")!.style.getPropertyValue("--depth"))).toEqual(["0", "1", "2", "0"]);

    const query = within(titleCells[2]!.closest("tr")!);
    expect(query.getByRole("combobox", { name: "Status" })).toHaveDisplayValue("To-do");
    expect(query.getByRole("combobox", { name: "Assignee" })).toHaveDisplayValue("Bob");
    expect(screen.getByText("4 tasks")).toBeInTheDocument();
  });

  it("says 1 task, not 1 tasks", async () => {
    server.use(http.get("/api/tasks", () => HttpResponse.json([task({ id: 1, title: "Only one" })])));
    renderApp("/");

    expect(await screen.findByText("1 task")).toBeInTheDocument();
  });

  it("shows a loading state until the tasks arrive", async () => {
    server.use(
      http.get("/api/tasks", async () => {
        await delay(50);
        return HttpResponse.json(wireframeTasks.slice(0, 1));
      }),
    );
    renderApp("/");

    expect(screen.getByText("Loading tasks").closest('[role="status"]')).toBeInTheDocument();
    expect(await screen.findByRole("table", { name: "Tasks" })).toBeInTheDocument();
    expect(screen.queryByText("Loading tasks")).not.toBeInTheDocument();
  });

  it("shows an empty state with a link to create a task when there are no tasks", async () => {
    renderApp("/");

    expect(await screen.findByRole("heading", { name: "No tasks yet" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Create the first task" })).toHaveAttribute("href", "/tasks/new");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows the API's message when loading fails, and Try again loads the tasks", async () => {
    let calls = 0;
    server.use(
      http.get("/api/tasks", () => {
        calls += 1;
        if (calls === 1) {
          return HttpResponse.json(
            { error: { code: "INTERNAL_ERROR", message: "Something went wrong on the server" } },
            { status: 500 },
          );
        }
        return HttpResponse.json(wireframeTasks.slice(0, 1));
      }),
    );
    const user = userEvent.setup();
    renderApp("/");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Couldn't load tasks");
    expect(alert).toHaveTextContent("Something went wrong on the server");

    await user.click(within(alert).getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("table", { name: "Tasks" })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeInTheDocument());
    expect(calls).toBe(2);
  });

  it("says the server cannot be reached when the proxy answers 502", async () => {
    server.use(http.get("/api/tasks", () => new HttpResponse("", { status: 502 })));
    renderApp("/");

    expect(await screen.findByRole("alert")).toHaveTextContent("Can't reach the server. Check your connection and try again.");
  });
});
