"use client";
import { useState, useRef, useEffect } from "react";
import dynamic from "next/dynamic";
import {
  PanelLeft,
  Plus,
  Paperclip,
  FileSpreadsheet,
  Square,
  ArrowUp,
  Database,
  ChartSpline,
  Table2,
  CodeXml,
  Download,
  MessageSquare,
  ArrowUpRight,
  MapPin,
  ChartColumn,
  ChartNoAxesCombined,
  GitFork,
  LoaderCircle,
  Copy,
  Check,
  RotateCw,
  Trash2,
  X,
  CalendarDays,
} from "lucide-react";
import { restore, save, remove, erase, type Turn, type Chat } from "./history";
import {
  analyze,
  unionDistinct,
  recoverHeaders,
  loadFile,
  prompts,
  executePlan,
  compareSheets,
  retrieveRows,
  textCandidates,
  selectText,
  fileContext,
  fileReport,
} from "./files";
import { responseData } from "./stream";
import { Answer, presentation, names, cell } from "./model";

const pages = process.env.NEXT_PUBLIC_PAGES === "1";
const worker =
  typeof window !== "undefined" &&
  window.location.hostname === "datapilot.flowradar.cc"
    ? ""
    : process.env.NEXT_PUBLIC_WORKER ||
      "https://datapilot-query.jacks3456-datapilot.workers.dev";
