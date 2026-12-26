import type { Answer, Row } from "./model";
import Papa from "papaparse";

export type Dataset = {
  name: string;
  keys: string[];
  rows: string[][];
  numeric: string[];
  dates: string[];
};
export type Spec = {
  metric: string;
  group: string;
  op: string;
  filter?: [string, string];
  grain?: string;
};
const text = (v: unknown) =>
  v instanceof Date ? v.toISOString().slice(0, 10) : String(v ?? "").trim();
function numeric(s: string) {
  const v = s.replace(/^[¥￥$]/, "");
  if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(v)) return NaN;
  return Number(v.replaceAll(",", ""));
}
export function dataset(name: string, records: unknown[][]): Dataset {
  const [header, ...body] = records.filter((r) => r.some((x) => text(x)));
  if (!header || !body.length) throw Error("需要首行列名和至少一行数据。");
  const keys = Array.from(header, text);
  if (
    keys.some((k) => !k || k.length > 80) ||
    new Set(keys).size !== keys.length
  )
    throw Error("请使用不重复的非空列名，每列最多 80 字。");
  if (
    body.length > 50000 ||
    keys.length > 100 ||
    body.length * keys.length > 500000
  )
    throw Error("最多 5 万行、100 列、50 万个单元格。");
  const rows = body.map((r) => {
    if (r.length > keys.length && r.slice(keys.length).some((x) => text(x)))
      throw Error("数据列多于表头，请检查分隔符。");
    return keys.map((_, i) => text(r[i]));
  });
  const is = (i: number, test: (s: string) => boolean) =>
    rows.some((r) => r[i]) && rows.every((r) => !r[i] || test(r[i]));
  return {
    name,
    keys,
    rows,
    numeric: keys.filter((_, i) => is(i, (v) => Number.isFinite(numeric(v)))),
    dates: keys.filter((_, i) =>
      is(
        i,
        (v) =>
          /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(v) &&
          Number.isFinite(Date.parse(v)),
      ),
    ),
  };
}
export async function loadFile(file: File) {
  if (file.size > 5 * 1024 * 1024) throw Error("文件不能超过 5 MB。");
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (ext === "xlsx") {
    const { readSheet } = await import("read-excel-file/browser");
    return dataset(file.name, await readSheet(file, 1));
  }
  const raw = (await file.text()).replace(/^\uFEFF/, "");
  if (ext === "json") {
    const items = JSON.parse(raw);
    if (
      !Array.isArray(items) ||
      !items.length ||
      !items.every(
        (r) =>
          r &&
          typeof r === "object" &&
          !Array.isArray(r) &&
          Object.values(r).every((v) => v == null || typeof v !== "object"),
      )
    )
      throw Error("JSON 需为扁平对象数组。");
    const keys = [...new Set(items.flatMap((r) => Object.keys(r)))];
    if (keys.length > 100 || keys.length * items.length > 500000)
      throw Error("文件列数或单元格过多。");
    return dataset(file.name, [
      keys,
      ...items.map((r) => keys.map((k) => (Object.hasOwn(r, k) ? r[k] : ""))),
    ]);
  }
  if (ext !== "csv" && ext !== "tsv")
    throw Error("支持 .csv、.tsv、.xlsx、.json。");
  const parsed = Papa.parse<string[]>(raw, {
    delimiter: ext === "tsv" ? "\t" : "",
    skipEmptyLines: "greedy",
  });
  if (parsed.errors.some((e) => e.code !== "UndetectableDelimiter"))
    throw Error("无法解析文件，请检查引号和分隔符。");
  return dataset(file.name, parsed.data);
}
export function prompts(d: Dataset) {
  const metric =
    d.numeric.find((k) => !/编号|^id$|编码|序号/i.test(k)) || d.numeric[0];
  const group = d.keys.find(
    (k) => !d.numeric.includes(k) && !d.dates.includes(k),
  );
  return [
    ...(group
      ? ["按" + group + "统计" + (metric ? metric + "总和" : "行数")]
      : []),
    ...(metric
      ? [
          metric + "平均值",
          ...(d.dates.length ? ["按月统计" + metric + "总和"] : []),
        ]
      : []),
    "查看缺失值",
    "预览数据",
  ];
}
export function analyze(d: Dataset, question: string, prior?: Spec): Answer {
  const q = question.trim(),
    keys = d.keys;
  const preview = /预览|明细|前\s*\d+\s*行/.test(q),
    profile = /概览|缺失|概况|列名|字段/.test(q);
  const plan = {
    metric: "value",
    analysis: "file",
    group_by: [] as string[],
    start: "",
    end: "",
  };
  const base = {
    status: "ok",
    session_id: "",
    unit: "",
    retries: 0,
    truncated: false,
    params: {},
    plan,
    sql: "",
    rows: [] as Row[],
    columns: [] as string[],
  };
  const info =
    d.name +
    " · " +
    d.rows.length.toLocaleString() +
    " 行 · " +
    keys.length +
    " 列";
  if (preview || profile) {
    const n = Math.min(Number(q.match(/前\s*(\d+)/)?.[1] || 20), 500);
    const rows = preview
      ? d.rows
          .slice(0, n)
          .map((r) => Object.fromEntries(r.map((x, i) => ["c" + i, x])))
      : keys.map((key, i) => ({
          field: key,
          type: d.numeric.includes(key)
            ? "数值"
            : d.dates.includes(key)
              ? "日期"
              : "文本",
          missing: d.rows.reduce((n, r) => n + Number(!r[i]), 0),
          unique: new Set(d.rows.map((r) => r[i]).filter(Boolean)).size,
        }));
    if (!rows.length) throw Error("请输入大于零的行数。");
    const cols = Object.keys(rows[0]);
    return {
      ...base,
      rows,
      columns: cols,
      file: {
        title: preview ? "数据预览" : "文件概览",
        period: info,
        mode: "table",
        headers: preview ? keys : ["字段", "类型", "缺失值", "非空去重数"],
      },
      summary: preview
        ? "显示前 " + rows.length + " 行。"
        : "已在本机读取 " +
          d.rows.length +
          " 行，识别到 " +
          d.numeric.length +
          " 个数值字段。",
      sql: "本地读取，忽略空白行。Excel 仅读取首张工作表。",
    };
  }
  const longest = (ks: string[]) =>
    [...ks].sort((a, b) => b.length - a.length).find((k) => q.includes(k));
  let filter = prior?.filter;
  const condition = q.match(/([^，,\s]+?)\s*(?:=|为|等于)\s*([^，,\s]+)/);
  if (/全部|取消筛选/.test(q)) filter = undefined;
  else if (condition) {
    const key = keys.find((k) => condition[1].endsWith(k));
    if (!key) throw Error("请用“列名=内容，问题”筛选。");
    filter = [key, condition[2]];
  } else if (q.startsWith("只看")) {
    const v = q.slice(2).split(/[，,]/)[0].trim();
    const found = keys.filter((_, i) => d.rows.some((r) => r[i] === v));
    if (found.length !== 1)
      throw Error("请指定筛选列，例如“地区=华东，销售额总和”。");
    filter = [found[0], v];
  }
  if (/同比|环比|预测|中位|大于|小于|[<>]|排名|前\d+名|相关性/.test(q))
    throw Error("目前支持分组、精确筛选、计数、求和、均值和最值。");
  const op = /平均|均值/.test(q)
    ? "平均值"
    : /最大|最高/.test(q)
      ? "最大值"
      : /最小|最低/.test(q)
        ? "最小值"
        : /行数|多少行|几行|记录数|计数/.test(q)
          ? "行数"
          : /总和|求和|合计|总计|总额/.test(q)
            ? "总和"
            : "";
  const metric = longest(d.numeric);
  const grain = q.match(/按(月|年|日|天)/)?.[1];
  const groupKey = keys.find(
    (k) =>
      q.includes("按" + k) || q.includes("各" + k) || q.includes(k + "分组"),
  );
  if (q.includes("按") && !groupKey && !grain)
    throw Error("没有找到分组字段，请使用表中的完整列名。");
  if (
    !op &&
    !metric &&
    !groupKey &&
    !grain &&
    !condition &&
    !/只看|取消筛选|全部/.test(q)
  )
    throw Error("请指定列名和分析方式，例如“" + prompts(d)[0] + "”。");
  const dateGrain = grain && !(groupKey && !d.dates.includes(groupKey)) ? grain : undefined;
  const group = dateGrain
    ? longest(d.dates) || d.dates[0]
    : groupKey || (/整体|不分组|全部数据/.test(q) ? "" : prior?.group || "");
  if (dateGrain && !group) throw Error("按时间统计需要日期列，例如 2025-06-01。");
  const spec: Spec = {
    metric:
      metric || prior?.metric || (d.numeric.length === 1 ? d.numeric[0] : ""),
    group,
    filter,
    op: op || (metric ? "总和" : prior?.op || "行数"),
    grain: dateGrain || (!groupKey && group ? prior?.grain : undefined),
  };
  const count = spec.op === "行数",
    i = keys.indexOf(spec.metric),
    g = keys.indexOf(group);
  if (!count && !d.numeric.includes(spec.metric))
    throw Error("请指定数值列：" + (d.numeric.join("、") || "未识别到数值列"));
  const buckets = new Map<string, number[]>();
  for (const r of d.rows) {
    if (filter && r[keys.indexOf(filter[0])] !== filter[1]) continue;
    if (!count && !r[i]) continue;
    let key = r[g] || "(空)";
    if (spec.grain && r[g]) {
      const [year, month, day] = r[g].split(/[-/]/);
      key = [year, month.padStart(2, "0"), day.padStart(2, "0")]
        .slice(0, spec.grain === "年" ? 1 : spec.grain === "月" ? 2 : 3)
        .join("-");
    }
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key)!.push(count ? 1 : numeric(r[i]));
  }
  if (!buckets.size)
    throw Error("没有匹配的有效数据。可输入“取消筛选”或更换条件。");
  const rows: Row[] = [];
  for (const [label, vals] of buckets) {
    const sum = vals.reduce((x, y) => x + y, 0);
    const val =
      spec.op === "平均值"
        ? sum / vals.length
        : spec.op === "最大值"
          ? Math.max(...vals)
          : spec.op === "最小值"
            ? Math.min(...vals)
            : sum;
    if (!Number.isFinite(val)) throw Error("数值超出支持范围。");
    rows.push(group ? { label, value: val } : { value: val });
  }
  const time = d.dates.includes(group);
  if (time) rows.sort((a, b) => String(a.label).localeCompare(String(b.label)));
  const title =
    (group ? "按" + (spec.grain || group) + " · " : "") +
    (count ? "" : spec.metric) +
    spec.op;
  const headers = group
    ? [spec.grain || group, count ? "行数" : spec.metric + spec.op]
    : [title];
  const details =
    (filter ? filter.join(" = ") + " · " : "") +
    "共 " +
    rows.length +
    " 组，" +
    (count ? "统计所有匹配行。" : "计算时跳过空值。");
  const top=rows.reduce((a,b)=>Number(a.value)>=Number(b.value)?a:b)
  const highlight=group && rows.length>1
    ? String(top.label)+" 的"+headers[1]+"最高，为 "+Number(top.value).toLocaleString("zh-CN",{maximumFractionDigits:6})+"。"
    : ""
  return {
    ...base,
    unit: count ? "行" : "",
    columns: group ? ["label", "value"] : ["value"],
    rows: rows.slice(0, 500),
    truncated: rows.length > 500,
    summary: highlight+details,
    sql: "本地计算 · " + title + "\n" + details,
    params: spec,
    file: {
      spec,
      title,
      period: info,
      mode: !group
        ? "number"
        : rows.length > 100
          ? "table"
          : time
            ? "line"
            : "bar",
      headers,
    },
  };
}
