import test from "node:test";
import assert from "node:assert/strict";
import { presentation, cell } from "../app/model.ts";

const a = {
  plan: {
    metric: "net_sales",
    start: "2025-01-01",
    end: "2026-01-01",
    group_by: ["month"],
  },
  rows: [{ month: "2025-01-01", net_sales: 12345 }],
  unit: "分",
};
test("dates and amounts", () => {
  const view = presentation(a);
  assert.equal(view.mode, "line");
  assert.deepEqual(view.labels, ["1月"]);
  assert.equal(view.numbers[0], 123.45);
  assert.equal(cell(a.rows[0], "net_sales", a), "123.45 元");
});
test("number, bar and fallback table", () => {
  for (const [group_by, expected] of [
    [[], "number"],
    [["region"], "bar"],
    [["region", "month"], "table"],
  ]) {
    assert.equal(
      presentation({ ...a, plan: { ...a.plan, group_by } }).mode,
      expected,
    );
  }
  assert.equal(presentation({ ...a, truncated: true }).mode, "table");
});
test("signed changes and undefined contribution", () => {
  const d = {
    ...a,
    plan: { ...a.plan, analysis: "delta", group_by: ["channel"] },
    rows: [{ channel: "搜索", delta: -102, contribution_pct: null }],
  };
  assert.equal(presentation(d).numbers[0], -1.02);
  assert.equal(cell(d.rows[0], "contribution_pct", d), "—");
});
test("week labels stay inside the selection", () => {
  const weekly = {
    ...a,
    plan: {
      ...a.plan,
      start: "2025-06-01",
      end: "2025-07-01",
      group_by: ["week"],
    },
    rows: ["2025-05-26", "2025-06-02", "2025-06-30"].map((week) => ({
      week,
      net_sales: 100,
    })),
  };
  assert.deepEqual(presentation(weekly).labels, [
    "06-01",
    "06-02~06-08",
    "06-30",
  ]);
});
