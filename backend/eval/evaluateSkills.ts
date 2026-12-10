import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { loadConfig } from "../src/config.js";
import { createClassifier, MAX_TITLES_PER_CALL, SkillIdentificationError } from "../src/llm/skills.js";
import { Dataset, percentile, score, type Answer } from "./score.js";

const { values } = parseArgs({
  options: {
    repeats: { type: "string", default: "3" },
    pause: { type: "string", default: "0" },
  },
});
const repeats = Number(values.repeats);
const pauseMs = Number(values.pause);
if (!Number.isInteger(repeats) || repeats < 1 || !Number.isInteger(pauseMs) || pauseMs < 0) {
  throw new Error("--repeats must be a whole number of at least 1, and --pause a whole number of milliseconds");
}

const config = loadConfig({ DATABASE_URL: "unused", ...process.env });
if (!config.LLM_API_KEY) {
  console.error("LLM_API_KEY is not set. Add it to backend/.env to run the live evaluation.");
  process.exit(1);
}

const dataset = Dataset.parse(JSON.parse(await readFile(new URL("skills-dataset.json", import.meta.url), "utf8")));
const skills = dataset.skills.map((skill, index) => ({ id: index + 1, ...skill }));
const titles = dataset.cases.map((testCase) => testCase.title);

const latencies: number[] = [];
const failures: string[] = [];
const timedFetch: typeof fetch = async (input, init) => {
  const started = performance.now();
  try {
    return await fetch(input, init);
  } finally {
    latencies.push(performance.now() - started);
  }
};
const classify = createClassifier(
  { apiKey: config.LLM_API_KEY, model: config.LLM_MODEL, baseUrl: config.LLM_BASE_URL, timeoutMs: config.LLM_TIMEOUT_MS },
  { fetch: timedFetch, log: () => undefined },
);

const runs: Answer[][] = [];
let calls = 0;
for (let repeat = 1; repeat <= repeats; repeat++) {
  if (repeat > 1 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
  const run: Answer[] = [];
  for (let start = 0; start < titles.length; start += MAX_TITLES_PER_CALL) {
    const chunk = titles.slice(start, start + MAX_TITLES_PER_CALL);
    calls += 1;
    try {
      run.push(...(await classify(chunk, skills)));
    } catch (error) {
      if (!(error instanceof SkillIdentificationError)) throw error;
      if (error.reason === "not_configured") {
        console.error(`${config.LLM_MODEL} refused the request: ${error.message}. Check LLM_API_KEY, LLM_MODEL and LLM_BASE_URL.`);
        process.exit(1);
      }
      failures.push(`repeat ${repeat}, titles ${start + 1} to ${start + chunk.length}: ${error.reason}`);
      run.push(...chunk.map(() => null));
    }
  }
  runs.push(run);
}

const report = score(dataset, runs);
const percent = (value: number | null) => (value === null ? "n/a" : `${(value * 100).toFixed(1)}%`);
const show = (answer: Answer) => (answer === null ? "failed" : answer.length === 0 ? "none" : answer.join(", "));
const shorten = (title: string) => (title.length > 80 ? `${title.slice(0, 77)}…` : title);
const milliseconds = (value: number | null) => (value === null ? "n/a" : `${Math.round(value)} ms`);

console.log(`Model ${config.LLM_MODEL}, ${new Date().toISOString().slice(0, 10)}`);
console.log(`${titles.length} titles, ${repeats} repeats, ${calls} classifier calls, ${latencies.length} HTTP requests`);
console.log(
  `Exact match: ${report.exactMatches} of ${report.scoredAnswers} scored answers (${percent(report.exactMatches / report.scoredAnswers)})`,
);
for (const each of report.perSkill) {
  console.log(`${each.skill}: precision ${percent(each.precision)}, recall ${percent(each.recall)}`);
}
console.log(`Failed answers: ${report.failedAnswers} of ${titles.length * repeats}`);
for (const failure of failures) console.log(`  ${failure}`);
console.log(`Latency per HTTP request: median ${milliseconds(percentile(latencies, 0.5))}, 95th percentile ${milliseconds(percentile(latencies, 0.95))}`);
console.log(`Answers that changed between repeats: ${report.changed.length} of ${titles.length} titles`);
for (const each of report.changed) console.log(`  ${shorten(each.title)}: ${each.answers.map(show).join(" | ")}`);
console.log("Ambiguous titles, not scored:");
dataset.cases.forEach((testCase, index) => {
  if (testCase.expected === null) console.log(`  ${shorten(testCase.title)}: ${runs.map((run) => show(run[index] ?? null)).join(" | ")}`);
});
console.log(`Titles with a wrong answer: ${report.misses.length}`);
for (const miss of report.misses) console.log(`  ${shorten(miss.title)}: expected ${show(miss.expected)}, got ${miss.got.map(show).join(" | ")}`);
