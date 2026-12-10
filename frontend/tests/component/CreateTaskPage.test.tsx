import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import type { CreateTaskBody, Task, TaskTree } from "../../src/api/types";
import { renderApp } from "./renderApp";
import { backend, frontend, server, task } from "./server";

type Recorded = { posts: unknown[]; skillLoads: number };

function serve(post: (body: CreateTaskBody) => Promise<Response> | Response): Recorded {
  const tasks: Task[] = [];
  const recorded: Recorded = { posts: [], skillLoads: 0 };
  server.use(
    http.get("/api/tasks", () => HttpResponse.json(tasks)),
    http.get("/api/skills", () => {
      recorded.skillLoads += 1;
      return HttpResponse.json([backend, frontend]);
    }),
    http.post("/api/tasks", async ({ request }) => {
      const body = (await request.json()) as CreateTaskBody;
      recorded.posts.push(body);
      const response = await post(body);
      if (response.ok) tasks.push(...flatten((await response.clone().json()) as TaskTree));
      return response;
    }),
  );
  return recorded;
}

function flatten({ subtasks, ...each }: TaskTree): Task[] {
  return [each, ...subtasks.flatMap(flatten)];
}

function tree(body: CreateTaskBody, parentId: number | null, nextId: { value: number }): TaskTree {
  const id = nextId.value++;
  const skills = [backend, frontend].filter((skill) => body.skillIds.includes(skill.id));
  return { ...task({ id, title: body.title, skills, parentId }), subtasks: body.subtasks.map((each) => tree(each, id, nextId)) };
}

function created(body: CreateTaskBody): Response {
  return HttpResponse.json(tree(body, null, { value: 7 }), { status: 201 });
}

async function openForm() {
  const user = userEvent.setup();
  renderApp("/tasks/new");
  await screen.findByRole("checkbox", { name: "Frontend" });
  return { user, title: screen.getByRole("textbox", { name: "Title" }), save: screen.getByRole("button", { name: "Save" }) };
}

