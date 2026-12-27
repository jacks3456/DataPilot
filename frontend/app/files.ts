import type { Answer, Row } from "./model";
import Papa from "papaparse";

export type Dataset = {
  sheets?: Dataset[];
  name: string;
  keys: string[];
  rows: string[][];
  numeric: string[];
  dates: string[];
};
export type Spec = {
  sheet?: string;
  metric: string;
  group: string;
  op: string;
  filter?: [string, string];
  grain?: string;
  order?: string;
  limit?: number;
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
  if (
    body.length > 50000 ||
    header.length > 100 ||
    body.length * header.length > 500000
  )
    throw Error("最多 5 万行、100 列、50 万个单元格。");
  const names = Array.from(header, text);
  const reserved = new Set(names);
  const used = new Set<string>();
  const shorten = (value: string, length: number) =>
    value
      .slice(0, length)
      .replace(/[\uD800-\uDBFF]$/, "")
      .trimEnd();
  const keys = names.map((name, i) => {
    const base = shorten(name, 80) || `列${i + 1}`;
    let key = base;
    let count = 2;
    while (used.has(key) || (key !== name && reserved.has(key))) {
      const suffix = `_${count++}`;
      key = shorten(base, 80 - suffix.length) + suffix;
    }
    used.add(key);
    return key;
  });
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
export function workbook(
  name: string,
  input: { sheet: string; data: unknown[][] }[],
): Dataset {
  let cells = 0;
  const sheets = input.map(({ sheet, data }) => {
    const records = data.filter((row) => row.some((x) => text(x)));
    const width = records.reduce((max, row) => Math.max(max, row.length), 0);
    cells += width * records.length;
    if (cells > 500000) throw Error("工作簿合计最多 50 万个单元格。");
    if (records.length < 2) {
      // A one-row note has no header. Preserve its contents as data.
      return {
        name: sheet,
        rows: records.map((row) => Array.from(row, text)),
        keys: Array.from({ length: width }, (_, i) => "列" + (i + 1)),
        numeric: [],
        dates: [],
      };
    }
    return recoverHeaders(dataset(sheet, records));
  });
  if (!sheets.some((s) => s.rows.length)) throw Error("工作簿没有数据。");
  if (sheets.length === 1) return { ...sheets[0], name };
  return { name, sheets, rows: [], keys: [], numeric: [], dates: [] };
}

export async function loadFile(file: File) {
  if (file.size > 5 * 1024 * 1024) throw Error("文件不能超过 5 MB。");
  const ext = file.name.split(".").pop()?.toLowerCase();
  if (ext === "xlsx") {
    const { default: read } = await import("read-excel-file/browser");
    return workbook(file.name, await read(file));
  }
  const raw = (await file.text()).replace(/^\uFEFF/, "");
  if (ext === "json" || ext === "jsonl" || ext === "ndjson") {
    const parsed =
      ext === "json"
        ? JSON.parse(raw)
        : raw
            .split(/\r?\n/)
            .filter((line) => line.trim())
            .map((line) => JSON.parse(line));
    const items = Array.isArray(parsed) ? parsed : [parsed];
    if (
      !Array.isArray(items) ||
      !items.length ||
      !items.every((r) => r && typeof r === "object" && !Array.isArray(r))
    )
      throw Error("JSON 需要对象或对象数组。");
    const keys = [...new Set(items.flatMap((r) => Object.keys(r)))];
    if (keys.length > 100 || keys.length * items.length > 500000)
      throw Error("文件列数或单元格过多。");
    return dataset(file.name, [
      keys,
      ...items.map((r) =>
        keys.map((k) =>
          !Object.hasOwn(r, k)
            ? ""
            : r[k] && typeof r[k] === "object"
              ? JSON.stringify(r[k])
              : r[k],
        ),
      ),
    ]);
  }
  if (ext !== "csv" && ext !== "tsv" && ext !== "txt")
    throw Error("支持 XLSX、CSV、TSV、分隔文本 TXT、JSON、JSONL 和 NDJSON。");
  const parsed = Papa.parse<string[]>(raw, {
    delimiter: ext === "tsv" ? "\t" : "",
    skipEmptyLines: "greedy",
  });
  if (parsed.errors.some((e) => e.code !== "UndetectableDelimiter"))
    throw Error("无法解析文件，请检查引号和分隔符。");
  return dataset(file.name, parsed.data);
}
export function prompts(d: Dataset) {
  if (d.sheets) return ["文件概览", "查看缺失值", "预览数据"];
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
  const { base, info } = metadata(d);
  if (d.sheets) {
    if (!preview && !profile) {
      const candidates = d.sheets.filter((s) => q.includes(s.name));
      if (candidates.length !== 1)
        throw Error(
          "请开启 DeepSeek 自动定位数据，或在本地问题中注明工作表名。",
        );
      return analyze(
        candidates[0],
        q,
        prior?.sheet === candidates[0].name ? prior : undefined,
      );
    }
    const rows = d.sheets.map((s) => ({
      sheet: s.name,
      count: s.rows.length,
      width: s.keys.length,
      fields: preview
        ? s.rows[0]?.join(" · ") || "空表"
        : q.includes("缺失")
          ? s.rows.reduce((n, r) => n + r.filter((x) => !x).length, 0)
          : s.keys.join("、") || "空表",
    }));
    return {
      ...base,
      rows,
      columns: ["sheet", "count", "width", "fields"],
      file: {
        title: "工作簿概览",
        period: d.name,
        mode: "table",
        headers: [
          "工作表",
          "数据行",
          "列数",
          preview ? "首行数据" : q.includes("缺失") ? "空值数" : "字段",
        ],
      },
      summary: "已读取全部 " + rows.length + " 张工作表。直接提问即可。",
      sql: "本地读取全部工作表，忽略空白行。",
    };
  }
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
      sql: "本地读取，忽略空白行。",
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
  const dateGrain =
    grain && !(groupKey && !d.dates.includes(groupKey)) ? grain : undefined;
  const group = dateGrain
    ? longest(d.dates) || d.dates[0]
    : groupKey || (/整体|不分组|全部数据/.test(q) ? "" : prior?.group || "");
  if (dateGrain && !group)
    throw Error("按时间统计需要日期列，例如 2025-06-01。");
  const spec: Spec = {
    metric:
      metric || prior?.metric || (d.numeric.length === 1 ? d.numeric[0] : ""),
    group,
    filter,
    op: op || (metric ? "总和" : prior?.op || "行数"),
    grain: dateGrain || (!groupKey && group ? prior?.grain : undefined),
  };
  return calculate(d, spec);
}

function metadata(d: Dataset) {
  const keys = d.keys;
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
  return { base, info };
}

export function calculate(d: Dataset, spec: Spec, question = ""): Answer {
  const keys = d.keys;
  const { base, info } = metadata(d);
  if (!spec || typeof spec !== "object") throw Error("未收到有效计划。");
  // Resolve explicit time regrouping only when the date column is unambiguous.
  const period = question.match(/(?:每个?|按|逐)(年|月|日|天)/)?.[1];
  if (
    period &&
    d.dates.length === 1 &&
    (!spec.group || !question.includes(spec.group))
  ) {
    spec = {
      ...spec,
      group: d.dates[0],
      grain: period === "天" ? "日" : period,
    };
  }
  const { group, filter, grain, order, limit } = spec;
  if (
    typeof spec.metric !== "string" ||
    !["总和", "平均值", "最大值", "最小值", "行数", "去重数"].includes(
      spec.op,
    ) ||
    (group !== "" && !keys.includes(group)) ||
    (grain &&
      (!d.dates.includes(group) || !["年", "月", "日"].includes(grain))) ||
    (filter != null &&
      (!Array.isArray(filter) ||
        filter.length !== 2 ||
        !keys.includes(filter[0]) ||
        typeof filter[1] !== "string")) ||
    (order && !["asc", "desc"].includes(order)) ||
    (limit != null &&
      (!Number.isInteger(limit) ||
        limit < 0 ||
        limit > 100 ||
        (limit > 0 && (!order || !group)))) ||
    (order && !group)
  )
    throw Error("分析计划超出支持范围，请确认列名、分组和筛选条件。");
  const distinct = spec.op === "去重数";
  const count = spec.op === "行数",
    i = keys.indexOf(spec.metric),
    g = keys.indexOf(group);
  if (distinct && i < 0) throw Error("未找到去重字段，请核对字段名称。");
  if (!count && !distinct && !d.numeric.includes(spec.metric))
    throw Error("请指定数值列：" + (d.numeric.join("、") || "未识别到数值列"));
  const codes = new Map<string, number>();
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
    if (distinct && !codes.has(r[i])) codes.set(r[i], codes.size);
    buckets
      .get(key)!
      .push(count ? 1 : distinct ? codes.get(r[i])! : numeric(r[i]));
  }
  if (!buckets.size)
    throw Error("没有匹配的有效数据。可输入“取消筛选”或更换条件。");
  const rows: Row[] = [];
  for (const [label, vals] of buckets) {
    const sum = vals.reduce((x, y) => x + y, 0);
    const val = distinct
      ? new Set(vals).size
      : spec.op === "平均值"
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
  if (order)
    rows.sort(
      (a, b) =>
        (Number(a.value) - Number(b.value)) * (order === "asc" ? 1 : -1),
    );
  const totalGroups = rows.length;
  if (limit) rows.splice(limit);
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
    totalGroups +
    " 组，" +
    (order
      ? (order === "asc" ? "升序" : "降序") +
        (limit ? "前 " + limit + " 组" : "") +
        "，"
      : "") +
    (count ? "统计所有匹配行。" : "计算时跳过空值。");
  const top = rows.reduce((a, b) =>
    Number(a.value) >= Number(b.value) ? a : b,
  );
  const highlight =
    group && rows.length > 1 && order !== "asc"
      ? String(top.label) +
        " 的" +
        headers[1] +
        "最高，为 " +
        Number(top.value).toLocaleString("zh-CN", {
          maximumFractionDigits: 6,
        }) +
        "。"
      : "";
  return {
    ...base,
    unit: count ? "行" : "",
    columns: group ? ["label", "value"] : ["value"],
    rows: rows.slice(0, 500),
    truncated: rows.length > 500,
    summary: highlight + details,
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
          : time && !order
            ? "line"
            : "bar",
      headers,
    },
  };
}

