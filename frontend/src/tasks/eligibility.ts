import type { Developer, DeveloperRef, Skill } from "../api/types";

export function isQualified(developer: Developer, required: Skill[]): boolean {
  const has = new Set(developer.skills.map((skill) => skill.id));
  return required.every((skill) => has.has(skill.id));
}

export function assigneeOptions(developers: Developer[], required: Skill[], current: DeveloperRef | null): DeveloperRef[] {
  const options: DeveloperRef[] = developers.filter(
    (developer) => developer.id === current?.id || isQualified(developer, required),
  );
  if (current && !options.some((developer) => developer.id === current.id)) options.push(current);
  return options;
}
