import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execute, valid, reserve } from "./query.mjs";

function db() {
  const conn = new DatabaseSync(":memory:");
  return { exec: (sql, ...params) => conn.prepare(sql).all(...params) };
}
test("daily budget stops at 50 and rolls at Shanghai midnight", () => {
  const sql = db();
  sql.exec("create table quota(day text primary key,n integer)");
  const now = Date.parse("2025-04-01T15:59:59Z");
  for (let i = 0; i < 50; i++) assert.equal(reserve(sql, now), true);
  assert.equal(reserve(sql, now), false);
  assert.equal(reserve(sql, now + 1000), true);
});
const plan = {
  start: "2025-06-01",
  end: "2025-07-01",
  group_by: ["channel"],
  metric: "net_sales",
  analysis: "delta",
};
test("reject invalid dimension, aggregate and time window", () => {
  for (const change of [
    { group_by: ["foo"] },
    { metric: "other" },
    { metric: "average_order_value" },
    { start: "2025-06-31" },
    { region: "unknown" },
    { end: "2025-09-01" },
  ])
    assert.equal(valid({ ...plan, ...change }), false);
});
test("group by and signed change", () => {
  const sql = db();
  sql.exec("create table daily(day,channel,region,net,gross,orders)");
  sql.exec(
    "insert into daily values ('2025-05-01','直播','华东',300,400,2),('2025-06-01','直播','华东',100,200,1),('2025-06-02','搜索','华东',50,60,1)",
  );
  assert.equal(execute(sql, plan).rows[0].delta, -200);
  assert.equal(
    execute(sql, {
      ...plan,
      analysis: "query",
      group_by: [],
      metric: "average_order_value",
    }).rows[0].average_order_value,
    130,
  );
});

import { readFileSync, existsSync } from "node:fs";
const fixture = new URL("./data.json", import.meta.url);
test(
  "public SQLite snapshot matches four PostgreSQL examples",
  { skip: !existsSync(fixture) },
  () => {
    const sql = db();
    sql.exec(
      "create table daily(day text, channel text, region text, net integer, gross integer, orders integer)",
    );
    sql.exec(
      "INSERT INTO daily SELECT value->>0,value->>1,value->>2,value->>3,value->>4,value->>5 FROM json_each(?)",
      readFileSync(fixture, "utf8"),
    );
    for (const key of ["change", "trend", "channels", "regions"]) {
      const example = JSON.parse(
        readFileSync(
          new URL("../frontend/public/demo/" + key + ".json", import.meta.url),
        ),
      );
      const sortRows = (rows) =>
        JSON.parse(JSON.stringify(rows)).sort((a, b) =>
          String(a[example.columns[0]]).localeCompare(
            String(b[example.columns[0]]),
          ),
        );
      assert.deepEqual(
        sortRows(execute(sql, example.plan).rows),
        sortRows(example.rows),
      );
    }
  },
);

import { readChat } from "./query.mjs";
test("stream prose but keep plans private", async () => {
  for (const parts of [["!", "你好", "呀"], ["  {", "}"]]) {
    const events = [];
    const data = parts.map(content => "data: " + JSON.stringify({choices:[{delta:{content}}]}) + "\n\n").join("") + "data: [DONE]\n\n";
    const result = await readChat(new Response(data).body, e => events.push(e.delta));
    assert.equal(result, parts.join("").trim());
    assert.equal(events.join(""), result.startsWith("{") ? "" : "你好呀");
  }
});
