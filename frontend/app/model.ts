import type { Spec, Condition } from "./files";
export type Row = Record<string, string | number | null>;
export type Answer = {
  where?: Condition;
  insight?: string;
  verified?: boolean;
  selection?: {
    sheet?: string;
    indices: number[];
    kind: string;
    field?: string;
  };
  file?: {
    spec?: Spec;
    specs?: Spec[];
    title: string;
    period: string;
    mode: "table" | "number" | "bar" | "line" | "pie";
    headers: string[];
  };
  session_id: string;
  status: string;
  message?: string;
  suggestions?: string[];
  summary?: string;
  unit: string;
  rows: Row[];
  columns: string[];
  sql: string;
  params: object;
  truncated: boolean;
  retries: number;
  plan: {
    metric: string;
    group_by: string[];
    start: string;
    end: string;
    analysis: string;
    region?: string;
    channel?: string;
  };
};
export const names: Record<string, string> = {
  month: "月份",
  day: "日期",
  week: "周起始日",
  region: "地区",
  channel: "渠道",
  net_sales: "净销售额",
  paid_orders: "支付订单数",
  average_order_value: "客单价",
  previous: "上月",
  current: "本月",
  delta: "变化额",
  contribution_pct: "贡献度",
};
export const value = (n: number, a: Answer) => (a.unit === "分" ? n / 100 : n);
export function fmt(n: number, a: Answer) {
  const digits = a.unit === "分" ? 2 : 0;
  return (
    value(n, a).toLocaleString("zh-CN", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }) + (digits ? " 元" : " 笔")
  );
}
export function cell(row: Row, k: string, a: Answer) {
  const n = row[k];
  if (a.file)
    return typeof n === "number"
      ? n.toLocaleString("zh-CN", { maximumFractionDigits: 6 }) + (a.unit || "")
      : String(n ?? "—");
  return n === null
    ? "—"
    : typeof n === "string"
      ? n
      : k === "contribution_pct"
        ? n + "%"
        : fmt(n, a);
}
export function presentation(a: Answer) {
  if (a.file)
    return {
      ...a.file,
      delta: false,
      summary: a.summary || "",
      labels: a.rows.map((r) => String(r.label ?? "")),
      numbers: a.rows.map((r) => Number(r.value)),
    };
  const { metric, group_by, start, end, analysis, region, channel } = a.plan;
  const label = names[metric],
    dim = group_by[0],
    delta = analysis === "delta";
  const time = ["month", "week", "day"].includes(dim);
  const mode = !dim
    ? "number"
    : a.truncated || group_by.length > 1
      ? "table"
      : time
        ? "line"
        : "bar";
  const year =
    start.endsWith("01-01") && end === Number(start.slice(0, 4)) + 1 + "-01-01";
  const period = year
    ? start.slice(0, 4) + " 年"
    : start +
      " 至 " +
      new Date(Date.parse(end) - 86400000).toISOString().slice(0, 10);
  const title = [
    region,
    channel,
    label + (delta ? "环比变化" : time ? "趋势" : dim ? "对比" : ""),
  ]
    .filter(Boolean)
    .join(" · ");
  const vals = a.rows.map((r) => Number(r[metric]));
  const hi = vals.indexOf(Math.max(...vals)),
    lo = vals.indexOf(Math.min(...vals));
  const axis = (r: Row) => {
    const day = String(r[dim]);
    if (dim === "week") {
      const first = day < start ? start : day;
      const last = new Date(
        Math.min(Date.parse(day) + 6 * 86400000, Date.parse(end) - 86400000),
      )
        .toISOString()
        .slice(0, 10);
      return first.slice(5) + (last === first ? "" : "~" + last.slice(5));
    }
    return dim === "month" && year ? Number(day.slice(5, 7)) + "月" : day;
  };
  let summary = a.summary || "已查询到 " + a.rows.length + " 条汇总记录。";
  if (
    !delta &&
    (mode === "line" || mode === "bar") &&
    !(metric === "average_order_value" && (dim === "week" || hi === lo))
  ) {
    const total = vals.reduce((x, y) => x + y, 0);
    summary =
      (metric === "average_order_value"
        ? ""
        : label + "合计 " + fmt(total, a) + "。") +
      (hi === lo || dim === "week"
        ? ""
        : axis(a.rows[hi]) +
          "最高，达到 " +
          fmt(vals[hi], a) +
          "，" +
          axis(a.rows[lo]) +
          "最低，为 " +
          fmt(vals[lo], a) +
          "。");
  }
  return {
    mode,
    period,
    title,
    summary,
    labels: a.rows.map(axis),
    numbers: a.rows.map((r) => value(Number(r[delta ? "delta" : metric]), a)),
    delta,
  };
}