type Exchange = { q: string; a?: Answer; ai?: boolean };
export function fileContext(d: Dataset, history: Exchange[]) {
  const schema = d.sheets
    ? {
        schema:
          "按问题自动匹配 sheets。query 的 spec 必须带精确 sheet。跨表分别计算用 kind=compare 和 specs 数组；明细用 kind=lookup 和 spec={sheet,fields,filter,limit}。",
        sheets: d.sheets.map((s) => ({
          sheet: s.name,
          rowCount: s.rows.length,
          columns: s.keys.length ? analyze(s, "概览").rows : [],
        })),
      }
    : { rowCount: d.rows.length, columns: analyze(d, "概览").rows };
  const recent = history
    .filter((t) => t.ai && t.a)
    .slice(-5)
    .map((t) => ({
      question: t.q,
      spec: t.a?.file?.spec,
      specs: t.a?.file?.specs,
      lookup: t.a?.file?.title === "数据预览" ? t.a.params : undefined,
      clarification: t.a?.status === "clarify" ? t.a.message : undefined,
    }));
  const encode = () => JSON.stringify({ ...schema, history: recent });
  while (recent.length > 1 && encode().length > 14000) recent.shift();
  if (encode().length > 14000 && schema.sheets) {
    const compact = JSON.stringify({
      schema: schema.schema,
      sheets: schema.sheets.map((s) => ({
        sheet: s.sheet,
        rowCount: s.rowCount,
        columns: s.columns.map((c) => [c.field, c.type]),
      })),
      history: recent,
    });
    if (compact.length <= 14000) return compact;
  }
  if (encode().length > 14000)
    throw Error("字段描述过长，请减少列数或缩短列名。");
  return encode();
}

