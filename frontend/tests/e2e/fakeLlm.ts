import { createServer, type Server } from "node:http";

export const FAKE_LLM_PORT = 3101;

type ChatRequest = { messages: { role: string; content: string }[] };

function skillsFor(title: string): string[] {
  const skills: string[] = [];
  if (/\b(page|form|button|browser)\b/i.test(title)) skills.push("Frontend");
  if (/\b(API|database|query|server|log)\b/i.test(title)) skills.push("Backend");
  return skills;
}

export function startFakeLlm(): Promise<Server> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => (body += chunk.toString()));
    req.on("end", () => {
      if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
        res.writeHead(404).end();
        return;
      }
      const request = JSON.parse(body) as ChatRequest;
      const { titles } = JSON.parse(request.messages.at(-1)!.content) as { titles: string[] };
      const content = JSON.stringify({ results: titles.map((title) => ({ skills: skillsFor(title) })) });
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] }));
    });
  });
  return new Promise((resolve) => server.listen(FAKE_LLM_PORT, () => resolve(server)));
}
