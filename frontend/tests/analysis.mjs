import test from "node:test";
import assert from "node:assert/strict";
import { suites, values } from "../../evals/file_cases.mjs";
import {
  analyzeQuestion,
  compileCondition,
  applyReview,
  runPlan,
  reviewFacts,
} from "../app/files.ts";
for (const { domain, d, cases } of suites) {
  let history = [];
  for (const [q, plan, expected, follow] of cases) {
    test(domain + " · " + q, async () => {
      if (!follow) history = [];
      const { a } = await analyzeQuestion(
        d,
        history,
        q,
        async (task) => (task === "query" ? plan : { kind: "review" }),
        () => {},
      );
      assert.deepEqual(values(a), expected);
      assert.ok(a.verified);
      if (plan.chart === "pie") assert.equal(a.file.mode, "pie");
      history.push({ q, a, ai: true });
    });
  }
}
const { d, cases } = suites[0];
test("one correction only; computed facts replace insight placeholders", async () => {
  let n = 0;
  const { a } = await analyzeQuestion(
    d,
    [],
    "总额",
    async (task, ctx) => {
      if (task === "review") {
        assert.doesNotMatch(ctx, /甲|东区|2026-01-10|销售.csv/);
        return {
          kind: "review",
          insight: "合计 {value}。",
          suggestions: ["下钻", "下钻", "按地区", "按月", "更多"],
        };
      }
      if (!n++)
        return { kind: "query", spec: { metric: "不存在", op: "总和" } };
      assert.ok(JSON.parse(ctx).correction);
      return cases[0][1];
    },
    () => {},
  );
  assert.equal(a.insight, "合计 11。");
  assert.equal(a.retries, 1);
  assert.equal(a.suggestions.length, 3);
});
test("reject malformed conditions, nonnumeric comparisons and excessive nesting", () => {
  for (const c of [
    { any: [] },
    { not: null },
    { field: "地区", op: "gt", value: 1 },
    { field: "地区", op: "eval", value: "alert()" },
    { all: [{ field: "不存在", op: "empty" }] },
  ])
    assert.throws(() => compileCondition(d, c));
});
test("review failure keeps the verified calculation and a second disagreement stops", async () => {
  const result = await analyzeQuestion(
    d,
    [],
    "测试",
    async (t) => {
      if (t === "review") throw Error("quota");
      return cases[0][1];
    },
    () => {},
  );
  assert.equal(values(result.a), 11);
  let n = 0;
  await assert.rejects(
    analyzeQuestion(
      d,
      [],
      "测试",
      async (t) => {
        if (t === "review") return { kind: "repair", message: "口径不符" };
        n++;
        return cases[0][1];
      },
      () => {},
    ),
  );
  assert.equal(n, 2);
});
test("untrusted prose and private group names", async () => {
  const a = await runPlan(d, [], cases[6][1]);
  assert.doesNotMatch(JSON.stringify(reviewFacts(a).stats), /东区/);
  for (const insight of ["总额 999", "{invalid}", "<script>"])
    applyReview(a, { kind: "review", insight }, "");
  assert.equal(a.insight, undefined);
  applyReview(a, { kind: "review", insight: "{maxGroup}最高，为{max}。" }, "");
  assert.equal(a.insight, "东区最高，为6。");
});
test("nested plan preserves predicates and chart", async () => {
  const { d, cases } = suites[0];
  const [q, plan, expected] = cases.find(([, p]) => p.where?.any);
  const { a } = await analyzeQuestion(
    d,
    [],
    q,
    async (task) =>
      task === "query" ? { kind: "plan", spec: plan } : { kind: "review" },
    () => {},
  );
  assert.deepEqual(values(a), expected);
});