export function fileReport(d: Dataset, history: Exchange[]): string {
  if (d.sheets)
    return d.sheets
      .map((s) =>
        s.keys.length
          ? fileReport(
              s,
              history.filter((t) => t.a?.file?.spec?.sheet === s.name),
            )
          : s.name + " · 空表",
      )
      .join("\n\n");
  const fields = analyze(d, "概览").rows;
  const fmt = (x: unknown) =>
    Number(x).toLocaleString("zh-CN", { maximumFractionDigits: 6 });
  const lines = [
    d.name + " · 数据分析报告",
    new Date().toLocaleString("zh-CN"),
    "",
    "01   数据质量",
    d.rows.length +
      " 行 · " +
      fields.length +
      " 列 · " +
      fields.reduce((n, f) => n + Number(f.missing), 0) +
      " 个空值",
    ...fields.map(
      (f) =>
        f.field +
        "（" +
        f.type +
        "）  缺失 " +
        f.missing +
        "，非空去重 " +
        f.unique,
    ),
  ];
  const profile = history.findLast((t) => t.a?.status === "profile")?.a
    ?.message;
  if (profile) lines.push("", "AI 字段解读（推断，需核实）", profile);
  lines.push("", "02   全表指标概览");
  const metrics = d.numeric.filter(
    (k) => !/(id$|编号|编码|序号|电话|手机|邮编|证件)/i.test(k),
  );
  if (!metrics.length) lines.push("没有适合自动汇总的数值列。");
  for (const metric of metrics) {
    const index = d.keys.indexOf(metric);
    const values = d.rows
      .map((r) => r[index])
      .filter(Boolean)
      .map(numeric);
    const sum = values.reduce((a, b) => a + b, 0);
    lines.push(
      metric +
        "   有效 " +
        values.length +
        " 项，合计 " +
        fmt(sum) +
        "，均值 " +
        fmt(sum / values.length) +
        "，范围 " +
        fmt(Math.min(...values)) +
        " 至 " +
        fmt(Math.max(...values)),
    );
  }
  const dimension = fields.find(
    (f) =>
      f.type === "文本" &&
      Number(f.unique) > 1 &&
      Number(f.unique) <= 30 &&
      Number(f.unique) < d.rows.length,
  );
  const metric = metrics[0];
  if (metric && dimension) {
    const group = String(dimension.field);
    const top = calculate(d, {
      metric,
      group,
      op: "总和",
      order: "desc",
      limit: 3,
    });
    lines.push(
      "",
      "按" + group + "汇总" + metric + " · 前三组",
      ...top.rows.map((r) => r.label + "   " + fmt(r.value)),
    );
  }
  if (metric && d.dates.length) {
    const trend = calculate(d, {
      metric,
      group: d.dates[0],
      op: "总和",
      grain: "月",
    });
    const points = trend.rows.filter((r) => r.label !== "(空)");
    if (points.length && !trend.truncated) {
      const peak = points.reduce((a, b) =>
        Number(a.value) >= Number(b.value) ? a : b,
      );
      lines.push(
        "",
        "按" +
          d.dates[0] +
          "汇总" +
          metric +
          " · 月度峰值 " +
          peak.label +
          "（" +
          fmt(peak.value) +
          "）",
        ...points.slice(-12).map((r) => r.label + "   " + fmt(r.value)),
      );
    }
  }
  const queries = history.filter((t) => t.a?.file?.spec);
  lines.push("", "03   对话分析结果（最近 10 次）");
  if (!queries.length) lines.push("尚未执行专项查询。");
  for (const t of queries.slice(-10)) {
    const a = t.a!;
    lines.push(
      "",
      t.q,
      a.file!.title + " · " + a.summary,
      ...a.rows
        .slice(0, 10)
        .map((r) => (r.label == null ? "" : r.label + "   ") + fmt(r.value)),
      ...(a.rows.length > 10 || a.truncated ? ["仅展示前 10 项。"] : []),
    );
  }
  lines.push(
    "",
    "04   口径与建议",
    "全表统计不继承对话筛选。数值统计跳过空值，合计仅供可加指标参考。" +
      (fields.some((f) => Number(f.missing) > 0)
        ? "建议先核对缺失记录，再比较各组。"
        : "建议结合业务主键检查重复记录。"),
  );
  return lines.join("\n");
}

