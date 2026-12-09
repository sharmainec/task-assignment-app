export type TaskStatus = "To-do" | "In Progress" | "Done";

export type Skill = { id: number; name: string };

export type DeveloperRef = { id: number; name: string };

export type Developer = DeveloperRef & { skills: Skill[] };

export type AssignedTask = { id: number; title: string; status: TaskStatus };

export type DeveloperDetail = Developer & { tasks: AssignedTask[] };

export type SkillDetail = Skill & { developers: DeveloperRef[] };
