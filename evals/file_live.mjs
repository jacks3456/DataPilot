// Opt-in end-to-end benchmark. Uses synthetic fixtures only, never the public daily quota.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { suites, values } from "./file_cases.mjs";
import { analyzeQuestion, unwrapModel } from "../frontend/app/files.ts";
const key = process.env.DEEPSEEK_API_KEY;
if (!key || !process.argv.includes("--live"))
  throw Error("Set DEEPSEEK_API_KEY and pass --live to run a paid evaluation.");
const source = readFileSync(
  new URL("../backend/app/main.py", import.meta.url),
  "utf8",
);
const prompts = Object.fromEntries(
  [...source.matchAll(/^(FILE(?:_\w+)?_PROMPT) = """([\s\S]*?)"""/gm)].map(
    (m) => [m[1], m[2]],
  ),
);
let calls = 0,
  input = 0,
  output = 0,
  passed = 0;
const times = [];
const count = Number(process.argv[process.argv.indexOf("--live") + 1] ?? 1);
if (!Number.isInteger(count) || count < 1 || count > suites.length)
  throw Error("Expected 1–10 suites");
for (const { domain, d, cases } of suites.slice(0, count)) {
  let history = [];
  for (const [question, plan, expected, follow] of cases) {
    if (!follow) history = [];
    const start = performance.now();
    const ask = async (task, context) => {
      const prompt =
        prompts[
          task === "query"
            ? "FILE_PROMPT"
            : "FILE_" + task.toUpperCase() + "_PROMPT"
        ];
      if (!prompt) throw Error("Missing prompt");
      calls++;
      const r = await fetch("https://api.deepseek.com/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(40000),
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + key,
        },
        body: JSON.stringify({
          model: "deepseek-flash",
          temperature: 0,
          max_tokens: 1000,
          thinking: { type: "disabled" },
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: prompt },
            {
              role: "user",
              content: JSON.stringify({
                task: task === "query" ? "plan" : task,
                question,
                context,
              }),
            },
          ],
        }),
      });
      if (!r.ok) throw Error("Model HTTP " + r.status);
      const data = await r.json();
      input += data.usage?.prompt_tokens ?? 0;
      output += data.usage?.completion_tokens ?? 0;
      return unwrapModel(JSON.parse(data.choices[0].message.content));
    };
    try {
      const { a, plan: actual } = await analyzeQuestion(
        d,
        history,
        question,
        ask,
        () => {},
      );
      const got = values(a);
      const ok =
        isDeepStrictEqual(got, expected) &&
        (!plan.chart || a.file.mode === plan.chart);
      if (ok) passed++;
      history.push({ q: question, a, ai: true });
      console.log(
        JSON.stringify({
          domain,
          question,
          ok,
          got,
          retries: a.retries,
          insight: a.insight,
          suggestions: a.suggestions?.length,
          ...(!ok ? { expected, actual } : {}),
        }),
      );
    } catch (e) {
      console.log(
        JSON.stringify({
          domain,
          question,
          ok: false,
          error: e.message.slice(0, 140),
        }),
      );
    }
    times.push(Math.round(performance.now() - start));
  }
}
times.sort((a, b) => a - b);
const percentile = (p) => times[Math.ceil(times.length * p) - 1];
console.log(
  JSON.stringify({
    passed,
    total: times.length,
    calls,
    input,
    output,
    p50ms: percentile(0.5),
    p95ms: percentile(0.95),
  }),
);
if (passed !== times.length) process.exitCode = 1;
