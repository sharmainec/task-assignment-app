import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { App } from "../../src/App";

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <App />
    </MemoryRouter>,
  );
}

describe("app layout and routes", () => {
  it("shows the task list at the root with navigation to both pages", () => {
    renderAt("/");

    expect(screen.getByRole("heading", { level: 1, name: "Tasks" })).toBeInTheDocument();
    const nav = screen.getByRole("navigation", { name: "Main" });
    expect(nav).toContainElement(screen.getByRole("link", { name: "Tasks" }));
    expect(nav).toContainElement(screen.getByRole("link", { name: "New task" }));
    expect(screen.getByRole("link", { name: "Tasks" })).toHaveAttribute("aria-current", "page");
  });

  it("opens the task creation page from the New task link", async () => {
    const user = userEvent.setup();
    renderAt("/");

    await user.click(screen.getByRole("link", { name: "New task" }));

    expect(screen.getByRole("heading", { level: 1, name: "Create task" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Tasks" })).not.toHaveAttribute("aria-current");
  });

  it("returns to the task list from the brand link", async () => {
    const user = userEvent.setup();
    renderAt("/tasks/new");

    await user.click(screen.getByRole("link", { name: "Task Assignment" }));

    expect(screen.getByRole("heading", { level: 1, name: "Tasks" })).toBeInTheDocument();
  });

  it("shows a not found page with a way back for an unknown path", async () => {
    const user = userEvent.setup();
    renderAt("/no/such/page");

    expect(screen.getByRole("heading", { level: 1, name: "Page not found" })).toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "Go to tasks" }));
    expect(screen.getByRole("heading", { level: 1, name: "Tasks" })).toBeInTheDocument();
  });

  it("offers a skip link as the first focusable element, pointing at the main content", async () => {
    const user = userEvent.setup();
    renderAt("/");

    await user.tab();

    const skip = screen.getByRole("link", { name: "Skip to main content" });
    expect(skip).toHaveFocus();
    expect(skip).toHaveAttribute("href", "#main");
    expect(screen.getByRole("main")).toHaveAttribute("id", "main");
  });
});
