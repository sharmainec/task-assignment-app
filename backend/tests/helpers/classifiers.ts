import type { Classify } from "../../src/llm/skills.js";

export const findsNoSkills: Classify = (titles) => Promise.resolve(titles.map(() => []));