export function executePlan(d: Dataset, input: Spec, question: string): Answer {
  const { sheet, metric, group, op, filter, order, limit, grain } = input;
  const spec = {
    metric: metric ?? "",
    group: group ?? "",
    op,
    filter,
    order,
    limit,
    grain,
  };
  if (!d.sheets) return calculate(d, spec, question);
  const source = d.sheets.find((s) => s.name === sheet);
  if (!source || !source.rows.length)
    throw Error("未定位到有效工作表，请补充要分析的业务指标。");
  const answer = calculate(source, { ...spec, sheet }, question);
  return { ...answer, summary: "来源：" + sheet + " · " + answer.summary };
}

export function compareSheets(d: Dataset, specs: Spec[], q: string): Answer {
  if (!d.sheets || !Array.isArray(specs) || !specs.length || specs.length > 20)
    throw Error("跨表计划需包含 1 至 20 个计算。");
  const answers = specs.map((p) => executePlan(d, p, q));
  const rows = answers.flatMap((a, i) =>
    a.rows.map((r) => ({
      sheet: specs[i].sheet!,
      metric: a.file!.title,
      label: r.label ?? "全部",
      value: r.value,
    })),
  );
  return {
    ...answers[0],
    rows: rows.slice(0, 500),
    columns: ["sheet", "metric", "label", "value"],
    truncated: rows.length > 500 || answers.some((a) => a.truncated),
    sql: answers.map((a, i) => specs[i].sheet + " · " + a.sql).join("\n"),
    params: { specs },
    summary: "按来源分别计算，未合并加总。",
    file: {
      title: "跨表对比",
      specs,
      period: d.name,
      mode: "table",
      headers: ["工作表", "指标", "分组", "结果"],
    },
  };
}

