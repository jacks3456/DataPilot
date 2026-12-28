import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";
import { execute, valid, initLimits, reserve } from "./query.mjs";

function db() {
  const conn = new DatabaseSync(":memory:");
  return { exec: (sql, ...params) => conn.prepare(sql).all(...params) };
}
function setup(){
  const sql=db();
  sql.exec("create table quota(day text primary key,n integer)");
  initLimits(sql);
  return sql;
}
const now = Date.parse("2025-04-01T15:59:59Z");
test("global budget preserves prior usage and resets at Shanghai midnight",()=>{
  const sql=setup();
  sql.exec("insert into quota values ('2025-04-01',50)");
  for(let i=0;i<1950;i++) assert.ok(!reserve(sql,now,String(Math.floor(i/100)),"q").error);
  assert.equal(reserve(sql,now,"new","q").error,"global");
  assert.ok(!reserve(sql,now+1000,"0","q").error);
});
test("100 questions per IP, bounded follow-on tasks still count globally",()=>{
  const sql=setup();
  for(let i=0;i<99;i++) assert.ok(!reserve(sql,now,"a","q").error);
  const {token}=reserve(sql,now,"a","q","query");
  assert.ok(token);
  assert.equal(reserve(sql,now,"a","q").error,"ip");
  assert.equal(reserve(sql,now,"b","q","review",token).error,"turn");
  assert.equal(reserve(sql,now,"a","other","review",token).error,"turn");
  assert.ok(!reserve(sql,now,"a","q","query",token).error);
  assert.equal(reserve(sql,now,"a","q","query",token).error,"turn");
  for(let i=0;i<6;i++) assert.ok(!reserve(sql,now,"a","q","review",token).error);
  assert.equal(reserve(sql,now,"a","q","review",token).error,"turn");
  assert.equal(sql.exec("select n from quota")[0].n,107);
  const next=reserve(sql,now,"b","q","query");
  assert.ok(next.token);
  assert.equal(reserve(sql,now+600000,"b","q","review",next.token).error,"turn");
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
