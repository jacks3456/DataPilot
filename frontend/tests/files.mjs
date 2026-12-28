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
  assert.equal(
    calculate(doc, { metric: "金额", group: "", op: "平均值" }).rows[0].value,
    1600 / 3,
  );
  assert.equal(
    calculate(doc, { metric: "", group: "", op: "行数" }).rows[0].value,
    4,
  );
  assert.equal(
    calculate(doc, { metric: "金额", group: "", op: "非空数" }).rows[0].value,
    3,
  );
});
test("explicit filters are preserved in plans", () => {
  const a = executePlan(doc, {
    metric: "金额",
    group: "产品",
    op: "总和",
    filter: ["地区", "华东"],
  });
  assert.equal(a.rows[0].value, 1200);
  assert.throws(() =>
    executePlan(doc, { metric: "产品", group: "", op: "行数" }),
  );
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
test("only the supplied date plan can regroup results", () => {
  const spec = { metric: "金额", group: "地区", grain: "月", op: "总和" };
  assert.throws(() => calculate(doc, spec));
  assert.deepEqual(
    calculate(doc, { ...spec, group: "日期" }).rows.map((r) => r.value),
    [1300, 300],
  );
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

import { unionDistinct, recoverHeaders } from "../app/files.ts";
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
  const specs = w.sheets.map((s) => ({
    sheet: s.name,
    metric: "Brand",
    op: "去重数",
    group: "",
  }));
  assert.match(unionDistinct(w, specs).summary, /3 个不同值/);
  assert.throws(() => unionDistinct(w, [specs[0], specs[0]]));
  assert.equal(recoverHeaders(dataset("旧表", data)).keys[0], "BU");
});
test("independent measures on a single source", () => {
  const d = dataset("示例", [
    ["名称", "数量"],
    ["A", 2],
    ["A", 1],
    ["B", 2],
  ]);
  const result = compareSheets(d, [
    { metric: "名称", op: "去重数" },
    { metric: "数量", op: "总和" },
  ]);
  assert.deepEqual(
    result.rows.map((r) => r.value),
    [2, 5],
  );
});

import { textCandidates, selectText } from "../app/files.ts";
test("text selection exposes only candidate values and preserves ties and evidence", () => {
  const d = dataset("private", [
    ["对象", "条件", "联系信息"],
    ["甲", "高", "secret"],
    ["乙", "低", "secret"],
    ["丙", "高", "secret"],
    ["丁", "", "secret"],
  ]);
  const p = { field: "条件", label: "对象" };
  const { context, distinct } = textCandidates(d, p);
  assert.deepEqual(distinct, ["高", "低"]);
  assert.doesNotMatch(context, /secret|private|联系信息|甲|乙|丙/);
  const a = selectText(d, p, [{ ids: [0], reason: "最高" }]);
  assert.deepEqual(
    a.rows.map((r) => r.label),
    ["甲", "丙"],
  );
  assert.equal(a.rows[0].evidence, "高");
  assert.equal(selectText(d, p, []).rows.length, 0);
  assert.throws(() => selectText(d, p, [{ ids: [2], reason: "高" }]));
  assert.throws(() => selectText(d, p, [{ ids: [0, 0], reason: "高" }]));
  assert.throws(() => textCandidates(d, { ...p, field: "不存在" }));
  assert.throws(() =>
    textCandidates(
      dataset("large", [
        ["对象", "条件"],
        ...Array.from({ length: 101 }, (_, i) => ["A", i]),
      ]),
      p,
    ),
  );
});

test("exact object details preserve similar names and keep adjacent values local", () => {
  const d = dataset("private.xlsx", [
    ["名称", "属性", "备注"],
    ["星河", "甲", "private"],
    ["星河组", "乙", "secret"],
  ]);
  const context = fileContext(d, [], "星河这个对象的具体要求");
  assert.deepEqual(JSON.parse(context).exactMatches, [
    { field: "名称", value: "星河" },
  ]);
  assert.doesNotMatch(context, /private|secret|星河组/);
  const plan = { fields: [], filter: ["名称", "星河"] };
  const a = retrieveRows(d, plan);
  assert.equal(a.file.title, "记录详情");
  assert.equal(a.rows[1].content, "甲");
  const follow = fileContext(d, [{ q: "星河的详情", ai: true, a }], "还有呢");
  assert.deepEqual(JSON.parse(follow).history[0].lookup, plan);
  assert.doesNotMatch(follow, /private|secret/);
});

import { runPlan } from "../app/files.ts";
const fixture = dataset("local", [
  ["编号", "类别", "等级", "份数"],
  ["甲", "A", "高", 3],
  ["乙", "A", "中", 1],
  ["丙", "B", "高", 3],
  ["丁", "A", "高（附加）", 2],
]);
const sumPlan = {
  kind: "query",
  scope: "previous",
  spec: { metric: "份数", op: "总和" },
};
const remember = (a) => [{ q: "上轮", ai: true, a }];
test("selection is private and survives an aggregate, then resets", async () => {
  const a = await runPlan(fixture, [], {
    kind: "lookup",
    spec: { fields: ["编号"], filter: ["类别", "A"] },
  });
  const b = await runPlan(fixture, remember(a), sumPlan);
  assert.equal(b.rows[0].value, 6);
  const ctx = fileContext(fixture, remember(b));
  assert.doesNotMatch(ctx, /indices|甲|乙|丁/);
  assert.equal(JSON.parse(ctx).history[0].selection.matched, 3);
  const c = await runPlan(fixture, remember(b), {
    kind: "lookup",
    scope: "previous",
    spec: { fields: ["编号"], filter: ["等级", "高"] },
  });
  assert.deepEqual(c.rows, [{ c0: "甲" }]);
  const reset = await runPlan(fixture, remember(c), {
    ...sumPlan,
    scope: "all",
  });
  assert.equal(reset.rows[0].value, 9);
  await assert.rejects(runPlan(fixture, remember(reset), sumPlan));
});
test("rank boundaries retain ties and drill into exactly their source rows", async () => {
  const a = await runPlan(fixture, [], {
    kind: "query",
    spec: {
      group: "编号",
      metric: "份数",
      op: "总和",
      order: "desc",
      limit: 1,
    },
  });
  assert.deepEqual(
    a.rows.map((r) => r.label),
    ["甲", "丙"],
  );
  assert.equal((await runPlan(fixture, remember(a), sumPlan)).rows[0].value, 6);
});
test("compound semantic and exact criteria before a subsequent sum", async () => {
  const a = await runPlan(
    fixture,
    [],
    {
      kind: "lookup",
      spec: {
        fields: ["编号"],
        filter: ["类别", "A"],
        semantic: { field: "等级", label: "编号" },
      },
    },
    async (context) => {
      assert.equal(JSON.parse(context).values.length, 3);
      return {
        kind: "levels",
        direction: "max",
        levels: [
          { id: 0, rank: 2, reason: "高" },
          { id: 1, rank: 1, reason: "中" },
          { id: 2, rank: 2, reason: "高，附加条件" },
        ],
      };
    },
  );
  assert.deepEqual(a.selection.indices, [0, 3]);
  const b = await runPlan(fixture, remember(a), sumPlan);
  assert.equal(b.rows[0].value, 5);
  const c = await runPlan(
    fixture,
    remember(b),
    {
      kind: "semantic",
      scope: "previous",
      spec: { field: "等级", label: "编号" },
      aggregate: sumPlan.spec,
    },
    async () => ({ kind: "selection", groups: [{ reason: "附加", ids: [1] }] }),
  );
  assert.equal(c.rows[0].value, 2);
  assert.deepEqual(c.selection.indices, [3]);
});
test("incomplete ranks and scope changes cannot silently widen a selection", async () => {
  await assert.rejects(
    runPlan(
      fixture,
      [],
      { kind: "semantic", spec: { field: "等级", label: "编号" } },
      async () => ({
        kind: "levels",
        levels: [{ id: 1, rank: 2 }],
        direction: "max",
      }),
    ),
  );
  const w = {
    ...fixture,
    sheets: [
      { ...fixture, name: "A" },
      { ...fixture, name: "B" },
    ],
  };
  const a = await runPlan(w, [], {
    kind: "lookup",
    spec: { sheet: "A", fields: [], filter: ["编号", "甲"] },
  });
  await assert.rejects(
    runPlan(w, remember(a), {
      ...sumPlan,
      spec: { ...sumPlan.spec, sheet: "B" },
    }),
  );
  assert.equal((await runPlan(w, remember(a), sumPlan)).rows[0].value, 3);
});

test("nested responses preserve scope and accept an object switch", async () => {
  const a = await runPlan(fixture, [], {
    kind: "plan",
    scope: "all",
    spec: { kind: "lookup", fields: ["类别"], filter: ["编号", "乙"] },
  });
  assert.equal(a.rows[0].c0, "A");
  const b = await runPlan(fixture, remember(a), {
    kind: "plan",
    scope: "previous",
    spec: { kind: "query", spec: sumPlan.spec },
  });
  assert.equal(b.rows[0].value, 1);
  const c = await runPlan(fixture, remember(b), {
    content: {
      kind: "lookup",
      scope: "all",
      spec: { fields: ["类别"], filter: ["编号", "丙"] },
    },
  });
  assert.equal(c.rows[0].c0, "B");
});
test("mean per distinct entity excludes empty entities and follows filters", () => {
  const d = dataset("metrics", [
    ["名称", "份数"],
    ["甲", 1],
    ["甲", 2],
    ["乙", 5],
    ["", 42],
  ]);
  const spec = { metric: "份数", group: "名称", op: "组均总和" };
  assert.equal(executePlan(d, spec).rows[0].value, 4);
  assert.equal(
    executePlan(d, { ...spec, filter: ["名称", "甲"] }).rows[0].value,
    3,
  );
  assert.throws(() => executePlan(d, { ...spec, group: "未知列" }));
});

test("semantic projections keep requested output fields without sending them for classification", async () => {
  const result = await runPlan(
    fixture,
    [],
    {
      kind: "semantic",
      spec: { field: "等级", label: "编号", fields: ["编号", "份数"] },
    },
    async (ctx) => {
      assert.doesNotMatch(ctx, /份数/);
      return { kind: "selection", groups: [{ ids: [0], reason: "高" }] };
    },
  );
  assert.deepEqual(
    result.rows.map((row) => row.extra0),
    ["3", "3"],
  );
  assert.equal(result.file.headers.at(-1), "份数");
});

test("missing scope is resolved without leaking indexed rows or silently widening", async () => {
  const prev = remember(
    await runPlan(fixture, [], {
      kind: "lookup",
      spec: { fields: ["编号"], filter: ["类别", "A"] },
    }),
  );
  const plan = { kind: "query", spec: sumPlan.spec };
  await assert.rejects(runPlan(fixture, prev, plan), /范围/);
  const a = await runPlan(fixture, prev, plan, undefined, async (ctx) => {
    assert.deepEqual(JSON.parse(ctx), ["上轮"]);
    return { scope: "previous" };
  });
  assert.equal(a.rows[0].value, 6);
  const b = await runPlan(fixture, prev, plan, undefined, async () => ({
    scope: "all",
  }));
  assert.equal(b.rows[0].value, 9);
});
test("unfiltered list retains all matched rows across a semantic follow-up, including restored histories", async () => {
  const d = { ...fixture, sheets: [fixture, { ...fixture, name: "other" }] };
  const a = await runPlan(d, [], {
    kind: "lookup",
    scope: "all",
    spec: { sheet: "local", fields: ["编号"], limit: 2 },
  });
  assert.deepEqual(a.selection.indices, [0, 1, 2, 3]);
  for (const prior of [a, { ...a, selection: undefined }]) {
    const history = remember(prior);
    assert.equal(
      JSON.parse(fileContext(d, history)).history[0].selection.matched,
      4,
    );
    const next = await runPlan(
      d,
      history,
      {
        kind: "semantic",
        scope: "previous",
        spec: { field: "等级", label: "编号" },
      },
      async () => ({
        kind: "selection",
        groups: [{ ids: [0, 2], reason: "高" }],
      }),
    );
    assert.deepEqual(next.selection.indices, [0, 2, 3]);
    assert.equal((await runPlan(d, remember(next), sumPlan)).rows[0].value, 8);
  }
  await assert.rejects(
    runPlan(d, remember({ ...a, selection: undefined, rows: [] }), sumPlan),
    /明细范围/,
  );
});
test("fragment hints locate descriptions without sending adjacent text", () => {
  const d = dataset("items", [
    ["名称", "附注"],
    ["甲", "需具有蓝色标签，内部编号XYZ"],
  ]);
  const context = fileContext(d, [], "哪些有蓝色标签");
  assert.deepEqual(JSON.parse(context).textHints, [
    { field: "附注", term: "有蓝色标签" },
  ]);
  assert.doesNotMatch(context, /内部编号|XYZ/);
});
test("ordinal refers to displayed subset order, not a source ID", async () => {
  const a = await runPlan(fixture, [], {
    kind: "lookup",
    scope: "all",
    spec: { fields: ["编号"], filter: ["等级", "高"] },
  });
  const plan = {
    kind: "lookup",
    scope: "previous",
    position: 2,
    spec: { fields: ["编号"] },
  };
  const b = await runPlan(fixture, remember(a), plan);
  assert.deepEqual(b.selection.indices, [2]);
  assert.equal(b.rows[0].c0, "丙");
  assert.equal((await runPlan(fixture, remember(b), sumPlan)).rows[0].value, 3);
  await assert.rejects(
    runPlan(fixture, remember(a), { ...plan, position: 3 }),
    /位置/,
  );
});
test("regroup confirms scope and scalar totals retain the visible list order", async () => {
  const a = await runPlan(fixture, [], {
    kind: "lookup",
    scope: "all",
    spec: { fields: ["编号"], filter: ["等级", "高"] },
  });
  const history = remember(a);
  const total = await runPlan(fixture, history, sumPlan);
  history.push(...remember(total));
  const b = await runPlan(fixture, history, {
    kind: "lookup",
    scope: "previous",
    position: 2,
    spec: { fields: ["编号"] },
  });
  assert.equal(b.rows[0].c0, "丙");
  const grouped = await runPlan(
    fixture,
    history,
    { kind: "query", scope: "all", spec: { ...sumPlan.spec, group: "类别" } },
    undefined,
    async () => ({ scope: "previous" }),
  );
  assert.deepEqual(grouped.selection.indices, [0, 2]);
});
const cross = workbook("test", [
  {
    sheet: "A",
    data: [
      ["键", "分类"],
      ["X", "甲"],
      ["X", "甲"],
      ["Z", "乙"],
    ],
  },
  {
    sheet: "B",
    data: [
      ["编号", "值"],
      ["x", 2],
      ["x", 3],
      ["Z", 7],
      ["W", 1],
    ],
  },
]);
test("intersection, difference and independent filters preserve source identity", async () => {
  const specs = [
    { sheet: "A", metric: "键", op: "去重数" },
    { sheet: "B", metric: "编号", op: "去重数" },
  ];
  const common = await runPlan(cross, [], {
    kind: "intersection",
    ignoreCase: true,
    specs,
  });
  assert.deepEqual(common.rows, [{ item: "X" }, { item: "Z" }]);
  assert.deepEqual(
    (await runPlan(cross, [], { kind: "difference", specs })).rows,
    [{ item: "X" }],
  );
  const compare = await runPlan(cross, [], {
    kind: "compare",
    specs: [
      {
        sheet: "A",
        spec: { op: "行数", metric: "" },
        where: { field: "分类", op: "eq", value: "甲" },
      },
      {
        sheet: "B",
        where: { field: "值", op: "gte", value: 3 },
        spec: { metric: "值", op: "总和" },
      },
    ],
  });
  assert.deepEqual(
    compare.rows.map((r) => r.value),
    [2, 10],
  );
});
test("link previous keys without multiplying records, then reuse all matching rows", async () => {
  const a = await runPlan(cross, [], {
    kind: "lookup",
    spec: { sheet: "A", fields: ["键"], filter: ["分类", "甲"] },
  });
  const b = await runPlan(cross, remember(a), {
    kind: "query",
    scope: "previous",
    link: { from: "键", to: "编号", ignoreCase: true },
    spec: { sheet: "B", metric: "值", op: "总和" },
  });
  assert.equal(b.rows[0].value, 5);
  assert.deepEqual(b.selection.indices, [0, 1]);
  assert.equal(b.selection.sheet, "B");
});
test("distinct list retains the rows belonging to the selected item", async () => {
  const a = await runPlan(cross, [], {
    kind: "lookup",
    spec: { sheet: "B", fields: ["编号"], distinct: true },
  });
  assert.deepEqual(a.rows, [{ c0: "x" }, { c0: "Z" }, { c0: "W" }]);
  const b = await runPlan(cross, remember(a), {
    kind: "query",
    scope: "previous",
    position: 1,
    spec: { metric: "值", op: "总和" },
  });
  assert.equal(b.rows[0].value, 5);
});
test("comparison resolves unique case variants per sheet and rejects ambiguous variants", async () => {
  const plan = {
    kind: "compare",
    scope: "all",
    specs: [
      { sheet: "A", metric: "", op: "行数", filter: ["键", "X"] },
      {
        sheet: "B",
        metric: "值",
        op: "总和",
        where: { all: [{ field: "编号", op: "eq", value: "X" }] },
      },
    ],
  };
  const a = await runPlan(cross, [], plan);
  assert.deepEqual(
    a.rows.map((r) => r.value),
    [2, 5],
  );
  assert.equal(a.file.specs[1].where.all[0].value, "x");
  const d = {
    ...cross,
    sheets: [
      cross.sheets[0],
      dataset("B", [
        ["编号", "值"],
        ["ab", 1],
        ["AB", 2],
      ]),
    ],
  };
  plan.specs[1].where.all[0].value = "Ab";
  await assert.rejects(runPlan(d, [], plan), /大小写/);
});
test("explicit target and named shared group recover a missing link in a follow-up", async () => {
  const { analyzeQuestion } = await import("../app/files.ts");
  const w = workbook("test", [
    {
      sheet: "来源",
      data: [
        ["分类", "编号"],
        ["蓝", "甲"],
        ["绿", "乙"],
      ],
    },
    {
      sheet: "明细",
      data: [
        ["编号", "数量"],
        ["甲", 1],
        ["甲", 4],
        ["乙", 8],
      ],
    },
  ]);
  const a = await runPlan(w, [], {
    kind: "lookup",
    spec: { sheet: "来源", fields: ["编号"], filter: ["分类", "蓝"] },
  });
  const ask = async (task) =>
    task === "query"
      ? {
          kind: "query",
          scope: "previous",
          spec: { group: "编号", metric: "数量", op: "总和" },
        }
      : { kind: "review" };
  const b = await analyzeQuestion(
    w,
    remember(a),
    "这些编号在明细里分别合计多少数量",
    ask,
    () => {},
  );
  assert.deepEqual(b.a.rows, [{ label: "甲", value: 5 }]);
  assert.equal(b.a.selection.sheet, "明细");
  await assert.rejects(
    analyzeQuestion(w, remember(a), "这些在明细里合计多少数量", ask, () => {}),
  );
});