describe("create task page", () => {
  it("offers a title and the skills from the API, and no assignee", async () => {
    serve(created);
    await openForm();

    const skills = screen.getByRole("group", { name: "Required skills (optional)" });
    expect(within(skills).getAllByRole("checkbox").map((box) => box.closest("label")?.textContent)).toEqual(["Backend", "Frontend"]);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByText(/assignee/i)).not.toBeInTheDocument();
  });

  it("sends the trimmed title and chosen skill ids, then shows the new task in the list", async () => {
    const recorded = serve(created);
    const { user, title, save } = await openForm();

    await user.type(title, "  Build the homepage  ");
    await user.click(screen.getByRole("checkbox", { name: "Frontend" }));
    const regionsBeforeSave = screen.getAllByRole("status");
    await user.click(save);

    expect(await screen.findByRole("heading", { level: 1, name: "Tasks" })).toBeInTheDocument();
    expect(recorded.posts).toEqual([{ title: "Build the homepage", skillIds: [1], subtasks: [] }]);
    expect(screen.getByText("Task created: Build the homepage", { ignore: '[role="status"]' })).toBeVisible();
    const announcer = screen.getByText("Task created: Build the homepage", { selector: '[role="status"]' });
    expect(regionsBeforeSave).toContain(announcer);
    expect(await screen.findByRole("cell", { name: "Build the homepage" })).toBeInTheDocument();
  });

  it("creates a task without skills", async () => {
    const recorded = serve(created);
    const { user, title } = await openForm();

    await user.type(title, "Write the release notes{Enter}");

    await screen.findByRole("heading", { level: 1, name: "Tasks" });
    expect(recorded.posts).toEqual([{ title: "Write the release notes", skillIds: [], subtasks: [] }]);
  });

  it("shows the created message only once", async () => {
    serve(created);
    const { user, title } = await openForm();
    await user.type(title, "Write docs{Enter}");
    await screen.findByText("Task created: Write docs", { ignore: '[role="status"]' });

    await user.click(screen.getByRole("link", { name: "New task" }));
    await user.click(await screen.findByRole("link", { name: "Cancel" }));

    await screen.findByRole("cell", { name: "Write docs" });
    expect(screen.queryByText(/Task created/, { ignore: '[role="status"]' })).not.toBeInTheDocument();
  });

  it.each([
    ["blank", "   ", "Enter a title."],
    ["too long", "a".repeat(501), "Use 500 characters or fewer."],
  ])("stops a %s title before sending, explains it, and moves focus to the field", async (_name, text, message) => {
    const recorded = serve(created);
    const { user, title, save } = await openForm();

    if (text.trim()) await user.click(title);
    if (text.trim()) await user.paste(text);
    else await user.type(title, text);
    await user.click(save);

    expect(title).toHaveAttribute("aria-invalid", "true");
    expect(title).toHaveAccessibleDescription(expect.stringContaining(message) as string);
    expect(title).toHaveFocus();
    expect(recorded.posts).toEqual([]);

    await user.click(screen.getByRole("checkbox", { name: "Frontend" }));
    expect(title).toHaveAttribute("aria-invalid", "true");
    await user.type(title, "x");
    expect(title).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByText(message)).not.toBeInTheDocument();
  });

  it("sends one request when Save is clicked twice and Enter is pressed during the save", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const recorded = serve(async (body) => {
      await gate;
      return created(body);
    });
    const { user, title, save } = await openForm();

    await user.type(title, "Build the homepage");
    await user.dblClick(save);
    await user.type(title, "{Enter}");
    expect(save).toHaveTextContent("Saving…");
    expect(save).toHaveAttribute("aria-disabled", "true");

    release();
    await screen.findByRole("heading", { level: 1, name: "Tasks" });
    expect(recorded.posts).toHaveLength(1);
  });

  it("locks the form while a save runs, so nothing typed or chosen then is lost", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const recorded = serve(async (body) => {
      await gate;
      return created(body);
    });
    const { user, title, save } = await openForm();

    await user.type(title, "Build the homepage");
    await user.click(save);
    await waitFor(() => expect(recorded.posts).toHaveLength(1));

    expect(title).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "Frontend" })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Add Subtask/ })).toBeDisabled();
    await user.type(title, " later");
    expect(title).toHaveValue("Build the homepage");

    const cancel = screen.getByRole("link", { name: "Cancel" });
    expect(cancel).toHaveAttribute("aria-disabled", "true");
    await user.click(cancel);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("Create Task(s)");

    release();
    await screen.findByRole("heading", { level: 1, name: "Tasks" });
    expect(recorded.posts).toEqual([{ title: "Build the homepage", skillIds: [], subtasks: [] }]);
  });

  it("unlocks the form when a save fails", async () => {
    serve(() => HttpResponse.json({ error: { code: "INTERNAL_ERROR", message: "Something broke" } }, { status: 500 }));
    const { user, title, save } = await openForm();

    await user.type(title, "Build the homepage");
    await user.click(save);

    expect(await screen.findByText("Something broke")).toBeVisible();
    expect(title).toBeEnabled();
    expect(screen.getByRole("link", { name: "Cancel" })).toHaveAttribute("aria-disabled", "false");
  });

  it.each([
    ["a null issue", [null], "Request is not valid"],
    ["an issue without a message", [{ path: "title" }], "Request is not valid"],
    ["an issue whose message is not text", [{ path: "title", message: 5 }], "Request is not valid"],
    ["an issue without a path", [{ message: "Too long" }], "Too long"],
  ])("shows a message at the top of the form for %s", async (_name, issues, expected) => {
    serve(() =>
      HttpResponse.json({ error: { code: "VALIDATION_ERROR", message: "Request is not valid", details: { issues } } }, { status: 400 }),
    );
    const { user, title, save } = await openForm();

    await user.type(title, "Looks fine");
    await user.click(save);

    expect(await screen.findByRole("alert")).toHaveTextContent(expected);
    expect(title).not.toHaveAttribute("aria-invalid", "true");
    expect(title).toHaveValue("Looks fine");
  });

  it.each([
    ["VALIDATION_ERROR", 400, { issues: "not a list" }],
    ["UNKNOWN_SKILL", 422, { skillIds: "not a list" }],
  ])("shows the API's message when %s details have an unexpected shape", async (code, status, details) => {
    serve(() => HttpResponse.json({ error: { code, message: "The server refused the task", details } }, { status }));
    const { user, title, save } = await openForm();

    await user.type(title, "Looks fine");
    await user.click(screen.getByRole("checkbox", { name: "Frontend" }));
    await user.click(save);

    expect(
      await screen.findByText(code === "UNKNOWN_SKILL" ? /Some of the chosen skills no longer exist/ : "The server refused the task"),
    ).toBeVisible();
    expect(title).toHaveValue("Looks fine");
  });

  it("shows the API's validation message on the title field", async () => {
    serve(() =>
      HttpResponse.json(
        { error: { code: "VALIDATION_ERROR", message: "Request is not valid", details: { issues: [{ path: "title", message: "Must not be blank" }] } } },
        { status: 400 },
      ),
    );
    const { user, title, save } = await openForm();

    await user.type(title, "Looks fine");
    await user.click(save);

    await waitFor(() => expect(title).toHaveAccessibleDescription(expect.stringContaining("Must not be blank") as string));
    expect(title).toHaveFocus();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("when a chosen skill no longer exists, unticks it, reloads the skills and asks again", async () => {
    const recorded = serve(() =>
      HttpResponse.json({ error: { code: "UNKNOWN_SKILL", message: "Skill 1 does not exist", details: { skillIds: [1] } } }, { status: 422 }),
    );
    const { user, title, save } = await openForm();

    await user.type(title, "Build the homepage");
    await user.click(screen.getByRole("checkbox", { name: "Backend" }));
    await user.click(screen.getByRole("checkbox", { name: "Frontend" }));
    await user.click(save);

    const skills = screen.getByRole("group", { name: "Required skills (optional)" });
    await waitFor(() => expect(skills).toHaveAccessibleDescription(expect.stringContaining("Some of the chosen skills no longer exist") as string));
    expect(screen.getByRole("checkbox", { name: "Frontend" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Backend" })).toBeChecked();
    await waitFor(() => expect(recorded.skillLoads).toBe(2));
    expect(title).toHaveValue("Build the homepage");
  });

  it("keeps the draft when the server cannot be reached, and a second try succeeds", async () => {
    let calls = 0;
    const recorded = serve((body) => {
      calls += 1;
      return calls === 1 ? HttpResponse.error() : created(body);
    });
    const { user, title, save } = await openForm();

    await user.type(title, "Build the homepage");
    await user.click(screen.getByRole("checkbox", { name: "Frontend" }));
    await user.click(save);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Can't reach the server. Check your connection and try again.");
    expect(alert).toHaveFocus();
    expect(title).toHaveValue("Build the homepage");
    expect(screen.getByRole("checkbox", { name: "Frontend" })).toBeChecked();
    expect(save).toHaveTextContent("Save");

    await user.click(save);
    await screen.findByRole("heading", { level: 1, name: "Tasks" });
    expect(recorded.posts).toHaveLength(2);
  });

  it("explains that skills left empty are identified from the title", async () => {
    serve(created);
    await openForm();

    expect(screen.getByRole("group", { name: "Required skills (optional)" })).toHaveAccessibleDescription(
      expect.stringContaining("Leave this empty and skills are identified from the title when you save.") as string,
    );
  });

  it.each([
    ["a task has no skills", [], true],
    ["every task has skills", ["Frontend"], false],
  ])("while saving, announces skill identification only when %s", async (_case, chosen, announced) => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    serve(async (body) => {
      await gate;
      return created(body);
    });
    const { user, title, save } = await openForm();

    await user.type(title, "Build the homepage");
    for (const name of chosen) await user.click(screen.getByRole("checkbox", { name }));
    await user.click(save);

    expect(save).toHaveTextContent("Saving…");
    const announcements = screen.getAllByRole("status").map((region) => region.textContent);
    expect(announcements.includes("Saving and identifying skills…")).toBe(announced);
    release();
    await screen.findByRole("heading", { level: 1, name: "Tasks" });
  });

  it("when skills can't be identified, shows the server's reason, keeps the draft, and saves once skills are chosen", async () => {
    const recorded = serve((body) =>
      body.skillIds.length === 0
        ? HttpResponse.json(
            {
              error: {
                code: "SKILL_IDENTIFICATION_UNAVAILABLE",
                message: "Too many requests to the skill service. Wait a minute and try again, or choose skills yourself.",
                details: { reason: "rate_limited" },
              },
            },
            { status: 503 },
          )
        : created(body),
    );
    const { user, title, save } = await openForm();

    await user.type(title, "Build the homepage");
    await user.click(save);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Too many requests to the skill service. Wait a minute and try again, or choose skills yourself.");
    expect(alert).toHaveFocus();
    expect(title).toHaveValue("Build the homepage");
    expect(save).toHaveTextContent("Save");

    await user.click(screen.getByRole("checkbox", { name: "Frontend" }));
    await user.click(save);
    await screen.findByRole("heading", { level: 1, name: "Tasks" });
    expect(recorded.posts).toHaveLength(2);
  });

  it("when skills fail to load, offers Try again and still allows saving without skills", async () => {
    let skillCalls = 0;
    const recorded = serve(created);
    server.use(
      http.get("/api/skills", () => {
        skillCalls += 1;
        return skillCalls === 1
          ? HttpResponse.json({ error: { code: "INTERNAL_ERROR", message: "Something went wrong" } }, { status: 500 })
          : HttpResponse.json([backend, frontend]);
      }),
    );
    const user = userEvent.setup();
    renderApp("/tasks/new");

    expect(await screen.findByText("Couldn't load skills. You can still save the task without skills.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("checkbox", { name: "Frontend" })).toBeInTheDocument();

    await user.type(screen.getByRole("textbox", { name: "Title" }), "Write docs{Enter}");
    await screen.findByRole("heading", { level: 1, name: "Tasks" });
    expect(recorded.posts).toEqual([{ title: "Write docs", skillIds: [], subtasks: [] }]);
  });
});

describe("create task page with subtasks", () => {
  function box(name: string): HTMLElement {
    return screen.getByRole("group", { name });
  }

  function titleIn(name: string): HTMLElement {
    return within(box(name)).getAllByRole("textbox", { name: "Title" })[0]!;
  }

  function addSubtaskTo(name: string): HTMLElement {
    return within(box(name)).getByRole("button", { name: `Add Subtask to ${name}` });
  }

  function legends(): string[] {
    return screen.getAllByRole("group", { name: /^(Task|Subtask) / }).map((group) => group.querySelector("legend")!.textContent);
  }

  it("matches the wireframe: one task box with Add Subtask and one Save button", async () => {
    serve(created);
    await openForm();

    expect(screen.getByRole("heading", { level: 1, name: "Create Task(s)" })).toBeInTheDocument();
    expect(legends()).toEqual(["Task 1"]);
    expect(addSubtaskTo("Task 1")).toHaveTextContent(/^Add Subtask/);
    expect(screen.queryByRole("button", { name: /^Remove/ })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Save" })).toHaveLength(1);
  });

  it("builds nested subtasks, moves focus to each new title, and sends the whole tree in one request", async () => {
    const recorded = serve(created);
    const { user, title } = await openForm();

    await user.type(title, "Launch the profile page");
    await user.click(screen.getByRole("checkbox", { name: "Frontend" }));
    await user.click(addSubtaskTo("Task 1"));
    expect(titleIn("Subtask 1.1")).toHaveFocus();
    await user.keyboard("Design the form");
    await user.click(addSubtaskTo("Task 1"));
    await user.keyboard("Build the API");
    await user.click(within(box("Subtask 1.2")).getAllByRole("checkbox", { name: "Backend" })[0]!);
    await user.click(addSubtaskTo("Subtask 1.2"));
    expect(titleIn("Subtask 1.2.1")).toHaveFocus();
    await user.keyboard("Write the query");

    expect(legends()).toEqual(["Task 1", "Subtask 1.1", "Subtask 1.2", "Subtask 1.2.1"]);
    await user.click(screen.getByRole("button", { name: "Save" }));

    await screen.findByRole("heading", { level: 1, name: "Tasks" });
    expect(recorded.posts).toEqual([
      {
        title: "Launch the profile page",
        skillIds: [1],
        subtasks: [
          { title: "Design the form", skillIds: [], subtasks: [] },
          { title: "Build the API", skillIds: [2], subtasks: [{ title: "Write the query", skillIds: [], subtasks: [] }] },
        ],
      },
    ]);
    expect(screen.getByText("Task created: Launch the profile page, with 3 subtasks", { ignore: '[role="status"]' })).toBeVisible();
    expect(await screen.findByRole("cell", { name: "Write the query, subtask of Build the API" })).toBeInTheDocument();
  });

  it("removes a subtask with its own subtasks, renumbers the rest, and returns focus to the parent's Add Subtask", async () => {
    const recorded = serve(created);
    const { user, title } = await openForm();

    await user.type(title, "Root");
    await user.click(addSubtaskTo("Task 1"));
    await user.keyboard("First");
    await user.click(addSubtaskTo("Subtask 1.1"));
    await user.keyboard("Below first");
    await user.click(addSubtaskTo("Task 1"));
    await user.keyboard("Second");

    await user.click(within(box("Subtask 1.1")).getByRole("button", { name: "Remove Subtask 1.1" }));

    expect(legends()).toEqual(["Task 1", "Subtask 1.1"]);
    expect(titleIn("Subtask 1.1")).toHaveValue("Second");
    expect(addSubtaskTo("Task 1")).toHaveFocus();

    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("heading", { level: 1, name: "Tasks" });
    expect(recorded.posts).toEqual([
      { title: "Root", skillIds: [], subtasks: [{ title: "Second", skillIds: [], subtasks: [] }] },
    ]);
  });

  it("checks every subtask's title before sending and moves focus to the first one to fix", async () => {
    const recorded = serve(created);
    const { user, title, save } = await openForm();

    await user.type(title, "Root");
    await user.click(addSubtaskTo("Task 1"));
    await user.keyboard("Fine");
    await user.click(addSubtaskTo("Subtask 1.1"));
    await user.click(addSubtaskTo("Task 1"));
    await user.click(save);

    expect(recorded.posts).toEqual([]);
    expect(titleIn("Task 1")).toHaveAttribute("aria-invalid", "false");
    expect(titleIn("Subtask 1.1")).toHaveAttribute("aria-invalid", "false");
    expect(titleIn("Subtask 1.1.1")).toHaveAttribute("aria-invalid", "true");
    expect(titleIn("Subtask 1.2")).toHaveAttribute("aria-invalid", "true");
    expect(titleIn("Subtask 1.1.1")).toHaveFocus();

    await user.keyboard("Now filled");
    expect(titleIn("Subtask 1.1.1")).toHaveAttribute("aria-invalid", "false");
    expect(titleIn("Subtask 1.2")).toHaveAttribute("aria-invalid", "true");
  });

  it("shows an API validation error on the subtask its path names", async () => {
    serve(() =>
      HttpResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Request is not valid",
            details: { issues: [{ path: "subtasks.1.subtasks.0.title", message: "Must not be blank" }] },
          },
        },
        { status: 400 },
      ),
    );
    const { user, title, save } = await openForm();

    await user.type(title, "Root");
    await user.click(addSubtaskTo("Task 1"));
    await user.keyboard("First");
    await user.click(addSubtaskTo("Task 1"));
    await user.keyboard("Second");
    await user.click(addSubtaskTo("Subtask 1.2"));
    await user.keyboard("Deep");
    await user.click(save);

    await waitFor(() => expect(titleIn("Subtask 1.2.1")).toHaveAccessibleDescription(expect.stringContaining("Must not be blank") as string));
    expect(titleIn("Subtask 1.2.1")).toHaveFocus();
    expect(titleIn("Subtask 1.1")).toHaveAttribute("aria-invalid", "false");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows an API error with no field, such as too many tasks, at the top of the form", async () => {
    serve(() =>
      HttpResponse.json(
        {
          error: {
            code: "VALIDATION_ERROR",
            message: "Request is not valid",
            details: { issues: [{ path: "subtasks", message: "A request can create at most 100 tasks, counting subtasks" }] },
          },
        },
        { status: 400 },
      ),
    );
    const { user, title, save } = await openForm();

    await user.type(title, "Root");
    await user.click(save);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("A request can create at most 100 tasks, counting subtasks");
    expect(alert).toHaveFocus();
  });

  it("marks the unknown skill on the subtask that chose it and keeps every title", async () => {
    serve(() =>
      HttpResponse.json({ error: { code: "UNKNOWN_SKILL", message: "Skill 2 does not exist", details: { skillIds: [2] } } }, { status: 422 }),
    );
    const { user, title, save } = await openForm();

    await user.type(title, "Root");
    await user.click(within(box("Task 1")).getAllByRole("checkbox", { name: "Frontend" })[0]!);
    await user.click(addSubtaskTo("Task 1"));
    await user.keyboard("Child");
    await user.click(within(box("Subtask 1.1")).getByRole("checkbox", { name: "Backend" }));
    await user.click(save);

    const childSkills = within(box("Subtask 1.1")).getByRole("group", { name: "Required skills (optional)" });
    await waitFor(() => expect(childSkills).toHaveAccessibleDescription(expect.stringContaining("Some of the chosen skills no longer exist") as string));
    expect(within(box("Subtask 1.1")).getByRole("checkbox", { name: "Backend" })).not.toBeChecked();
    const rootSkills = within(box("Task 1")).getAllByRole("group", { name: "Required skills (optional)" })[0]!;
    expect(rootSkills).not.toHaveAccessibleDescription(expect.stringContaining("no longer exist") as string);
    expect(within(box("Task 1")).getAllByRole("checkbox", { name: "Frontend" })[0]).toBeChecked();
    expect([titleIn("Task 1"), titleIn("Subtask 1.1")].map((input) => (input as HTMLInputElement).value)).toEqual(["Root", "Child"]);
  });

  it("keeps every subtask when the server cannot be reached", async () => {
    serve(() => HttpResponse.error());
    const { user, title, save } = await openForm();

    await user.type(title, "Root");
    await user.click(addSubtaskTo("Task 1"));
    await user.keyboard("Child");
    await user.click(addSubtaskTo("Subtask 1.1"));
    await user.keyboard("Grandchild");
    await user.click(save);

    expect(await screen.findByRole("alert")).toHaveTextContent("Can't reach the server.");
    expect(legends()).toEqual(["Task 1", "Subtask 1.1", "Subtask 1.1.1"]);
    expect(titleIn("Subtask 1.1.1")).toHaveValue("Grandchild");
  });

  it("stops offering Add Subtask at the tenth level", async () => {
    serve(created);
    const { user } = await openForm();

    let name = "Task 1";
    let number = "1";
    for (let level = 2; level <= 10; level++) {
      await user.click(addSubtaskTo(name));
      number = `${number}.1`;
      name = `Subtask ${number}`;
    }

    expect(legends()).toHaveLength(10);
    expect(within(box(name)).queryByRole("button", { name: /^Add Subtask/ })).not.toBeInTheDocument();
    expect(within(box(name)).getByRole("button", { name: `Remove ${name}` })).toBeInTheDocument();
  });
});