export function retrieveRows(
  d: Dataset,
  p: {
    sheet?: string;
    fields: string[];
    filter?: [string, string];
    limit?: number;
  },
): Answer {
  const s = d.sheets ? d.sheets.find((x) => x.name === p?.sheet) : d;
  if (!s || !Array.isArray(p?.fields))
    throw Error("明细查询缺少有效来源或字段。");
  const fields = p.fields.length ? p.fields : s.keys;
  const { filter, limit = 20 } = p;
  if (
    fields.length > s.keys.length ||
    new Set(fields).size !== fields.length ||
    fields.some((k) => !s.keys.includes(k)) ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 500 ||
    (filter != null &&
      (!Array.isArray(filter) ||
        filter.length !== 2 ||
        !s.keys.includes(filter[0]) ||
        typeof filter[1] !== "string"))
  )
    throw Error("请核对明细字段、条件和行数（1–500）。");
  const matching = filter
    ? s.rows.filter((r) => r[s.keys.indexOf(filter[0])] === filter[1])
    : s.rows;
  if (!matching.length) throw Error("没有符合条件的记录。");
  const result = analyze(
    {
      ...s,
      keys: fields,
      rows: matching
        .slice(0, limit)
        .map((r) => fields.map((k) => r[s.keys.indexOf(k)])),
    },
    "预览前" + limit + "行",
  );
  return {
    ...result,
    params: p,
    truncated: matching.length > limit,
    summary:
      s.name +
      " · 匹配 " +
      matching.length +
      " 行，展示 " +
      result.rows.length +
      " 行。",
  };
}

