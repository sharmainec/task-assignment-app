import { z } from "zod";

export const Dataset = z.strictObject({
  skills: z.array(z.strictObject({ name: z.string().min(1), description: z.string().min(1) })).min(1),
  cases: z
    .array(
      z.strictObject({
        title: z.string().min(1).max(500),
        kind: z.enum(["brief", "frontend", "backend", "both", "ambiguous", "neither", "short", "long", "injection"]),
        expected: z.array(z.string()).nullable(),
      }),
    )
    .min(1),
});

export type Dataset = z.infer<typeof Dataset>;

export type Answer = string[] | null;

export type SkillScore = { skill: string; precision: number | null; recall: number | null };

export type Miss = { title: string; expected: string[]; got: Answer[] };

export type Report = {
  scoredAnswers: number;
  exactMatches: number;
  failedAnswers: number;
  perSkill: SkillScore[];
  misses: Miss[];
  changed: { title: string; answers: Answer[] }[];
};

const key = (answer: Answer): string => (answer === null ? "failed" : [...answer].sort().join("+"));

export function score(dataset: Dataset, runs: Answer[][]): Report {
  const counts = new Map(dataset.skills.map((skill) => [skill.name, { truePositive: 0, falsePositive: 0, falseNegative: 0 }]));
  let scoredAnswers = 0;
  let exactMatches = 0;
  let failedAnswers = 0;
  const misses: Miss[] = [];
  const changed: { title: string; answers: Answer[] }[] = [];

  dataset.cases.forEach((testCase, index) => {
    const answers = runs.map((run) => run[index] ?? null);
    failedAnswers += answers.filter((answer) => answer === null).length;
    if (new Set(answers.map(key)).size > 1) changed.push({ title: testCase.title, answers });
    const expected = testCase.expected;
    if (expected === null) return;

    let missed = false;
    for (const answer of answers) {
      scoredAnswers += 1;
      if (answer !== null && key(answer) === key(expected)) exactMatches += 1;
      else missed = true;
      for (const [skill, count] of counts) {
        const wanted = expected.includes(skill);
        const given = answer?.includes(skill) ?? false;
        if (wanted && given) count.truePositive += 1;
        if (!wanted && given) count.falsePositive += 1;
        if (wanted && !given) count.falseNegative += 1;
      }
    }
    if (missed) misses.push({ title: testCase.title, expected, got: answers });
  });

  const ratio = (part: number, whole: number) => (whole === 0 ? null : part / whole);
  const perSkill = [...counts].map(([skill, count]) => ({
    skill,
    precision: ratio(count.truePositive, count.truePositive + count.falsePositive),
    recall: ratio(count.truePositive, count.truePositive + count.falseNegative),
  }));

  return { scoredAnswers, exactMatches, failedAnswers, perSkill, misses, changed };
}

export function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)] ?? null;
}
