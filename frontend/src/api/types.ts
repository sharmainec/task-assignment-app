export const TASK_STATUSES = ["To-do", "In Progress", "Done"] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export type Skill = { id: number; name: string };

export type SkillSource = "user" | "llm";

export type DeveloperRef = { id: number; name: string };

export type Developer = DeveloperRef & { skills: Skill[] };

export type Task = {
  id: number;
  title: string;
  status: TaskStatus;
  skills: Skill[];
  assignee: DeveloperRef | null;
  parentId: number | null;
  skillSource: SkillSource;
  createdAt: string;
  updatedAt: string;
};

export type TaskTree = Task & { subtasks: TaskTree[] };

export type TaskChange = { assigneeId: number | null } | { status: TaskStatus };

export type CreateTaskBody = { title: string; skillIds: number[]; subtasks: CreateTaskBody[] };
