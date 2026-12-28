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
export function analyze(
  d: Dataset,
  view: "概览" | "文件概览" | "缺失值" | "预览" = "概览",
  n = 20,
): Answer {
  const keys = d.keys,
    preview = view === "预览";
  const { base, info } = metadata(d);
  if (d.sheets) {
    const rows = d.sheets.map((s) => ({
      sheet: s.name,
      count: s.rows.length,
      width: s.keys.length,
      fields: preview
        ? s.rows[0]?.join(" · ") || "空表"
        : view === "缺失值"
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
          preview ? "首行数据" : view === "缺失值" ? "空值数" : "字段",
        ],
      },
      summary: "已读取全部 " + rows.length + " 张工作表。直接提问即可。",
      sql: "本地读取全部工作表，忽略空白行。",
    };
  }
  {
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

export function calculate(d: Dataset, spec: Spec): Answer {
  const keys = d.keys;
  const { base, info } = metadata(d);
  if (!spec || typeof spec !== "object") throw Error("未收到有效计划。");
  const { group, filter, grain, order, limit } = spec;
  if (
    typeof spec.metric !== "string" ||
    ![
      "总和",
      "平均值",
      "最大值",
      "最小值",
      "行数",
      "去重数",
      "非空数",
    ].includes(spec.op) ||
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
  const nonempty = spec.op === "非空数";
  const count = spec.op === "行数",
    i = keys.indexOf(spec.metric),
    g = keys.indexOf(group);
  if (count && spec.metric) throw Error("行数计划不能指定指标。");
  if ((nonempty || distinct) && i < 0)
    throw Error("未找到计数字段，请核对字段名称。");
  if (!count && !distinct && !nonempty && !d.numeric.includes(spec.metric))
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
      .push(
        count || nonempty ? 1 : distinct ? codes.get(r[i])! : numeric(r[i]),
      );
  }
  if (!group && (count || distinct || nonempty) && !buckets.size)
    buckets.set("(空)", []);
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
  if (limit) {
    let end = limit;
    while (end < rows.length && rows[end].value === rows[limit - 1].value)
      end++;
    rows.splice(end);
  }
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
        (limit ? "前 " + limit + " 组（含并列）" : "") +
        "，"
      : "") +
    (count ? "统计所有匹配行。" : "计算时跳过空值。");
  const top = rows.reduce((a, b) =>
    Number(a.value) >= Number(b.value) ? a : b,
  );
  const highlight =
    group &&
    rows.length > 1 &&
    order !== "asc" &&
    rows.filter((r) => r.value === top.value).length === 1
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
export function fileContext(d: Dataset, history: Exchange[], question = "") {
  // Only report literal values already present in the question, never neighboring cells.
  const hits = new Map<
    string,
    { sheet?: string; field: string; value: string }
  >();
  if (question)
    for (const s of d.sheets ?? [d]) {
      for (const row of s.rows)
        row.forEach((value, i) => {
          if (
            value.length < 2 ||
            value.length > question.length ||
            !question.includes(value)
          )
            return;
          const hit = {
            sheet: d.sheets ? s.name : undefined,
            field: s.keys[i],
            value,
          };
          hits.set(JSON.stringify(hit), hit);
        });
    }
  const exactMatches = [...hits.values()]
    .sort((a, b) => b.value.length - a.value.length)
    .slice(0, 10);
  const schema = d.sheets
    ? {
        schema: "每个计算计划使用精确工作表名和字段名。",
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
      selection: t.a?.selection
        ? {
            sheet: t.a.selection.sheet,
            kind: t.a.selection.kind,
            field: t.a.selection.field,
            matched: t.a.selection.indices.length,
          }
        : undefined,
      spec: t.a?.file?.spec,
      specs: t.a?.file?.specs,
      lookup:
        t.a?.file && ["数据预览", "记录详情"].includes(t.a.file.title)
          ? t.a.params
          : undefined,
      clarification: t.a?.status === "clarify" ? t.a.message : undefined,
    }));
  const encode = () =>
    JSON.stringify({ ...schema, exactMatches, history: recent });
  while (recent.length > 1 && encode().length > 14000) recent.shift();
  if (encode().length > 14000 && schema.sheets) {
    const compact = JSON.stringify({
      schema: schema.schema,
      exactMatches,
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

export function executePlan(d: Dataset, input: Spec): Answer {
  if (
    !input ||
    typeof input !== "object" ||
    (!d.sheets && input.sheet && input.sheet !== d.name)
  )
    throw Error("模型返回的工作表无效。");
  const { sheet, metric, group, op, filter, order, limit, grain } = input;
  if (op === "组均总和") {
    const source =
      d.sheets?.find((s) => s.name === sheet) ?? (!d.sheets ? d : undefined);
    if (
      !source ||
      !group ||
      grain ||
      order ||
      limit ||
      !source.keys.includes(group)
    )
      throw Error("请指定有效的分母字段。");
    const idx = source.keys.indexOf(group);
    const records = source.rows.filter((row) => row[idx]);
    const total = calculate(
      { ...source, rows: records },
      { metric, group: "", op: "总和", filter },
    );
    const count = calculate(
      { ...source, rows: records },
      { metric: group, group: "", op: "去重数", filter },
    );
    const n = Number(count.rows[0].value),
      sum = Number(total.rows[0].value);
    if (!n) throw Error("没有可计算的非空分组。");
    const title = "每个" + group + "的平均" + metric;
    return {
      ...total,
      rows: [{ value: sum / n }],
      sql:
        total.sql +
        "\n" +
        sum +
        " ÷ " +
        n +
        " 个不同的" +
        group +
        "（排除空分组）",
      params: input,
      file: { ...total.file!, spec: input, title, headers: [title] },
    };
  }
  const spec = {
    metric: metric ?? "",
    group: group ?? "",
    op,
    filter,
    order,
    limit,
    grain,
  };
  if (!d.sheets) return calculate(d, spec);
  const source = d.sheets.find((s) => s.name === sheet);
  if (!source || !source.rows.length)
    throw Error("未定位到有效工作表，请补充要分析的业务指标。");
  const answer = calculate(source, { ...spec, sheet });
  return { ...answer, summary: "来源：" + sheet + " · " + answer.summary };
}

export function compareSheets(d: Dataset, specs: Spec[]): Answer {
  if (!Array.isArray(specs) || !specs.length || specs.length > 20)
    throw Error("跨表计划需包含 1 至 20 个计算。");
  const answers = specs.map((p) => executePlan(d, p));
  const rows = answers.flatMap((a, i) =>
    a.rows.map((r) => ({
      sheet: specs[i].sheet ?? d.name,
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
    sql: answers
      .map((a, i) => (specs[i].sheet ?? d.name) + " · " + a.sql)
      .join("\n"),
    params: { specs },
    summary: "各项指标独立计算。",
    file: {
      title: d.sheets ? "跨表对比" : "多指标对比",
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
  if (matching.length === 1 && fields.length > 1) {
    const record = matching[0];
    return {
      ...metadata(s).base,
      rows: fields.map((field) => ({
        field,
        content: record[s.keys.indexOf(field)] || "—",
      })),
      columns: ["field", "content"],
      params: p,
      summary: filter
        ? filter[0] + "「" + filter[1] + "」的详细信息。"
        : "匹配 1 条记录。",
      sql:
        s.name +
        " · " +
        (filter ? filter.join(" = ") : "当前范围") +
        "，精确匹配 1 条记录。",
      file: {
        title: "记录详情",
        period: s.name,
        mode: "table",
        headers: ["字段", "内容"],
      },
    };
  }
  const result = analyze(
    {
      ...s,
      keys: fields,
      rows: matching
        .slice(0, limit)
        .map((r) => fields.map((k) => r[s.keys.indexOf(k)])),
    },
    "预览",
    limit,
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

export function unionDistinct(d: Dataset, specs: Spec[]): Answer {
  if (
    !d.sheets ||
    !Array.isArray(specs) ||
    specs.length < 2 ||
    specs.length > 20 ||
    new Set(specs.map((p) => p?.sheet)).size !== specs.length ||
    specs.some(
      (p) => p?.op !== "去重数" || p.group || p.order || p.limit || p.grain,
    )
  )
    throw Error("跨表去重需要不同工作表的独立去重计划。");
  const answer = compareSheets(d, specs);
  const values = new Set<string>();
  for (const p of specs) {
    const s: Dataset = d.sheets.find((source) => source.name === p.sheet)!;
    const i = s.keys.indexOf(p.metric);
    for (const row of s.rows) {
      if (p.filter && row[s.keys.indexOf(p.filter[0])] !== p.filter[1])
        continue;
      if (row[i]) values.add(row[i]);
    }
  }
  return {
    ...answer,
    summary:
      "跨表去重后共 " + values.size + " 个不同值，忽略空白，区分大小写。",
    sql: answer.sql + "\n跨表取并集后计数。",
    file: { ...answer.file!, title: "跨表去重" },
  };
}

type TextPlan = { sheet?: string; field: string; label: string };
export function textCandidates(d: Dataset, p: TextPlan) {
  const source = d.sheets ? d.sheets.find((s) => s.name === p?.sheet) : d;
  if (
    !source ||
    !p ||
    !source.keys.includes(p.field) ||
    !source.keys.includes(p.label) ||
    p.field === p.label
  )
    throw Error("请明确需要比较的文本字段和要返回的名称字段。");
  const i = source.keys.indexOf(p.field),
    j = source.keys.indexOf(p.label);
  const distinct = Array.from(
    new Set(source.rows.map((r) => r[i]).filter(Boolean)),
  );
  if (!distinct.length) throw Error("判断字段没有非空内容。");
  const context = JSON.stringify({
    field: p.field,
    values: distinct.map((value, id) => ({ id, value })),
  });
  if (distinct.length > 100 || context.length > 14000)
    throw Error(
      "相关文本超过单次分析范围（100 个不同值或 14000 字符）。请缩小数据范围后重试。",
    );
  return { source, i, j, distinct, context };
}

export function selectText(
  d: Dataset,
  p: TextPlan,
  groups: { reason: string; ids: number[] }[],
): Answer {
  const { source, i, j, distinct } = textCandidates(d, p);
  const reasons = new Map<string, string>();
  if (!Array.isArray(groups)) throw Error("未获得有效的文本判断结果。");
  for (const g of groups) {
    if (
      !g ||
      typeof g.reason !== "string" ||
      !g.reason.trim() ||
      g.reason.length > 150 ||
      !Array.isArray(g.ids)
    )
      throw Error("文本判断缺少依据。");
    for (const id of g.ids) {
      if (
        !Number.isInteger(id) ||
        id < 0 ||
        id >= distinct.length ||
        reasons.has(distinct[id])
      )
        throw Error("文本匹配编号无效，请重试。");
      reasons.set(distinct[id], g.reason);
    }
  }
  const rows = source.rows
    .filter((r) => reasons.has(r[i]))
    .map((r) => ({
      label: r[j] || "（空）",
      reason: reasons.get(r[i])!,
      evidence: r[i],
    }));
  const summary = Array.from(new Set(reasons.values()))
    .map((reason) => {
      const names = [
        ...new Set(rows.filter((r) => r.reason === reason).map((r) => r.label)),
      ];
      return (
        reason +
        "：" +
        names.slice(0, 10).join("、") +
        (names.length > 10 ? "等 " + names.length + " 项" : "") +
        "。"
      );
    })
    .join(" ");
  return {
    ...metadata(source).base,
    selection: {
      sheet: p.sheet,
      kind: "semantic",
      field: p.field,
      indices: source.rows.flatMap((r, k) => (reasons.has(r[i]) ? [k] : [])),
    },
    columns: ["label", "reason", "evidence"],
    rows: rows.slice(0, 500),
    truncated: rows.length > 500,
    summary: summary || "在该字段的非空文本中未找到符合条件的记录。",
    sql:
      "DeepSeek 判断「" +
      p.field +
      "」的 " +
      distinct.length +
      " 个不同文本值。浏览器按匹配编号取回原文和「" +
      p.label +
      "」，共 " +
      rows.length +
      " 行。空白值不参与判断。",
    file: {
      title: "文本筛选结果",
      period: source.name,
      mode: "table",
      headers: [p.label, "判断依据", p.field + "（原文）"],
    },
  };
}

export function unwrapModel<
  T extends { kind?: string; content?: unknown; spec?: unknown },
>(value: T): T {
  if (
    value &&
    !value.kind &&
    value.content &&
    typeof value.content === "object" &&
    "kind" in value.content
  )
    value = value.content as T;
  const nested = value?.spec;
  if (
    value?.kind === "plan" &&
    nested &&
    typeof nested === "object" &&
    "kind" in nested &&
    typeof nested.kind === "string"
  ) {
    const { kind, ...fields } = nested;
    return {
      ...value,
      kind,
      spec: "spec" in fields ? fields.spec : fields,
    } as T;
  }
  return value;
}

type ModelPlan = {
  kind: string;
  scope?: "previous" | "all";
  specs?: Spec[];
  missing?: boolean;
  spec?: Partial<Spec> & {
    semantic?: TextPlan;
    field?: string;
    label?: string;
    fields?: string[];
  };
  aggregate?: Spec;
};

// The model identifies the scope; row membership never leaves the browser.
export async function runPlan(
  d: Dataset,
  history: Exchange[],
  plan: ModelPlan,
  select: (context: string) => Promise<{
    kind: string;
    message?: string;
    groups?: Parameters<typeof selectText>[2];
    direction?: "min" | "max";
    levels?: { id: number; rank: number; reason: string }[];
  }>,
  resolveScope?: (context: string) => Promise<{ scope?: string }>,
): Promise<Answer> {
  plan = unwrapModel(plan);
  if (!plan || (plan.scope && !["previous", "all"].includes(plan.scope)))
    throw Error("无法确认查询范围，请重新提问。");
  // Normalize equivalent model envelopes before selecting or computing any rows.
  if (plan.kind === "plan" && plan.spec?.op) plan = { ...plan, kind: "query" };
  if (plan.spec?.semantic) {
    const { semantic, ...base } = plan.spec;
    if (
      !["lookup", "query"].includes(plan.kind) ||
      !semantic.field ||
      !semantic.label ||
      (semantic.sheet && base.sheet && semantic.sheet !== base.sheet)
    )
      throw Error("组合筛选的来源或判断字段不明确。");
    plan = {
      ...plan,
      kind: "semantic",
      spec: {
        ...base,
        field: semantic.field,
        label: semantic.label,
        sheet: base.sheet || semantic.sheet,
      },
      aggregate:
        plan.kind === "query" && base.op
          ? ({ ...base, filter: undefined } as Spec)
          : plan.aggregate,
    };
  }
  const recent = history.filter((t) => t.ai && t.a).slice(-5);
  if (recent.at(-1)?.a?.selection && !plan.scope && plan.kind !== "overview") {
    const result = await resolveScope?.(JSON.stringify(recent.map((t) => t.q)));
    if (result?.scope !== "previous" && result?.scope !== "all")
      throw Error("无法确定查询范围，请说明是沿用上轮筛选还是查询全表。");
    plan = { ...plan, scope: result.scope };
  }
  const previous =
    plan.scope === "previous"
      ? history.findLast((t) => t.ai && t.a)?.a?.selection
      : undefined;
  if (plan.scope === "previous" && !previous)
    throw Error("上次结果没有可复用的明细范围，请说明筛选条件。");
  if (plan.kind === "overview")
    return analyze(d, plan.missing ? "缺失值" : "概览");
  if (plan.kind === "unionDistinct" && !previous)
    return unionDistinct(d, plan.specs!);
  if (plan.kind === "compare" && !previous)
    return compareSheets(d, plan.specs!);
  const p = plan.spec ?? {};
  if (plan.kind === "query" && !p.op && Array.isArray(p.fields))
    plan = { ...plan, kind: "lookup" };
  const sheet = p.sheet || previous?.sheet;
  if (!d.sheets && sheet && sheet !== d.name) throw Error("未找到指定工作表。");
  const source = d.sheets ? d.sheets.find((s) => s.name === sheet) : d;
  if (!source || (previous && previous.sheet !== sheet))
    throw Error("请确认查询与上次筛选使用同一工作表。");
  let ids = previous ? previous.indices.slice() : source.rows.map((_, i) => i);
  const scoped = (): Dataset => ({
    ...source,
    rows: ids.map((i) => source.rows[i]),
  });
  const filter = p.filter;
  if (filter != null) {
    if (
      !Array.isArray(filter) ||
      filter.length !== 2 ||
      !source.keys.includes(filter[0]) ||
      typeof filter[1] !== "string"
    )
      throw Error("筛选字段或取值无效。");
  }
  let a: Answer;
  if (
    plan.kind === "compare" &&
    previous &&
    plan.specs?.every((x) => !x.sheet || x.sheet === sheet)
  ) {
    a = compareSheets(
      scoped(),
      plan.specs.map((x) => ({ ...x, sheet: undefined })),
    );
  } else if (plan.kind === "semantic") {
    if (filter)
      ids = ids.filter(
        (i) => source.rows[i][source.keys.indexOf(filter[0])] === filter[1],
      );
    const subset = scoped(),
      textPlan = p as TextPlan;
    const { context, distinct } = textCandidates(subset, textPlan);
    const selected = unwrapModel(await select(context));
    if (selected?.kind === "levels") {
      const { levels, direction } = selected;
      if (
        !Array.isArray(levels) ||
        levels.length !== distinct.length ||
        new Set(levels.map((v) => v?.id)).size !== distinct.length ||
        levels.some(
          (v) =>
            !v ||
            !Number.isInteger(v.id) ||
            v.id < 0 ||
            v.id >= distinct.length ||
            !Number.isSafeInteger(v.rank),
        ) ||
        (direction !== "min" && direction !== "max")
      )
        throw Error("无法核对全部候选等级，请重新提问。");
      const best = (direction === "max" ? Math.max : Math.min)(
        ...levels.map((v) => v.rank),
      );
      selected.groups = levels
        .filter((v) => v.rank === best)
        .map((v) => ({ ids: [v.id], reason: v.reason }));
    } else if (selected?.kind !== "selection")
      throw Error(selected?.message || "未获得有效判断，请补充条件。");
    a = selectText(subset, textPlan, selected.groups!);
    ids = a.selection!.indices.map((i) => ids[i]);
    if (!plan.aggregate && p.fields && a.file) {
      if (
        !Array.isArray(p.fields) ||
        p.fields.length > source.keys.length ||
        p.fields.some((k) => !source.keys.includes(k))
      )
        throw Error("查询字段不存在。");
      const extra = [...new Set(p.fields)].filter(
        (k) => k !== p.field && k !== p.label,
      );
      extra.forEach((key, index) => {
        const column = "extra" + index;
        const j = source.keys.indexOf(key);
        a.columns.push(column);
        a.file!.headers.push(key);
        a.rows.forEach((row, k) => {
          row[column] = source.rows[ids[k]][j];
        });
      });
    }
    if (plan.aggregate) {
      if (
        plan.aggregate.filter ||
        (plan.aggregate.sheet && plan.aggregate.sheet !== sheet)
      )
        throw Error("附加统计范围无效。");
      a = executePlan(scoped(), { ...plan.aggregate, sheet: undefined });
    }
  } else if (plan.kind === "lookup" || plan.kind === "query") {
    const subset = scoped();
    a =
      plan.kind === "lookup"
        ? retrieveRows(subset, p as Parameters<typeof retrieveRows>[1])
        : executePlan(subset, { ...p, sheet: undefined } as Spec);
    if (filter)
      ids = ids.filter(
        (i) => source.rows[i][source.keys.indexOf(filter[0])] === filter[1],
      );
    if (plan.kind === "query" && p.group && p.limit) {
      if (a.truncated || p.grain) return a;
      const groupIndex = source.keys.indexOf(p.group);
      const labels = new Set(a.rows.map((r) => r.label));
      ids = ids.filter((i) => labels.has(source.rows[i][groupIndex] || "(空)"));
    }
  } else throw Error("模型未返回可执行的分析计划，请重新提问。");
  if (a.file?.spec && sheet) a.file.spec.sheet = sheet;
  if (previous || filter || plan.kind === "semantic" || (p.group && p.limit)) {
    a.selection = {
      sheet,
      indices: ids,
      kind: plan.kind,
      field: p.field ?? filter?.[0] ?? (p.group || previous?.field),
    };
  }
  const prefix =
    (sheet ? sheet + " · " : "") +
    (previous ? "沿用上轮 " + previous.indices.length + " 条记录 · " : "");
  if (a.file && prefix) a.file.period = prefix + a.file.period;
  a.sql = prefix + a.sql;
  return a;
}
