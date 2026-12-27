import assert from "node:assert/strict";
import test from "node:test";
import { analyze, loadFile, dataset } from "../app/files.ts";
import { responseData } from "../app/stream.ts";
const doc = dataset("销售.csv", [
  ["日期", "地区", "金额", "产品"],
  ["2025-01-02", "华东", "1,200", "a"],
  ["2025-01-03", "华东", "100", "b"],
  ["2025-02-03", "华南", 300, "a"],
  ["2025-02-04", "华南", "", "b"],
]);
test("overview, values and missing cells", () => {
  assert.equal(analyze(doc, "缺失值").rows[2].missing, 1);
  assert.equal(analyze(doc, "金额平均值").rows[0].value, 1600 / 3);
  assert.equal(analyze(doc, "统计行数").rows[0].value, 4);
  assert.equal(analyze(doc, "按月统计金额总和").file.mode, "line");
  assert.deepEqual(analyze(doc, "按地区统计金额总和").rows, [
    { label: "华东", value: 1300 },
    { label: "华南", value: 300 },
  ]);
});
test("follow ups inherit filters and grouping", () => {
  const a = analyze(doc, "按产品统计金额总和");
  const b = analyze(doc, "只看华东", a.file.spec);
  assert.equal(b.rows[0].value, 1200);
  assert.equal(analyze(doc, "改成平均值", b.file.spec).rows[1].value, 100);
  assert.equal(analyze(doc, "地区=华南，金额总和").rows[0].value, 300);
  assert.throws(() => analyze(doc, "按城市统计金额总和"));
  assert.throws(() => analyze(doc, "告诉我天气"));
});
test("text file parsers and invalid input", async () => {
  const file = await loadFile(
    new File(['\ufeff产品,金额\n"水果,蔬菜",42\n'], "a.csv"),
  );
  assert.equal(file.rows[0][0], "水果,蔬菜");
  assert.deepEqual(
    (await loadFile(new File(['[{"a":1},{"b":2}]'], "a.json"))).rows,
    [
      ["1", ""],
      ["", "2"],
    ],
  );
  assert.deepEqual(
    (await loadFile(new File(["a\tb\n1\t2"], "a.tsv"))).numeric,
    ["a", "b"],
  );
  const messy = await loadFile(
    new File(["金额, 金额 , ,金额_2,列3\n1,2,3,4,5"], "重复.csv"),
  );
  assert.deepEqual(messy.keys, ["金额", "金额_3", "列3_2", "金额_2", "列3"]);
  assert.deepEqual(messy.rows[0], ["1", "2", "3", "4", "5"]);
  const long = "字".repeat(79);
  const data = dataset("表.xlsx", [
    [long + "😀", long + "😀", null],
    [1, 2, 3],
  ]);
  assert.deepEqual(data.keys, [long, "字".repeat(78) + "_2", "列3"]);
  assert.throws(() => dataset("d", [["a"], [1, 2]]), /数据列多于表头/);
  await assert.rejects(loadFile(new File(["[]"], "bad.json")));
});
test("stream decodes split UTF-8 and stops on errors", async () => {
  const stream = (body) =>
    new Response(
      new ReadableStream({
        start(c) {
          for (const b of new TextEncoder().encode(body))
            c.enqueue(Uint8Array.of(b));
          c.close();
        },
      }),
      { headers: { "Content-Type": "application/x-ndjson" } },
    );
  const seen = [];
  const result = await responseData(
    stream('{"progress":"执行中"}\n{"result":{"status":"ok"}}\n'),
    (m) => seen.push(m),
  );
  assert.deepEqual(seen, ["执行中"]);
  assert.equal(result.status, "ok");
  await assert.rejects(
    responseData(stream('{"detail":"超时"}\n'), () => {}),
    /超时/,
  );
});

