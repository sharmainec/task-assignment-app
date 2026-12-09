export type TaskStatus = "To-do" | "In Progress" | "Done";

export type Skill = { id: number; name: string };

export type DeveloperRef = { id: number; name: string };

export type Developer = DeveloperRef & { skills: Skill[] };

export type AssignedTask = { id: number; title: string; status: TaskStatus };

export type DeveloperDetail = Developer & { tasks: AssignedTask[] };

export type SkillDetail = Skill & { developers: DeveloperRef[] };

export type Task = {
  id: number;
  title: string;
  status: TaskStatus;
  skills: Skill[];
  assignee: DeveloperRef | null;
  createdAt: Date;
  updatedAt: Date;
};
