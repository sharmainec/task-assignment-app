export type TaskStatus = "To-do" | "In Progress" | "Done";

export type Skill = { id: number; name: string };

export type DeveloperRef = { id: number; name: string };

export type Task = {
  id: number;
  title: string;
  status: TaskStatus;
  skills: Skill[];
  assignee: DeveloperRef | null;
  createdAt: string;
  updatedAt: string;
};