import { calculate, fileContext, fileReport } from "../app/files.ts";
test("AI sees column profiles and previous AI plans, no raw rows or local questions", () => {
  const spec = {
    metric: "金额",
    group: "地区",
    op: "总和",
    order: "desc",
    limit: 1,
  };
  const answer = calculate(doc, spec);
  assert.deepEqual(answer.rows, [{ label: "华东", value: 1300 }]);
  const ctx = fileContext(doc, [
    { q: "仅本地", a: answer },
    { q: "销售冠军", a: answer, ai: true },
  ]);
  assert.doesNotMatch(ctx, /华东|华南|仅本地|1300|2025-01-02|销售.csv/);
  assert.deepEqual(JSON.parse(ctx).history[0].spec, spec);
  assert.equal(JSON.parse(ctx).columns[2].missing, 1);
});
test("file plans reject unknown fields, invalid operations, unsafe filters and bad grain", () => {
  const spec = { metric: "金额", group: "地区", op: "总和" };
  for (const patch of [
    { group: "城市" },
    { op: "eval" },
    { filter: ["省份", "江苏"] },
    { grain: "月" },
    { order: "unsorted" },
    { limit: 2 },
    { limit: -1 },
  ]) {
    assert.throws(() => calculate(doc, { ...spec, ...patch }));
  }
  assert.equal(
    calculate(doc, { metric: "产品", group: "", op: "去重数" }).rows[0].value,
    2,
  );
});
test("file reports keep the baseline and scoped follow-ups separate", () => {
  const a = calculate(doc, {
    metric: "金额",
    group: "日期",
    grain: "月",
    op: "平均值",
    filter: ["地区", "华东"],
  });
  assert.deepEqual(a.rows, [{ label: "2025-01", value: 650 }]);
  const report = fileReport(doc, [{ q: "华东呢", a }]);
  assert.match(report, /合计 1,600/);
  assert.match(report, /地区 = 华东/);
  assert.match(report, /2025-01   650/);
  assert.match(report, /月度峰值 2025-01/);
});
test("explicit monthly follow-up replaces stale dimension only with a unique date", () => {
  const spec = { metric: "金额", group: "地区", grain: "月", op: "总和" };
  const a = calculate(doc, spec, "那换成每个月呢？");
  assert.equal(a.file.spec.group, "日期");
  assert.deepEqual(
    a.rows.map((r) => r.value),
    [1300, 300],
  );
  assert.throws(() => calculate(doc, spec, "按地区和每个月统计"));
});

import {
  workbook,
  executePlan,
  compareSheets,
  retrieveRows,
} from "../app/files.ts";
test("all sheets are available without exposing rows or double counting", () => {
  const w = workbook("private.xlsx", [
    { sheet: "说明", data: [["说明文本"]] },
    { sheet: "空", data: [] },
    ...["甲", "乙"].map((sheet) => ({
      sheet,
      data: [
        ["姓名", "金额"],
        ["private-person", 12],
      ],
    })),
  ]);
  const context = fileContext(w, []);
  assert.equal(JSON.parse(context).sheets.length, 4);
  assert.ok(!context.includes("private"));
  assert.equal(analyze(w, "文件概览").rows.length, 4);
  const specs = ["甲", "乙"].map((sheet) => ({
    sheet,
    metric: "金额",
    op: "总和",
    group: "",
  }));
  assert.throws(() => executePlan(w, { ...specs[0], sheet: "不存在" }, ""));
  assert.deepEqual(
    compareSheets(w, specs, "").rows.map((r) => r.value),
    [12, 12],
  );
  assert.deepEqual(
    retrieveRows(w, {
      sheet: "乙",
      fields: ["金额"],
      filter: ["姓名", "private-person"],
    }).rows,
    [{ c0: "12" }],
  );
  assert.throws(() => retrieveRows(w, { sheet: "乙", fields: ["不存在"] }));
});
test("line delimited JSON and nested cells", async () => {
  const f = await loadFile(new File(['{"a":1}\n{"b":{"c":2}}'], "a.jsonl"));
  assert.deepEqual(f.rows, [
    ["1", ""],
    ["", '{"c":2}'],
  ]);
});

import { countQuestion, recoverHeaders } from "../app/files.ts";
test("banner above headers, saved chats and cross-sheet text counts", () => {
  const data = [
    ["Table1", "", "RMB", "RMB"],
    ["BU", "Brand", "Actual", "Target"],
    ["A", "x", 1, 2],
    ["A", "y", 2, 3],
    ["B", "", 2, 3],
  ];
  const w = workbook("sales", [
    { sheet: "基础操作", data },
    { sheet: "第二表", data: [["Brand"], ["y"], ["z"]] },
  ]);
  assert.equal(countQuestion(w, "BU 个数是多少？").rows[0].value, 2);
  assert.equal(
    countQuestion(recoverHeaders(dataset("旧表", data)), "Brand有多少").rows[0]
      .value,
    2,
  );
  assert.match(countQuestion(w, "Brand 个数是多少").summary, /3 个不同值/);
  assert.equal(countQuestion(w, "基础操作中的Brand有多少")?.rows[0].value, 2);
  assert.equal(countQuestion(w, "按 BU 统计 Brand 个数"), undefined);
  assert.equal(countQuestion(w, "Actual有多少"), undefined);
});
