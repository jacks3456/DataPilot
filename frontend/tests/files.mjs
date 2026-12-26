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
  assert.throws(() =>
    dataset("d", [
      ["a", "a"],
      [1, 2],
    ]),
  );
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
