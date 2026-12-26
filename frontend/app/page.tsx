"use client";
import { useState, useRef, useEffect } from "react";
import dynamic from "next/dynamic";
import {
  PanelLeft,
  Plus,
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
import { Answer, presentation, names, cell } from "./model";

const pages = process.env.NEXT_PUBLIC_PAGES === "1";
const worker =
  process.env.NEXT_PUBLIC_WORKER ||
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
type Turn = { q: string; a?: Answer; error?: string; demo?: string };
type Chat = { id: string; title: string; sid?: string; turns: Turn[] };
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
    a.columns.map((k) => names[k] || k),
    ...a.rows.map((r) => a.columns.map((k) => cell(r, k, a))),
  ];
  const csv = content
    .map((row) => row.map((x) => '"' + x.replaceAll('"', '""') + '"').join(","))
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
  const sql = a.sql + "\n\n-- 绑定参数\n" + JSON.stringify(a.params, null, 2);
  const table = mode === "table";
  const tabs = (
    [
      ["chart", "图表", ChartSpline],
      ["table", "数据", Table2],
      ["sql", "SQL", CodeXml],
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
          单位：{a.unit === "分" ? "元" : "笔"}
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
            <table>
              <thead>
                <tr>
                  {a.columns.map((k) => (
                    <th key={k}>{names[k] || k}</th>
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
export default function Page() {
  const [chats, setChats] = useState<Chat[]>([]),
    [active, select] = useState("trend");
  const [draft, edit] = useState(""),
    [busy, loading] = useState(false),
    [open, toggle] = useState(true);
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
  async function send(q: string, demo?: string, retry = false) {
    q = q.trim();
    if (!q || busy) return;
    const id = demo ? crypto.randomUUID() : active,
      base = demo ? undefined : chat;
    const title = demos.find((d) => d[0] === demo)?.[1] || base?.title || q;
    const prev = retry ? turns.slice(0, -1) : base?.turns || [];
    const update = (turn: Turn, sid?: string) =>
      setChats((list) => [
        { id, title, sid: sid || base?.sid, turns: [...prev, turn] },
        ...list.filter(
          (c) => c.id !== id && !(c.turns.length === 1 && c.turns[0]?.demo),
        ),
      ]);
    loading(true);
    switchTo(id);
    update({ q, demo });
    try {
      const url = pages
        ? demo
          ? "/DataPilot/demo/" + demo + ".json"
          : worker + "/api/query"
        : "/api/" + (demo ? "examples/" + demo : "query");
      const previous = [...prev].reverse().find((t) => t.a?.status === "ok")
        ?.a?.plan;
      const pending =
        prev.at(-1)?.a?.status === "clarify" ? prev.at(-1)?.q : undefined;
      const r = await fetch(
        url,
        pages && demo
          ? {}
          : {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: demo
                ? undefined
                : JSON.stringify(
                    pages
                      ? { question: q, previous, pending }
                      : { question: q, session_id: base?.sid },
                  ),
              signal: AbortSignal.timeout(70000),
            },
      );
      const data = await r.json();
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
        error:
          e instanceof Error && e.name === "Error"
            ? e.message
            : "未能获取结果，请确认 API 已启动后重试。",
      });
    } finally {
      loading(false);
    }
  }
  useEffect(() => {
    if (!started.current) {
      started.current = true;
      toggle(innerWidth >= 800);
      void send(demos[0][2], "trend");
    }
  }, []);
  useEffect(() => {
    const node = log.current;
    if (node) node.scrollTop = node.scrollHeight;
  }, [active, chats]);
  const latest = last?.a;
  const suggestions =
    latest?.plan?.analysis === "delta"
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
        <button className="new" disabled={busy} onClick={fresh}>
          <Plus />
          新建分析
        </button>
        <h3>分析示例</h3>
        {demos.map(([id, name, q], i) => {
          const I = icons[i];
          return (
            <button
              key={id}
              className={
                "nav " +
                (turns.length === 1 && last?.demo === id ? "selected" : "")
              }
              disabled={busy}
              onClick={() => send(q, id)}
            >
              <I />
              {name}
            </button>
          );
        })}
        <div className="separator" />
        <h3>最近对话</h3>
        <div className="history">
          {chats
            .filter((c) => c.turns.length > 1 || !c.turns[0]?.demo)
            .map((c) => (
              <div
                key={c.id}
                className={"nav " + (active === c.id ? "selected" : "")}
              >
                <button disabled={busy} onClick={() => switchTo(c.id)}>
                  <MessageSquare />
                  <span>{c.title}</span>
                </button>
                <button
                  disabled={busy}
                  title="移除对话"
                  onClick={() => {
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
            电商演示库
            <small>{pages ? "2025 年快照 · 只读" : "PostgreSQL · 只读"}</small>
          </div>
        </div>
      </aside>
      <div className="workspace">
        <header>
          <button
            className="icon"
            title="展开或收起侧栏"
            onClick={() => toggle(!open)}
          >
            <PanelLeft />
          </button>
          <span className="crumb">数据分析</span>
          <i>/</i>
          <strong>{chat?.title || "新建分析"}</strong>
          <button
            className="icon"
            title="新建分析"
            disabled={busy}
            onClick={fresh}
          >
            <Plus />
          </button>
        </header>
        <div className="log" ref={log}>
          <div className="wrap">
            {!turns.length && (
              <div className="welcome">
                <Mark />
                <h1>想了解哪些数据？</h1>
                <p>试试查询 2025 年的净销售额、支付订单数或客单价。</p>
                {demos.map(([id, , q]) => (
                  <button key={id} onClick={() => send(q, id)}>
                    {q}
                    <ArrowUpRight />
                  </button>
                ))}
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
                        <button onClick={() => send(q, demo, true)}>
                          <RotateCw />
                          重试
                        </button>
                      )}
                    </p>
                  ) : !a ? (
                    <p className="loading">
                      <LoaderCircle />
                      正在分析数据…
                    </p>
                  ) : a.status === "ok" ? (
                    <Result a={a} />
                  ) : (
                    <p>{a.message || "这个范围内没有数据，试试 2025 年。"}</p>
                  )}
                </div>
              </article>
            ))}
          </div>
        </div>
        <footer>
          <div className="wrap">
            {latest?.status === "ok" && (
              <div className="chips">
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
                  turns.length
                    ? "继续追问，或输入新的数据问题…"
                    : "输入你的数据问题…"
                }
                aria-label="数据问题"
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
                <ChartNoAxesCombined />
                DeepSeek <span>Enter 发送</span>
                <button aria-label="发送" disabled={!draft.trim() || busy}>
                  <ArrowUp />
                </button>
              </div>
            </form>
            <div className="notice">
              {pages
                ? "模拟数据 · 全站每日 50 次 · 问题会发送至 DeepSeek，请勿输入隐私信息"
                : "基于模拟电商数据 · AI 生成内容请结合 SQL 核实"}
            </div>
          </div>
        </footer>
      </div>
    </main>
  );
}
