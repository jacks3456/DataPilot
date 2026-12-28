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
  where?: Condition;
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
// Older unfiltered lookups omitted selection. Only recover a reproducible list on its original sheet.
function selectionFor(d: Dataset, a?: Answer): Answer["selection"] {
  if (a?.selection) return a.selection;
  if (!a?.file || !["数据预览", "记录详情"].includes(a.file.title) || a.where)
    return;
  const p = a.params as Parameters<typeof retrieveRows>[1];
  if (!Array.isArray(p?.fields) || p.filter) return;
  const source = d.sheets ? d.sheets.find((s) => s.name === p.sheet) : d;
  if (!source || (p.sheet && source.name !== p.sheet)) return;
  try {
    const replay = retrieveRows(source, p);
    if (
      a.summary !== replay.summary ||
      JSON.stringify(a.rows) !== JSON.stringify(replay.rows)
    )
      return;
    return {
      kind: "lookup",
      sheet: p.sheet,
      indices: source.rows.map((_, i) => i),
    };
  } catch {
    return;
  }
}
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
  // Match fragments of the question locally. Never include surrounding cell text.
  const hints: { sheet?: string; field: string; term: string }[] = [];
  if (question && question.length <= 120) {
    const words = question.match(/[\p{L}\p{N}]+/gu) ?? [];
    const terms = new Set<string>();
    for (const word of words)
      for (let i = 0; i < word.length; i++)
        for (let n = Math.min(8, word.length - i); n >= 2; n--)
          terms.add(word.slice(i, i + n));
    if (terms.size) {
      const pattern = new RegExp(
        [...terms].sort((a, b) => b.length - a.length).join("|"),
        "gu",
      );
      for (const s of d.sheets ?? [d]) {
        const best = s.keys.map(() => "");
        for (const row of s.rows)
          row.forEach((v, i) => {
            if (v.length < 2 || best[i]?.length === 8) return;
            for (const m of v.matchAll(pattern))
              if (m[0].length > best[i].length) best[i] = m[0];
          });
        best.forEach((term, i) => {
          if (term)
            hints.push({
              sheet: d.sheets ? s.name : undefined,
              field: s.keys[i],
              term,
            });
        });
      }
    }
  }
  const schemaWords = new Set(
    (d.sheets ?? [d]).flatMap((s) => [s.name, ...s.keys]),
  );
  const exactMatches = [...hits.values()]
    .filter((h) => !schemaWords.has(h.value))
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
    .slice(-8)
    .map((t) => ({ ...t, selection: selectionFor(d, t.a) }))
    .map((t) => ({
      question: t.q,
      where: t.a?.where,
      selection: t.selection
        ? {
            sheet: t.selection.sheet,
            kind: t.selection.kind,
            field: t.selection.field,
            matched: t.selection.indices.length,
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
  const encoded = encode();
  if (hints.length) {
    const enriched = JSON.stringify({
      ...JSON.parse(encoded),
      textHints: hints
        .sort((a, b) => b.term.length - a.term.length)
        .slice(0, 10),
    });
    if (enriched.length <= 14000) return enriched;
  }
  return encoded;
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

// Resolve an unambiguous spelling per source. Keep exact values and never merge variants.
function alignComparison(s: Dataset, p: Spec): Spec {
  function spelling(field: string, value: string) {
    const j = s.keys.indexOf(field);
    if (j < 0 || typeof value !== "string" || !value) return value;
    const key = value.toLowerCase();
    const forms = new Set<string>();
    for (const row of s.rows) {
      if (row[j] === value) return value;
      if (row[j].toLowerCase() === key) forms.add(row[j]);
    }
    if (forms.size > 1) throw Error("同一字段存在多种大小写，请明确原始取值。");
    return [...forms][0] ?? value;
  }
  function align(c: Condition): Condition {
    if ("all" in c) return { all: c.all.map(align) };
    if ("any" in c) return { any: c.any.map(align) };
    if ("not" in c) return c;
    return c.op === "eq" && typeof c.value === "string"
      ? { ...c, value: spelling(c.field, c.value) }
      : c;
  }
  const out = { ...p };
  if (p.where) {
    compileCondition(s, p.where);
    out.where = align(p.where);
  }
  if (Array.isArray(p.filter) && p.filter.length === 2)
    out.filter = [p.filter[0], spelling(...p.filter)];
  return out;
}
export function compareSheets(
  d: Dataset,
  specs: Spec[],
  alignCase = true,
): Answer {
  if (!Array.isArray(specs) || !specs.length || specs.length > 20)
    throw Error("跨表计划需包含 1 至 20 个计算。");
  if (alignCase && d.sheets && new Set(specs.map((p) => p.sheet)).size > 1)
    specs = specs.map((p) => {
      const src = d.sheets!.find((s) => s.name === p.sheet);
      return src ? alignComparison(src, p) : p;
    });
  const answers = specs.map((p) => {
    if (!p?.where) return executePlan(d, p);
    const src = d.sheets ? d.sheets.find((s) => s.name === p.sheet) : d;
    if (!src) throw Error("每个对比项都需要真实工作表名。");
    const rows = src.rows.filter(compileCondition(src, p.where));
    const answer = executePlan({ ...src, rows }, p);
    return { ...answer, sql: JSON.stringify(p.where) + " " + answer.sql };
  });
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

export function unionDistinct(
  d: Dataset,
  specs: Spec[],
  kind = "unionDistinct",
  ignoreCase = false,
): Answer {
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
  const answer = compareSheets(d, specs, false);
  const sets = specs.map((p) => {
    const src = d.sheets!.find((s) => s.name === p.sheet)!;
    const test = p.where ? compileCondition(src, p.where) : () => true;
    const index = src.keys.indexOf(p.metric);
    if (index < 0) throw Error("未找到集合字段");
    const values = new Map<string, string>();
    for (const row of src.rows) {
      if (
        !test(row) ||
        (p.filter && row[src.keys.indexOf(p.filter[0])] !== p.filter[1])
      )
        continue;
      const v = row[index];
      if (v) values.set(ignoreCase ? v.toLowerCase() : v, v);
    }
    return values;
  });
  const values = new Map(sets[0]);
  if (kind === "unionDistinct") {
    for (const set of sets.slice(1)) for (const [k, v] of set) values.set(k, v);
  } else {
    for (const k of values.keys()) {
      const keep =
        kind === "intersection"
          ? sets.every((set) => set.has(k))
          : sets.slice(1).every((set) => !set.has(k));
      if (!keep) values.delete(k);
    }
  }
  const name =
    kind === "intersection"
      ? "跨表交集"
      : kind === "difference"
        ? "首表独有"
        : "跨表去重";
  const rule = ignoreCase ? "忽略大小写" : "区分大小写";
  return {
    ...answer,
    summary:
      name + "后共 " + values.size + " 个不同值，忽略空白，" + rule + "。",
    sql: answer.sql + "\n" + name + " · " + rule,
    rows: Array.from(values.values())
      .slice(0, 500)
      .map((item) => ({ item })),
    columns: ["item"],
    truncated: values.size > 500,
    file: { ...answer.file!, title: name, headers: [specs[0].metric] },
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
      ...("spec" in fields ? fields : {}),
      kind,
      spec: "spec" in fields ? fields.spec : fields,
    } as T;
  }
  return value;
}

export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  | { field: string; op: string; value?: string | number };

// Compile once per plan. Never execute model-supplied code or regular expressions.
export function compileCondition(d: Dataset, root: Condition) {
  let nodes = 0;
  function build(c: Condition, depth: number): (r: string[]) => boolean {
    if (!c || typeof c !== "object" || ++nodes > 32 || depth > 5)
      throw Error("条件无效或嵌套过深。");
    if ("all" in c || "any" in c) {
      const list = "all" in c ? c.all : c.any;
      if (Object.keys(c).length !== 1 || !Array.isArray(list) || !list.length)
        throw Error("条件组只能包含一个非空的 all 或 any。");
      const tests = list.map((x) => build(x, depth + 1));
      return "all" in c
        ? (r) => tests.every((t) => t(r))
        : (r) => tests.some((t) => t(r));
    }
    if ("not" in c) {
      if (Object.keys(c).length !== 1) throw Error("排除条件格式不正确。");
      const inner = build(c.not, depth + 1);
      return (r) => !inner(r);
    }
    const { field, op, value } = c;
    const i = d.keys.indexOf(field);
    if (
      i < 0 ||
      Object.keys(c).some((k) => !["field", "op", "value"].includes(k))
    )
      throw Error("筛选列不存在或条件格式不正确。");
    if (op === "empty") return (r) => !r[i];
    if (op === "filled") return (r) => !!r[i];
    if (
      (typeof value !== "string" && typeof value !== "number") ||
      !String(value).trim()
    )
      throw Error("缺少条件值。");
    const v = String(value).trim();
    if (op === "contains") return (r) => r[i].includes(v);
    if (!["eq", "ne", "lt", "lte", "gt", "gte"].includes(op))
      throw Error("不支持该筛选操作。");
    const ordered = !["eq", "ne"].includes(op);
    const date = d.dates.includes(field);
    const num = d.numeric.includes(field);
    if (ordered && !date && !num) throw Error("大小比较需要日期或数值字段。");
    const scalar = (x: string) =>
      date ? Date.parse(x.replaceAll("/", "-")) : numeric(x);
    if (!ordered && (!num || typeof value === "string"))
      return (r) => (op === "eq" ? r[i] === v : r[i] !== v);
    const b = scalar(v);
    if (!Number.isFinite(b)) throw Error("条件值与字段类型不一致。");
    return (r) => {
      const a = scalar(r[i]);
      if (!Number.isFinite(a)) return false;
      return op === "lt"
        ? a < b
        : op === "lte"
          ? a <= b
          : op === "gt"
            ? a > b
            : op === "gte"
              ? a >= b
              : op === "eq"
                ? a === b
                : a !== b;
    };
  }
  return build(root, 0);
}

export type ModelPlan = {
  sheet?: string;
  link?: { from: string; to: string; ignoreCase?: boolean };
  ignoreCase?: boolean;
  position?: number;
  where?: Condition;
  chart?: "pie" | "bar" | "line" | "table";
  intent?: string;
  kind: string;
  scope?: "previous" | "all";
  specs?: Spec[];
  missing?: boolean;
  spec?: Partial<Spec> & {
    position?: number;
    where?: Condition;
    chart?: ModelPlan["chart"];
    semantic?: TextPlan;
    field?: string;
    label?: string;
    fields?: string[];
    distinct?: boolean;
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
  const recent = history.filter((t) => t.ai && t.a?.status === "ok").slice(-8);
  if (plan.sheet && plan.spec && !plan.spec.sheet)
    plan = { ...plan, spec: { ...plan.spec, sheet: plan.sheet } };
  if (plan.link && plan.scope !== "previous")
    throw Error("跨表引用上次记录必须用 previous。");
  if (
    plan.specs &&
    recent.at(-1)?.a?.file?.specs &&
    !recent.at(-1)?.a?.selection &&
    plan.scope === "previous"
  )
    plan = { ...plan, scope: "all" };
  if (Array.isArray(plan.specs))
    plan = {
      ...plan,
      specs: plan.specs.map((x) => {
        const { spec, ...outer } = x as Spec & { spec?: Spec };
        if (!spec) return x;
        if (
          Object.keys(spec).some(
            (k) =>
              Object.hasOwn(outer, k) &&
              JSON.stringify(spec[k as keyof Spec]) !==
                JSON.stringify(outer[k as keyof Spec]),
          )
        )
          throw Error("对比项中存在冲突的字段或条件。");
        return { ...outer, ...spec };
      }),
    };
  const lastSelection = selectionFor(d, recent.at(-1)?.a);
  const regroup =
    resolveScope &&
    plan.scope === "all" &&
    plan.kind === "query" &&
    plan.spec?.group &&
    !plan.where &&
    !plan.spec.where &&
    !plan.spec.filter &&
    (!plan.spec.sheet || plan.spec.sheet === lastSelection?.sheet);
  if (lastSelection && (!plan.scope || regroup) && plan.kind !== "overview") {
    const result = await resolveScope?.(JSON.stringify(recent.map((t) => t.q)));
    if (result?.scope !== "previous" && result?.scope !== "all")
      throw Error("无法确定查询范围，请说明是沿用上轮筛选还是查询全表。");
    plan = { ...plan, scope: result.scope };
  }
  const previous = plan.scope === "previous" ? lastSelection : undefined;
  if (plan.scope === "previous" && !previous)
    throw Error("上次结果没有可复用的明细范围，请说明筛选条件。");
  const where = plan.where ?? plan.spec?.where;
  if (plan.where && plan.spec?.where)
    throw Error("请将多个筛选合并为一个条件组。");
  if (plan.kind === "overview") {
    if (where) throw Error("当前操作不支持附加条件。");
    return analyze(d, plan.missing ? "缺失值" : "概览");
  }
  if (
    ["compare", "unionDistinct", "intersection", "difference"].includes(
      plan.kind,
    ) &&
    !previous
  ) {
    if (!Array.isArray(plan.specs) || !plan.specs.length)
      throw Error("请用顶层 specs 数组，每项包含 sheet、metric、op。");
    const specs = plan.specs.map((x) =>
      where ? { ...x, where: x.where ? { all: [where, x.where] } : where } : x,
    );
    return plan.kind === "compare"
      ? compareSheets(d, specs)
      : unionDistinct(d, specs, plan.kind, plan.ignoreCase);
  }
  const p = plan.spec ?? {};
  if (plan.kind === "query" && !p.op && Array.isArray(p.fields))
    plan = { ...plan, kind: "lookup" };
  const sheet = p.sheet || previous?.sheet || plan.specs?.[0]?.sheet;
  if (!d.sheets && sheet && sheet !== d.name) throw Error("未找到指定工作表。");
  const source = d.sheets ? d.sheets.find((s) => s.name === sheet) : d;
  if (!source || (previous && previous.sheet !== sheet && !plan.link))
    throw Error("请确认查询与上次筛选使用同一工作表。");
  let ids = previous ? previous.indices.slice() : source.rows.map((_, i) => i);
  if (plan.link) {
    const origin = d.sheets?.find((s) => s.name === previous?.sheet);
    const { from, to, ignoreCase } = plan.link;
    if (
      !origin ||
      !previous ||
      sheet === previous.sheet ||
      !origin.keys.includes(from) ||
      !source.keys.includes(to) ||
      plan.position ||
      p.position ||
      !["query", "lookup"].includes(plan.kind)
    )
      throw Error("需要两个不同来源和有效的关联字段。");
    const norm = (x: string) => (ignoreCase ? x.toLowerCase() : x);
    const values = new Set(
      previous.indices
        .map((i) => norm(origin.rows[i][origin.keys.indexOf(from)]))
        .filter(Boolean),
    );
    const j = source.keys.indexOf(to);
    ids = source.rows.flatMap((row, i) =>
      values.has(norm(row[j])) ? [i] : [],
    );
    if (!ids.length) throw Error("没有匹配的关联记录。");
  }
  const position = plan.position ?? p.position;
  if (position !== undefined) {
    // A scalar total can sit between the visible list and an ordinal question.
    // Never cross a changed scope or use source order for ranked groups.
    let last: Answer | undefined;
    for (const t of recent.slice().reverse()) {
      const s = selectionFor(d, t.a);
      if (
        !s ||
        s.sheet !== sheet ||
        s.indices.length !== ids.length ||
        s.indices.some((id, i) => id !== ids[i])
      )
        break;
      if (t.a?.file?.mode === "number") continue;
      if (
        ["lookup", "semantic"].includes(s.kind) &&
        !t.a?.file?.spec &&
        t.a?.file?.title !== "记录详情"
      )
        last = t.a;
      break;
    }
    if (
      !previous ||
      !last ||
      !Number.isSafeInteger(position) ||
      position < 1 ||
      position > last.rows.length ||
      position > ids.length
    )
      throw Error("请指定上轮明细名单中可见的有效位置。");
    const distinctKey =
      last.selection?.kind === "lookup" &&
      (last.params as { distinct?: boolean }).distinct
        ? last.file?.headers[0]
        : undefined;
    if (distinctKey) {
      const j = source.keys.indexOf(distinctKey);
      if (j < 0) throw Error("未定位到上轮分组字段。");
      ids = ids.filter((i) => source.rows[i][j] === last.rows[position - 1].c0);
    } else ids = [ids[position - 1]];
  }
  if (where) {
    const test = compileCondition(source, where);
    ids = ids.filter((i) => test(source.rows[i]));
  }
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
      throw Error(
        "filter 仅支持 [真实列名,单个精确字符串]，其他条件请完全省略 filter 并使用顶层 where。",
      );
  }
  let a: Answer;
  if (
    plan.kind === "compare" &&
    (previous || where) &&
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
    if (
      plan.kind === "lookup" &&
      p.fields?.length === 1 &&
      (p.distinct === true ||
        (previous &&
          recent.at(-1)?.a?.file?.spec?.op === "去重数" &&
          recent.at(-1)?.a?.file?.spec?.metric === p.fields[0] &&
          p.distinct !== false))
    ) {
      const j = source.keys.indexOf(p.fields[0]);
      ids = ids.filter((i) => !!source.rows[i][j]);
      const unique = [...new Set(ids.map((i) => source.rows[i][j]))];
      const limit = p.limit ?? 500;
      a.rows = unique.slice(0, limit).map((c0) => ({ c0 }));
      a.params = { ...p, distinct: true };
      a.truncated = unique.length > limit;
      a.summary =
        "去重后 " + unique.length + " 项，匹配 " + ids.length + " 行。";
      a.sql += " · 按 " + p.fields[0] + " 去重，忽略空白";
    }
    if (plan.kind === "query" && p.group && p.limit) {
      if (a.truncated || p.grain) return a;
      const groupIndex = source.keys.indexOf(p.group);
      const labels = new Set(a.rows.map((r) => r.label));
      ids = ids.filter((i) => labels.has(source.rows[i][groupIndex] || "(空)"));
    }
  } else throw Error("模型未返回可执行的分析计划，请重新提问。");
  if (a.file?.spec && sheet) a.file.spec.sheet = sheet;
  if (
    previous ||
    filter ||
    where ||
    plan.kind === "semantic" ||
    plan.kind === "lookup" ||
    (p.group && p.limit)
  ) {
    a.selection = {
      sheet,
      indices: ids,
      kind: plan.kind,
      field: p.field ?? filter?.[0] ?? (p.group || previous?.field),
    };
  }
  if (where) {
    a.where = where;
    a.sql = "条件 " + JSON.stringify(where) + "\n" + a.sql;
  }
  const prefix =
    (sheet ? sheet + " · " : "") +
    (plan.link
      ? previous?.sheet +
        "." +
        plan.link.from +
        " → " +
        plan.link.to +
        " 匹配 " +
        ids.length +
        " 行 · "
      : "") +
    (position ? "上轮第 " + position + " 项 · " : "") +
    (previous ? "沿用上轮 " + previous.indices.length + " 条记录 · " : "") +
    (where ? "筛选后 " + ids.length + " 行 · " : "");
  if (a.file && prefix) a.file.period = prefix + a.file.period;
  a.sql = prefix + a.sql;
  return a;
}

type FileTask = "query" | "select" | "scope" | "review";
export type PlanResponse = ModelPlan & {
  message?: string;
  suggestions?: string[];
  insight?: string;
  groups?: Parameters<typeof selectText>[2];
  levels?: { id: number; rank: number; reason: string }[];
  direction?: "min" | "max";
};
type Ask = (task: FileTask, context: string) => Promise<PlanResponse>;

export function validateResult(d: Dataset, a: Answer) {
  if (
    !a.file ||
    !a.columns.length ||
    a.rows.length > 500 ||
    a.rows.some((row) =>
      a.columns.some(
        (key) =>
          !Object.hasOwn(row, key) ||
          (typeof row[key] === "number" && !Number.isFinite(row[key])),
      ),
    )
  )
    throw Error("结果字段缺失或数值异常。");
  if (a.selection) {
    const source = d.sheets
      ? d.sheets.find((s) => s.name === a.selection!.sheet)
      : d;
    if (
      !source ||
      new Set(a.selection.indices).size !== a.selection.indices.length ||
      a.selection.indices.some(
        (i) => !Number.isInteger(i) || i < 0 || i >= source.rows.length,
      )
    )
      throw Error("结果超出数据范围。");
  }
  const spec = a.file.spec;
  if (spec) {
    if (!a.rows.length || a.rows.some((r) => typeof r.value !== "number"))
      throw Error("汇总结果不完整。");
    if (
      spec.order &&
      a.rows.some(
        (r, i) =>
          i > 0 &&
          (spec.order === "desc"
            ? Number(r.value) > Number(a.rows[i - 1].value)
            : Number(r.value) < Number(a.rows[i - 1].value)),
      )
    )
      throw Error("结果排序与计划不符。");
    if (
      !spec.group &&
      a.selection &&
      spec.op === "行数" &&
      a.rows[0].value !== a.selection.indices.length
    )
      throw Error("记录数与筛选范围不符。");
  }
}

// Review uses opaque group references and computed aggregates only, never raw rows.
export function reviewFacts(a: Answer) {
  const spec = a.file?.spec;
  const grouped = !!spec?.group && a.file?.mode !== "number";
  const values = spec ? a.rows.map((r) => Number(r.value)) : [];
  const facts: Record<string, string> = {};
  const stats: Record<string, number> = {};
  const add = (key: string, value: number) => {
    stats[key] = value;
    facts[key] = value.toLocaleString("zh-CN", { maximumFractionDigits: 6 });
  };
  if (a.selection) add("matched", a.selection.indices.length);
  if (values.length === 1 && !grouped) add("value", values[0]);
  if (grouped && values.length && !a.truncated) {
    add("groups", values.length);
    for (const key of ["max", "min"] as const) {
      const v = Math[key](...values);
      add(key, v);
      const labels = a.rows
        .filter((r) => r.value === v)
        .map((r) => String(r.label));
      facts[key + "Group"] =
        labels.slice(0, 5).join("、") + (labels.length > 5 ? "等" : "");
      add(key + "Ties", labels.length);
    }
    if (a.file?.mode === "line") {
      add("first", values[0]);
      add("last", values.at(-1)!);
    }
  }
  if (
    a.file?.specs &&
    a.columns.includes("value") &&
    !a.truncated &&
    a.rows.length <= 10 &&
    a.file.specs.every((s) => !s.group)
  ) {
    a.rows.forEach((r, i) => add("value" + i, Number(r.value)));
  }
  return { facts, stats };
}

export function chooseChart(a: Answer, chart?: ModelPlan["chart"]) {
  const f = a.file,
    s = f?.spec;
  if (!f || !s?.group || f.mode === "number" || a.truncated || !a.rows.length)
    return;
  if (chart === "table" || (chart !== "pie" && a.rows.length > 100)) {
    f.mode = "table";
    return;
  }
  if (
    chart === "pie" &&
    ["行数", "非空数", "总和"].includes(s.op) &&
    !s.limit &&
    a.rows.every((r) => Number(r.value) >= 0) &&
    a.rows.some((r) => Number(r.value) > 0)
  ) {
    f.mode = a.rows.length >= 2 && a.rows.length <= 8 ? "pie" : "table";
    const total = a.rows.reduce((n, r) => n + Number(r.value), 0);
    if (!Number.isFinite(total)) throw Error("分组总量超出范围。");
    a.rows.forEach((r) => {
      r.share = ((100 * Number(r.value)) / total).toFixed(2) + "%";
    });
    a.columns.push("share");
    f.headers.push("占比");
    a.sql += "\n占比 = 各组数值 ÷ 全部分组之和。";
  } else if (chart === "bar") f.mode = "bar";
}

export function applyReview(a: Answer, review: PlanResponse, q: string) {
  const { facts } = reviewFacts(a);
  const text = review.insight;
  // Reject ungrounded numbers, unknown placeholders and code in model prose.
  if (
    typeof text === "string" &&
    text.length <= 240 &&
    text.trim() &&
    !/[{}<>\d]/.test(text.replace(/\{[a-zA-Z]+\d*\}/g, "")) &&
    [...text.matchAll(/\{(\w+)\}/g)].every((m) => Object.hasOwn(facts, m[1]))
  ) {
    a.insight = text.replace(/\{(\w+)\}/g, (_, key) => facts[key]);
  }
  if (Array.isArray(review.suggestions))
    a.suggestions = [
      ...new Set(
        review.suggestions.filter(
          (s) => typeof s === "string" && s.trim() && s !== q && s.length <= 80,
        ),
      ),
    ].slice(0, 3);
}

export async function analyzeQuestion(
  d: Dataset,
  history: Exchange[],
  question: string,
  ask: Ask,
  stage: (s: string) => void,
) {
  const schema = fileContext(d, history, question);
  let feedback = "";
  for (let pass = 0; pass < 2; pass++) {
    stage(pass ? "正在修正分析计划…" : "正在理解问题和筛选范围…");
    const payload = JSON.parse(schema);
    const lastSpecs = payload.history.at(-1)?.specs;
    if (lastSpecs?.length)
      payload.previousSources = [
        ...new Set(lastSpecs.map((s: Spec) => s.sheet)),
      ];
    if (lastSpecs?.length) {
      payload.lastComparison = lastSpecs;
      payload.currentQuestion = question;
      if (JSON.stringify(payload).length > 14000) {
        delete payload.lastComparison;
        delete payload.currentQuestion;
      }
    }
    if (JSON.stringify(payload).length > 14000) delete payload.previousSources;
    if (feedback) {
      payload.correction = feedback.slice(0, 350);
      while (
        JSON.stringify(payload).length > 14000 &&
        payload.history.length > 1
      )
        payload.history.shift();
      if (JSON.stringify(payload).length > 14000)
        throw Error("修正计划所需的上下文过长，请简化问题。");
    }
    let plan = unwrapModel(await ask("query", JSON.stringify(payload)));
    if (
      plan?.kind === "query" &&
      plan.scope === "previous" &&
      d.sheets &&
      plan.spec
    ) {
      const prior = history
        .filter((t) => t.ai && t.a?.status === "ok")
        .at(-1)?.a;
      const selection = selectionFor(d, prior);
      const named = d.sheets.filter((s) => question.includes(s.name));
      const target = named.length === 1 ? named[0] : undefined;
      const source = d.sheets.find((s) => s.name === selection?.sheet);
      const key = plan.spec.group;
      if (
        source &&
        target &&
        source !== target &&
        (!plan.spec.sheet || plan.spec.sheet === target.name) &&
        (!plan.sheet || plan.sheet === target.name) &&
        selection?.kind === "lookup" &&
        prior
      ) {
        const fields = (prior.params as { fields?: string[] }).fields;
        if (
          key &&
          question.includes(key) &&
          source.keys.includes(key) &&
          target.keys.includes(key) &&
          Array.isArray(fields) &&
          (!fields.length || fields.includes(key)) &&
          target.keys.includes(plan.spec.metric ?? "")
        ) {
          plan = {
            ...plan,
            spec: { ...plan.spec, sheet: target.name },
            link: plan.link ?? { from: key, to: key },
          };
        }
      }
    }
    if (plan?.kind === "clarify" || plan?.kind === "report") return { plan };
    let a: Answer;
    let transportError = false;
    const call = async (task: FileTask, ctx: string) => {
      try {
        return await ask(task, ctx);
      } catch (e) {
        transportError = true;
        throw e;
      }
    };
    try {
      stage("正在本机筛选并计算…");
      if (
        ["query", "lookup"].includes(plan.kind) &&
        plan.scope !== "previous" &&
        !plan.where &&
        !plan.spec?.where &&
        !plan.spec?.filter &&
        payload.exactMatches?.some(
          (hit: { sheet?: string }) =>
            !d.sheets || hit.sheet === plan.spec?.sheet,
        )
      )
        throw Error(
          "问题包含与数据匹配的值，但未指定筛选条件。请用 where 明确条件。",
        );
      a = await runPlan(
        d,
        history,
        plan,
        (ctx) => {
          stage("正在判断候选文本…");
          return call("select", ctx);
        },
        (ctx) => {
          stage("正在核对追问范围…");
          return call("scope", ctx);
        },
      );
      stage("正在检查计算结果…");
      validateResult(d, a);
      chooseChart(a, plan.chart ?? plan.spec?.chart);
    } catch (e) {
      if (
        pass ||
        transportError ||
        !(e instanceof Error) ||
        e.name === "AbortError" ||
        /范围，请说明|无法确定查询范围|没有符合|没有匹配|超过单次/.test(
          e.message,
        )
      )
        throw e;
      feedback = JSON.stringify({
        error: e.message,
        kind: plan?.kind,
        scope: plan?.scope,
        op: plan?.spec?.op,
        metric: plan?.spec?.metric,
      });
      continue;
    }
    a.retries = pass;
    a.verified = true;
    if (plan.kind === "overview") return { plan, a };
    const { stats, facts } = reviewFacts(a);
    if (["unionDistinct", "difference", "intersection"].includes(plan.kind))
      return { a, plan };
    const reviewContext = JSON.stringify({
      kind: plan.kind,
      lastComparison: lastSpecs,
      scope: plan.scope,
      field: plan.spec?.field,
      fields: plan.spec?.fields,
      metrics: a.file?.specs ?? (a.file?.spec ? [a.file.spec] : []),
      where: a.where,
      columns: (
        d.sheets?.find((s) => s.name === plan.spec?.sheet) ?? d
      ).keys.slice(0, 35),
      stats,
      placeholders: Object.keys(facts),
      truncated: a.truncated,
    });
    if (reviewContext.length <= 14000) {
      stage("正在解读统计结果并生成追问…");
      let review: PlanResponse | undefined;
      try {
        review = unwrapModel(await ask("review", reviewContext));
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") throw e;
      }
      if (
        review?.kind === "repair" &&
        typeof review.message === "string" &&
        review.message.trim()
      ) {
        if (pass)
          throw Error("无法核实统计口径：" + review.message.slice(0, 160));
        feedback = review.message;
        continue;
      }
      if (review?.kind === "review") applyReview(a, review, question);
    }
    if (!a.suggestions?.length)
      a.suggestions = prompts(d)
        .filter((s) => s !== question)
        .slice(0, 3);
    return { plan, a };
  }
  throw Error("未能生成有效的分析计划。");
}