// Older browser histories already contain the banner as normalized column names.
export function recoverHeaders(d: Dataset): Dataset {
  if (d.sheets) return { ...d, sheets: d.sheets.map(recoverHeaders) };
  if (d.rows.length < 2) return d;
  const labels = d.keys.filter((k) => !/^列\d+$/.test(k));
  const banner =
    labels.length === 1 || labels.some((k) => /^table\s*\d+$/i.test(k));
  if (!banner) return d;
  const candidates = d.rows.slice(0, Math.min(5, d.rows.length - 1));
  const index = candidates.findIndex((row, i) => {
    const next = d.rows[i + 1];
    const fields = row.filter(
      (v, j) => v && next[j] && v.length <= 60 && !Number.isFinite(numeric(v)),
    );
    return (
      new Set(fields).size >=
      Math.max(2, labels.length === 1 ? 2 : Math.max(4, labels.length))
    );
  });
  return index < 0 ? d : dataset(d.name, d.rows.slice(index));
}

export function countQuestion(
  d: Dataset,
  question: string,
): Answer | undefined {
  const norm = (s: string) => s.replace(/\s+/g, "").toLowerCase();
  const q = norm(question)
    .replace(/[?？。！!]+$/, "")
    .replace(/^(请问|请帮我|帮我|请)?(统计一下|统计|计算一下|计算)?/, "");
  const matches = [];
  for (const s of d.sheets ?? [d]) {
    for (const [i, key] of s.keys.entries()) {
      const field = norm(key);
      const scoped = norm(s.name);
      const rest = q.startsWith(scoped)
        ? q.slice(scoped.length).replace(/^(中的?|里的?|的)/, "")
        : q;
      const suffix = rest.startsWith(field) ? rest.slice(field.length) : "";
      const explicit =
        /^的?(去重后?|不同值|唯一值|不重复的?)(个数|数量|数)?(是|有|为)?(多少个?|几个)?$/.test(
          suffix,
        );
      const simple =
        /^的?(一共|总共)?(个数|数量|种类)?(是|有|为)?(多少[个种]?|几个|几种)$/.test(
          suffix,
        ) ||
        /^(个数|数量)$/.test(suffix) ||
        ["有多少个", "有几种", "有几个", "多少个"].some(
          (prefix) => rest === prefix + field,
        );
      if (
        !explicit &&
        (!simple ||
          (s.numeric.includes(key) &&
            !/个数|几个|多少个|几种|多少种/.test(suffix)))
      )
        continue;
      matches.push({ s, i, key });
    }
  }
  if (!matches.length || new Set(matches.map((m) => norm(m.key))).size !== 1)
    return;
  const union = new Set<string>();
  const rows = matches.map(({ s, i }) => {
    const values = new Set(s.rows.map((r) => r[i]).filter(Boolean));
    for (const v of values) union.add(v);
    return { source: s.name, value: values.size };
  });
  const { key, s } = matches[0];
  const title = key + " 去重数";
  const scope =
    rows.length === 1
      ? s.name
      : "全工作簿（" + rows.length + " 张含此字段的表）";
  return {
    ...metadata(d).base,
    rows,
    columns: ["source", "value"],
    summary:
      scope +
      " · " +
      key +
      " 有 " +
      union.size +
      " 个不同值，已排除空值。" +
      (rows.length > 1 ? "同名值跨表只计一次。" : ""),
    sql: "按字段原值去重，忽略空白，区分大小写。",
    file: {
      title,
      period: scope,
      mode: "table",
      headers: ["来源", title],
      ...(rows.length === 1
        ? { spec: { sheet: s.name, op: "去重数", metric: key, group: "" } }
        : {
            specs: matches.map((m) => ({
              sheet: m.s.name,
              op: "去重数",
              metric: m.key,
              group: "",
            })),
          }),
    },
  };
}