const Chart = dynamic(() => import("./Chart"), {
  ssr: false,
  loading: () => <div className="chart loading">加载图表…</div>,
});
const demos = [
  [
    "trend",
    "年度销售趋势",
    "2025 年每个月的净销售额是多少？帮我看一下整体趋势。",
  ],
  ["channels", "各渠道支付订单", "2025 年各渠道的支付订单数是多少？"],
  ["regions", "地区客单价对比", "对比 2025 年各地区的客单价。"],
  ["change", "销售下滑归因", "2025 年 6 月净销售额为什么下降？按渠道拆解。"],
];
const icons = [ChartSpline, ChartColumn, MapPin, GitFork];
function Mark() {
  return (
    <svg width="32" height="32" viewBox="0 0 32 32" fill="none" aria-hidden>
      <rect width="32" height="32" rx="9" fill="#345FF1" />
      <path d="M6 21 15 7h6l-9 14Z" fill="white" />
      <path d="m13 25 10-16 3 5-7 11Z" fill="#A6E1FF" />
    </svg>
  );
}
function exportData(a: Answer) {
  const content = [
    a.file?.headers || a.columns.map((k) => names[k] || k),
    ...a.rows.map((r) => a.columns.map((k) => cell(r, k, a))),
  ];
  const csv = content
    .map((row) =>
      row
        .map(
          (x) =>
            '"' +
            (a.file && /^[\s]*[=+@-]/.test(x) && !/^-[\d,.]+$/.test(x)
              ? "'" + x
              : x
            ).replaceAll('"', '""') +
            '"',
        )
        .join(","),
    )
    .join("\r\n");
  const link = document.createElement("a");
  link.href = URL.createObjectURL(
    new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8" }),
  );
  link.download = presentation(a).title + ".csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function Result({ a }: { a: Answer }) {
  const [view, set] = useState("chart"),
    [copied, copy] = useState(false);
  const { title, mode, period, summary, delta } = presentation(a);
  const sql = a.file
    ? a.sql
    : a.sql + "\n\n-- 绑定参数\n" + JSON.stringify(a.params, null, 2);
  const table = mode === "table";
  const tabs = (
    [
      ["chart", "图表", ChartSpline],
      ["table", "数据", Table2],
      ["sql", a.file ? "计算方式" : "SQL", CodeXml],
    ] as const
  ).slice(table ? 1 : 0);
  return (
    <>
      {mode !== "number" && <p className="summary">{summary}</p>}
      <section className="card">
        <div className="cardtop">
          <h2>{title}</h2>
          <div className="tabset">
            {tabs.map(([id, name, I]) => (
              <button
                key={id}
                aria-pressed={
                  view === id || (table && view === "chart" && id === "table")
                }
                onClick={() => set(id)}
              >
                <I />
                {name}
              </button>
            ))}
          </div>
          <button
            className="icon"
            title="导出当前数据 CSV"
            onClick={() => exportData(a)}
          >
            <Download />
          </button>
        </div>
        <div className="meta">
          <CalendarDays />
          {period}
          <span />
          {a.file ? "本机计算" : "单位：" + (a.unit === "分" ? "元" : "笔")}
          {delta && " / %"}
        </div>
        {view === "sql" ? (
          <div className="sql">
            <button
              onClick={async () => {
                await navigator.clipboard.writeText(sql);
                copy(true);
                setTimeout(() => copy(false), 1800);
              }}
            >
              {copied ? <Check /> : <Copy />}
              {copied ? "已复制" : "复制"}
            </button>
            <pre>{sql}</pre>
          </div>
        ) : view === "table" || table ? (
          <div className="grid">
            <table className={a.file ? "file-results" : undefined}>
              <thead>
                <tr>
                  {a.columns.map((k, i) => (
                    <th key={k}>{a.file?.headers[i] || names[k] || k}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {a.rows.map((r, i) => (
                  <tr key={i}>
                    {a.columns.map((k) => (
                      <td key={k}>{cell(r, k, a)}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : mode === "number" ? (
          <strong className="kpi">{cell(a.rows[0], a.plan.metric, a)}</strong>
        ) : (
          <Chart answer={a} />
        )}
        {a.truncated && <p>仅展示前 500 行，请缩小查询范围。</p>}
        {a.plan.group_by.includes("week") && (
          <small>
            周一为周起始日，首尾周可能不足 7 天。图中仅显示实际统计日期。
          </small>
        )}
      </section>
      {!!a.retries && <small>查询计划已自动修正 {a.retries} 次</small>}
    </>
  );
}
function printReport(body: string) {
  const win = window.open("", "_blank");
  if (!win) return alert("请允许弹窗后再打印，或使用 TXT 下载。");
  win.opener = null;
  win.document.title = "DataPilot 数据分析报告";
  const page = win.document.createElement("main");
  page.style.cssText =
    "margin:40px auto;max-width:760px;white-space:pre-wrap;overflow-wrap:anywhere;font:15px/1.8 system-ui;color:#173158";
  page.textContent = body;
  win.document.body.append(page);
  win.print();
}
function downloadReport(body: string) {
  const url = URL.createObjectURL(
    new Blob(["\uFEFF", body], { type: "text/plain;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "DataPilot-分析报告.txt";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export default function Page() {
  const [chats, setChats] = useState<Chat[]>([]),
    [active, select] = useState("");
  const [draft, edit] = useState(""),
    [busy, loading] = useState(false),
    [open, toggle] = useState(true);
  const [partial, write] = useState("");
  const [progress, stage] = useState("正在连接…"),
    [notice, warn] = useState(""),
    [ready, init] = useState(false);
  const picker = useRef<HTMLInputElement>(null),
    request = useRef<AbortController | null>(null);
  const storageError = () =>
    warn(
      "无法写入浏览器存储。请检查可用空间或隐私设置，当前数据可能在刷新后丢失。",
    );
  function commit(c: Chat) {
    setChats((list) => [
      c,
      ...list.filter(
        (x) => x.id !== c.id && !(x.turns.length === 1 && x.turns[0]?.demo),
      ),
    ]);
    if (c.turns.length > 1 || !c.turns[0]?.demo)
      void save(c).catch(storageError);
  }
  async function upload(file: File) {
    loading(true);
    warn("");
    stage("正在本机解析文件…");
    try {
      const data = await loadFile(file);
      const id = crypto.randomUUID();
      commit({
        id,
        title: data.name,
        updated: Date.now(),
        file: data,
        turns: [{ q: "文件概览 · " + data.name, a: analyze(data, "文件概览") }],
      });
      switchTo(id);
    } catch (e) {
      if (!(e instanceof DOMException && e.name === "AbortError"))
        warn(e instanceof Error ? e.message : "无法读取文件，请检查格式。");
    } finally {
      loading(false);
    }
  }
  const started = useRef(false),
    input = useRef<HTMLTextAreaElement>(null),
    log = useRef<HTMLDivElement>(null);
  const chat = chats.find((c) => c.id === active);
  const turns = chat?.turns || [],
    last = turns.at(-1);
  function switchTo(id: string) {
    select(id);
    edit("");
    if (innerWidth < 800) toggle(false);
  }
  async function send(
    q: string,
    demo?: string,
    retry = false,
    profile = false,
  ) {
    q = q.trim();
    if (!q || busy || !ready) return;
    write("");
    const id = demo ? crypto.randomUUID() : active,
      base = demo ? undefined : chat;
    const title =
      demos.find((d) => d[0] === demo)?.[1] ||
      (base?.turns.length === 1 && base.turns[0].demo ? q : base?.title) ||
      q;
    const prev = retry ? turns.slice(0, -1) : base?.turns || [];
    const controller = new AbortController();
    request.current = controller;
    const update = (turn: Turn, sid?: string) =>
      commit({
        id,
        title,
        sid: sid || base?.sid,
        turns: [...prev, turn],
        file: base?.file,
        updated: Date.now(),
      });
    loading(true);
    stage(
      base?.file
        ? "正在连接 DeepSeek…"
        : demo
          ? "正在读取演示数据…"
          : "正在连接…",
    );
    switchTo(id);
    setChats((list) => [
      {
        id,
        title,
        file: base?.file,
        updated: Date.now(),
        turns: [...prev, { q, demo }],
      },
      ...list.filter((c) => c.id !== id),
    ]);
    try {
      if (base?.file) {
        const d = base.file;
        const message = (
          status: string,
          body: string,
          suggestions?: string[],
        ) => ({
          ...analyze(d, "概览"),
          status,
          message: body,
          suggestions,
          rows: [],
          file: undefined,
        });
        const report = () =>
          update({ q, a: message("report", fileReport(d, prev)) });
        {
          stage(
            profile
              ? "正在识别字段含义和分析方向…"
              : "正在理解追问并生成计算计划…",
          );
          const requestPlan = async (
            file_task: "profile" | "query" | "select",
            context: string,
          ) => {
            const response = await fetch(
              (pages ? worker : "") + "/api/file-plan",
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  file_task,
                  question: q,
                  context,
                }),
                signal: AbortSignal.any([
                  controller.signal,
                  AbortSignal.timeout(50000),
                ]),
              },
            );
            const data = await response.json();
            if (!response.ok)
              throw Error(
                typeof data.detail === "string"
                  ? data.detail
                  : "无法连接 DeepSeek，请稍后重试。",
              );
            return data;
          };
          const data = await requestPlan(
            profile ? "profile" : "query",
            fileContext(d, prev),
          );
          if (data?.kind === "semantic" && !profile) {
            const { distinct, context, source } = textCandidates(d, data.spec);
            if (
              !confirm(
                "需要判断" +
                  (d.sheets ? "「" + source.name + "」中" : "") +
                  "「" +
                  data.spec.field +
                  "」的文本含义。允许将这一列的 " +
                  distinct.length +
                  " 个不同非空值发送给 DeepSeek 吗？将额外使用一次模型额度。若内容敏感，请取消。",
              )
            ) {
              update({
                q,
                a: message(
                  "clarify",
                  "未发送文本内容。仅凭字段统计无法完成此次判断。",
                ),
              });
              return;
            }
            stage("正在比较文本并核对匹配记录…");
            const selection = await requestPlan("select", context);
            if (
              selection?.kind === "clarify" &&
              typeof selection.message === "string"
            )
              update({ q, ai: true, a: message("clarify", selection.message) });
            else if (selection?.kind === "selection")
              update({
                q,
                ai: true,
                a: selectText(d, data.spec, selection.groups),
              });
            else throw Error("未获得可核对的文本筛选结果，请重试。");
          } else if (data?.kind === "report") report();
          else if (data?.kind === "query" && !profile) {
            const p = data.spec;
            if (!p || typeof p !== "object")
              throw Error("缺少分析计划，请重新提问。");
            update({ q, ai: true, a: executePlan(d, p) });
          } else if (data?.kind === "compare" && !profile) {
            update({ q, ai: true, a: compareSheets(d, data.specs) });
          } else if (data?.kind === "unionDistinct" && !profile) {
            update({ q, ai: true, a: unionDistinct(d, data.specs) });
          } else if (data?.kind === "overview" && !profile) {
            update({
              q,
              ai: true,
              a: analyze(d, data.missing ? "缺失值" : "概览"),
            });
          } else if (data?.kind === "lookup" && !profile) {
            update({ q, ai: true, a: retrieveRows(d, data.spec) });
          } else if (
            (data?.kind === "clarify" ||
              (profile && data?.kind === "profile")) &&
            typeof data.message === "string"
          ) {
            const questions = Array.isArray(data.suggestions)
              ? data.suggestions
                  .filter(
                    (v: unknown) => typeof v === "string" && v.length <= 80,
                  )
                  .slice(0, 3)
              : [];
            update({
              q,
              ai: true,
              a: message(data.kind, data.message, questions),
            });
          } else throw Error("模型没有返回可执行的分析计划，请换个问法。");
        }
        return;
      }
      const url = pages
        ? demo
          ? "/DataPilot/demo/" + demo + ".json"
          : worker + "/api/query"
        : "/api/" + (demo ? "examples/" + demo : "query");
      const previous = [...prev].reverse().find((t) => t.a?.status === "ok")
        ?.a?.plan;
      const pending =
        prev.at(-1)?.a?.status === "clarify" ? prev.at(-1)?.q : undefined;
      const context = prev
        .filter((t) => t.a && !t.a.file)
        .slice(-6)
        .map(({ q, a }) => {
          const answer = a!;
          const text =
            answer.status === "ok"
              ? JSON.stringify({
                  summary: presentation(answer).summary,
                  unit: answer.unit,
                  sample: answer.rows.slice(0, 12),
                  totalRows: answer.rows.length,
                })
              : answer.message;
          return "用户：" + q + "\n助手：" + (text || "").slice(0, 1250);
        })
        .join("\n")
        .slice(-2400);
      const r = await fetch(
        url,
        pages && demo
          ? {}
          : {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Accept: "application/x-ndjson",
              },
              body: demo
                ? undefined
                : JSON.stringify(
                    pages
                      ? { question: q, previous, pending, context }
                      : {
                          question: q,
                          context,
                          session_id: base?.sid,
                          previous,
                          pending,
                        },
                  ),
              signal: AbortSignal.any([
                controller.signal,
                AbortSignal.timeout(70000),
              ]),
            },
      );
      const data = await responseData(r, stage, (delta) =>
        write((text) => text + delta),
      );
      if (!r.ok)
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : "请检查问题格式或服务状态。",
        );
      update({ q, demo, a: data }, data.session_id);
    } catch (e) {
      update({
        q,
        demo,
        error: controller.signal.aborted
          ? "已停止生成。已发出的模型请求可能仍计入额度。"
          : e instanceof Error && e.name === "Error"
            ? e.message
            : e instanceof Error && e.name === "TimeoutError"
              ? "DeepSeek 分析超时，请重试。"
              : e instanceof SyntaxError
                ? "分析服务返回的内容无法解析，请重试。"
                : "未能获取结果，请检查网络连接后重试。",
      });
    } finally {
      request.current = null;
      loading(false);
    }
  }
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      toggle(innerWidth >= 800);
      void restore()
        .then((list) => {
          setChats(
            list.map((c) =>
              c.file ? { ...c, file: recoverHeaders(c.file) } : c,
            ),
          );
          select(crypto.randomUUID());
        })
        .catch(storageError)
        .finally(() => init(true));
    }
  }, []);
  useEffect(() => {
    const node = log.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [active, chats, partial]);
  useEffect(() => {
    if (ready && !busy && innerWidth >= 800) input.current?.focus();
  }, [ready, busy, active]);
  const latest = last?.a;
  const suggestions = chat?.file
    ? latest?.suggestions?.length
      ? latest.suggestions
      : prompts(chat.file)
    : latest?.plan?.analysis === "delta"
      ? ["只看华东，按周展示", "换成按地区归因"]
      : ["按渠道对比", "只看华东地区", "分析 2025 年 6 月销售下滑原因"];
  useEffect(() => {
    const mq = matchMedia("(min-width:800px)");
    const resize = () => toggle(mq.matches);
    mq.addEventListener("change", resize);
    return () => mq.removeEventListener("change", resize);
  }, []);
  const fresh = () => {
    switchTo(crypto.randomUUID());
    input.current?.focus();
  };
  return (
    <main className={open ? "open" : ""}>
      {open && <div className="shade" onClick={() => toggle(false)} />}
      <aside>
        <div className="brand">
          <Mark />
          DataPilot
          <button
            title="关闭侧栏"
            className="mobile icon"
            onClick={() => toggle(false)}
          >
            <X />
          </button>
        </div>
        <button className="new" disabled={busy || !ready} onClick={fresh}>
          <Plus />
          新对话
        </button>
        <button
          className="filebtn"
          disabled={busy || !ready}
          onClick={() => picker.current?.click()}
        >
          <FileSpreadsheet />
          导入数据文件
        </button>
        <h3>离线示例</h3>
        {demos.map(([id, name, q], i) => {
          const I = icons[i];
          return (
            <button
              key={id}
              className={
                "nav " +
                (turns.length === 1 && last?.demo === id ? "selected" : "")
              }
              disabled={busy || !ready}
              onClick={() => send(q, id)}
            >
              <I />
              {name}
            </button>
          );
        })}
        <div className="separator" />
        <h3 className="history-title">
          本机历史{" "}
          <button
            disabled={busy || !chats.length}
            onClick={async () => {
              if (
                confirm(
                  "清空本浏览器内的全部 DataPilot 对话、结果和导入数据？此操作无法撤销。",
                )
              ) {
                try {
                  await erase();
                  setChats([]);
                  fresh();
                } catch {
                  storageError();
                }
              }
            }}
          >
            清空
          </button>
        </h3>
        <div className="history">
          {chats
            .filter((c) => c.turns.length > 1 || !c.turns[0]?.demo)
            .map((c) => (
              <div
                key={c.id}
                className={"nav " + (active === c.id ? "selected" : "")}
              >
                <button
                  disabled={busy || !ready}
                  onClick={() => switchTo(c.id)}
                >
                  {c.file ? <FileSpreadsheet /> : <MessageSquare />}
                  <span title={c.title}>
                    {c.title}
                    <small>
                      {new Date(c.updated).toLocaleString("zh-CN", {
                        month: "numeric",
                        day: "numeric",
                        hour: "2-digit",
                        minute: "2-digit",
                      })}{" "}
                      · {c.turns.length} 条
                    </small>
                  </span>
                </button>
                <button
                  disabled={busy || !ready}
                  title="删除本机记录"
                  onClick={async () => {
                    if (!confirm("删除这段对话和关联的本地数据？")) return;
                    try {
                      await remove(c.id);
                    } catch {
                      storageError();
                      return;
                    }
                    setChats((list) => list.filter((x) => x.id !== c.id));
                    if (c.id === active) fresh();
                  }}
                >
                  <Trash2 />
                </button>
              </div>
            ))}
          {!chats.some((c) => c.turns.length > 1 || !c.turns[0]?.demo) && (
            <small>开始提问后显示在这里</small>
          )}
        </div>
        <div className="source">
          <div>
            <Database />
          </div>
          <div>
            {chat?.file ? "本地文件" : "电商演示库"}
            <small>
              {chat?.file
                ? "仅当前浏览器"
                : pages
                  ? "2025 年快照 · 只读"
                  : "PostgreSQL · 只读"}
            </small>
          </div>
        </div>
      </aside>
      <div className={turns.length ? "workspace" : "workspace empty"}>
        <header>
          <button
            className="icon"
            title="展开或收起侧栏"
            onClick={() => toggle(!open)}
          >
            <PanelLeft />
          </button>
          <span className="crumb">DataPilot</span>
          <i>/</i>
          <strong>{chat?.title || "新对话"}</strong>
          <button
            className="icon"
            title="新对话"
            disabled={busy || !ready}
            onClick={fresh}
          >
            <Plus />
          </button>
        </header>
        <div className="log" ref={log}>
          <div className="wrap">
            {ready && !turns.length && (
              <div className="welcome">
                <Mark />
                <h1>今天想聊点什么？</h1>
                <p>直接提问，或用回形针添加数据文件</p>
              </div>
            )}
            {turns.map(({ q, a, error, demo }, i) => (
              <article key={active + i + q}>
                <div className="bubble">{q}</div>
                <div className="who">
                  <Mark />
                  DataPilot{demo && <span>示例分析</span>}
                </div>
                <div className="answer" aria-live="polite">
                  {error ? (
                    <p className="error">
                      {error}
                      {i === turns.length - 1 && (
                        <button
                          onClick={() =>
                            send(
                              q,
                              demo,
                              true,
                              q === "识别字段含义并推荐分析方向",
                            )
                          }
                        >
                          <RotateCw />
                          重试
                        </button>
                      )}
                    </p>
                  ) : !a && partial ? (
                    <div className="prose typing">{partial}</div>
                  ) : !a ? (
                    <p className="loading">
                      <LoaderCircle />
                      {progress}
                    </p>
                  ) : a.status === "report" ? (
                    <section className="report">
                      <button onClick={() => downloadReport(a.message!)}>
                        <Download />
                        下载报告 · TXT
                      </button>
                      <button onClick={() => printReport(a.message!)}>
                        打印 / 保存 PDF
                      </button>
                      <div className="prose">{a.message}</div>
                    </section>
                  ) : a.status === "ok" ? (
                    <Result a={a} />
                  ) : (
                    <div className="prose">
                      {a.message || "这个范围内没有数据，试试 2025 年。"}
                    </div>
                  )}
                </div>
              </article>
            ))}
          </div>
        </div>
        <footer>
          <input
            type="file"
            hidden
            ref={picker}
            accept=".xlsx,.csv,.tsv,.txt,.json,.jsonl,.ndjson"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void upload(f);
            }}
          />
          <div className="wrap">
            {notice && (
              <button className="error" onClick={() => warn("")}>
                {notice} <X />
              </button>
            )}
            {busy && !request.current && <small>{progress}</small>}
            {!busy && (latest?.status === "ok" || chat?.file) && (
              <div className="chips">
                {chat?.file && (
                  <>
                    <button
                      className="ai-toggle"
                      onClick={() =>
                        send(
                          "识别字段含义并推荐分析方向",
                          undefined,
                          false,
                          true,
                        )
                      }
                    >
                      解读字段
                    </button>
                    <button onClick={() => send("生成分析报告")}>
                      生成分析报告
                    </button>
                  </>
                )}
                {suggestions.map((q) => (
                  <button key={q} onClick={() => send(q)}>
                    <ArrowUpRight />
                    {q}
                  </button>
                ))}
              </div>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void send(draft);
              }}
            >
              <textarea
                ref={input}
                value={draft}
                rows={2}
                maxLength={500}
                onChange={(e) => edit(e.target.value)}
                placeholder={
                  chat?.file
                    ? "直接提问，DeepSeek 会自动查找相关数据"
                    : turns.length
                      ? "继续聊，或问个新问题…"
                      : "给 DataPilot 发消息…"
                }
                aria-label="消息"
                onKeyDown={(e) => {
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing
                  ) {
                    e.preventDefault();
                    void send(draft);
                  }
                }}
              />
              <div className="actions">
                <button
                  type="button"
                  className="attach"
                  title="导入 XLSX、CSV、TSV、TXT、JSON 或 JSONL，最多 5 MB，仅保存在当前浏览器"
                  aria-label="添加数据文件"
                  disabled={!ready || busy}
                  onClick={() => picker.current?.click()}
                >
                  <Paperclip />
                </button>
                <ChartNoAxesCombined />
                DeepSeek <span>Enter 发送</span>
                {busy && request.current ? (
                  <button
                    type="button"
                    aria-label="停止生成"
                    onClick={() => request.current?.abort()}
                  >
                    <Square />
                  </button>
                ) : (
                  <button
                    aria-label="发送"
                    disabled={!ready || !draft.trim() || busy}
                  >
                    <ArrowUp />
                  </button>
                )}
              </div>
            </form>
            {!turns.length && (
              <div className="starters">
                {[
                  "你能帮我做什么？",
                  "怎么分析销售下滑？",
                  "查一下 2025 年各月净销售额",
                ].map((q) => (
                  <button
                    disabled={!ready || busy}
                    key={q}
                    onClick={() => send(q)}
                  >
                    {q}
                  </button>
                ))}
              </div>
            )}
            <div className="notice">
              {chat?.file
                ? "DeepSeek 接收问题、字段统计和近期计划 · 文本内容经确认后发送"
                : pages
                  ? "最近对话会发送给 DeepSeek · 电商数据为模拟数据 · 全站每日 50 次"
                  : "最近对话会发送给 DeepSeek · 请勿输入隐私信息"}
            </div>
          </div>
        </footer>
      </div>
    </main>
  );
}
