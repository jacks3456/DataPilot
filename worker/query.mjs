// SQLite-backed Durable Object. Only fixed identifiers can enter SQL.
const region = ["华东", "华南", "华北", "西部"],
  channel = ["直播", "搜索", "商城", "门店"];
const groups = {
  region: "region",
  channel: "channel",
  day: "day",
  month: "substr(day,1,7)||'-01'",
  week: "date(day,'-6 days','weekday 1')",
};
const metrics = {
  net_sales: "sum(net)",
  paid_orders: "sum(orders)",
  average_order_value: "round(1.0*sum(gross)/sum(orders),2)",
};
const iso = (d) => new Date(d).toISOString().slice(0, 10);
const dateOK = (d) =>
  typeof d === "string" &&
  /^202[56]-\d\d-\d\d$/.test(d) &&
  Number.isFinite(Date.parse(d)) &&
  iso(d) === d;
export function valid(p) {
  if (
    !p ||
    !Object.hasOwn(metrics, p.metric) ||
    typeof p.metric !== "string" ||
    !dateOK(p.start) ||
    !dateOK(p.end) ||
    p.start >= "2026-01-01" ||
    p.end > "2026-01-01" ||
    p.start >= p.end
  )
    return false;
  const g = p.group_by;
  if (
    !Array.isArray(g) ||
    !g.every((x) => typeof x === "string" && Object.hasOwn(groups, x)) ||
    new Set(g).size !== g.length ||
    g.filter((x) => ["day", "month", "week"].includes(x)).length > 1
  )
    return false;
  if (
    (p.region != null && !region.includes(p.region)) ||
    (p.channel != null && !channel.includes(p.channel))
  )
    return false;
  if (p.analysis === "delta")
    return (
      p.start > "2025-01-01" &&
      p.start.endsWith("-01") &&
      p.end.endsWith("-01") &&
      Date.parse(p.end) - Date.parse(p.start) <= 31 * 86400000 &&
      p.metric !== "average_order_value" &&
      g.length === 1 &&
      ["channel", "region"].includes(g[0]) &&
      !p[g[0]]
    );
  return !p.analysis || p.analysis === "query";
}
export function initLimits(db) {
  db.exec("CREATE TABLE IF NOT EXISTS questions(day TEXT,client TEXT,n INTEGER,PRIMARY KEY(day,client))");
  db.exec("CREATE TABLE IF NOT EXISTS turns(token TEXT PRIMARY KEY,client TEXT,q TEXT,expires INTEGER,calls INTEGER,plans INTEGER)");
}

// Called synchronously inside a Durable Object transaction. Keep the existing global counter.
export function reserve(db, now, client, q, task, token) {
  const day = iso(now + 8 * 3600000);
  const first = (sql,...args) => [...db.exec(sql,...args)][0];
  db.exec("DELETE FROM questions WHERE day < ?",day);
  db.exec("DELETE FROM turns WHERE expires <= ?",now);
  if (first("SELECT n FROM quota WHERE day=?",day)?.n >= 2000) return {error:"global"};
  if (token) {
    if (!["query","scope","select","review"].includes(task) ||
        !first("UPDATE turns SET calls=calls+1,plans=plans+? WHERE token=? AND client=? AND q=? AND calls<8 AND plans+?<=2 RETURNING calls",
          Number(task==="query"),token,client,q,Number(task==="query"))) return {error:"turn"};
  } else {
    if (!first("INSERT INTO questions VALUES(?,?,1) ON CONFLICT(day,client) DO UPDATE SET n=n+1 WHERE n<100 RETURNING n",day,client))
      return {error:"ip"};
    if (task==="query") {
      token=crypto.randomUUID();
      db.exec("INSERT INTO turns VALUES(?,?,?,?,1,1)",token,client,q,now+600000);
    }
  }
  db.exec("INSERT INTO quota(day,n) VALUES (?,1) ON CONFLICT(day) DO UPDATE SET n=n+1",day);
  return {token};
}
export function execute(db, plan) {
  if (!valid(plan)) throw Error("invalid plan");
  const { metric, start, end, group_by } = plan;
  const delta = plan.analysis === "delta",
    dim = group_by[0];
  const keys = delta ? ["month", dim] : group_by;
  const from = delta
    ? iso(Date.parse(start) - 86400000).slice(0, 7) + "-01"
    : start;
  const fields = keys.map((k) => groups[k] + " AS " + k);
  const params = [from, end];
  const where = ["day>=?", "day<?"];
  for (const k of ["region", "channel"])
    if (plan[k]) {
      where.push(k + "=?");
      params.push(plan[k]);
    }
  if (metric !== "net_sales") where.push("orders>0");
  const by = keys.map((_, i) => i + 1).join(",");
  const sql =
    "SELECT " +
    [...fields, metrics[metric] + " AS " + metric].join(", ") +
    " FROM daily WHERE " +
    where.join(" AND ") +
    (by ? " GROUP BY " + by + " ORDER BY " + by : "") +
    " LIMIT 501";
  let rows = [...db.exec(sql, ...params)],
    summary;
  if (!rows.length || rows[0][metric] == null) return { status: "empty" };
  if (delta) {
    const parts = new Map(),
      periods = new Set();
    for (const r of rows) {
      const k = r[dim],
        part = parts.get(k) || { [dim]: k, previous: 0, current: 0 };
      periods.add(r.month);
      part[r.month === start ? "current" : "previous"] = r[metric];
      parts.set(k, part);
    }
    if (periods.size !== 2) return { status: "empty" };
    rows = [...parts.values()];
    const total = rows.reduce((n, r) => n + r.current - r.previous, 0);
    for (const r of rows) {
      r.delta = r.current - r.previous;
      r.contribution_pct = total
        ? Math.round((10000 * r.delta) / total) / 100
        : null;
    }
    rows.sort((a, b) => (total > 0 ? b.delta - a.delta : a.delta - b.delta));
    const fmt = (x) =>
      metric === "net_sales"
        ? (Math.abs(x) / 100).toLocaleString("zh-CN", {
            minimumFractionDigits: 2,
          }) + " 元"
        : Math.abs(x) + " 笔";
    const top = rows[0];
    summary = total
      ? "比上月" +
        (total > 0 ? "增加 " : "减少 ") +
        fmt(total) +
        "，其中" +
        top[dim] +
        "占净变化的 " +
        top.contribution_pct +
        "%。"
      : "与上月持平。";
  }
  return {
    status: "ok",
    plan,
    sql,
    params,
    unit:
      metric === "net_sales" || metric === "average_order_value" ? "分" : "笔",
    columns: Object.keys(rows[0]),
    truncated: rows.length > 500,
    rows: rows.slice(0, 500),
    summary,
  };
}

// Only forward prose. A plan must pass validation before reaching the browser.
export async function readChat(body, send) {
  let buffer = "", content = "";
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    const lines = (buffer + chunk).split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]" && content) return content;
      for (const choice of JSON.parse(data).choices) {
        const text = choice.delta.content || "";
        const delta = content ? text : text.trimStart();
        const first = !content;
        content += delta;
        if (delta && !content.startsWith("{"))
          send({ delta: first ? delta.replace(/^!/, "") : delta });
      }
    }
  }
  throw Error("Incomplete response");
}
