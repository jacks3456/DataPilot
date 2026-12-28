import assets from "./assets.mjs";
import { DurableObject } from "cloudflare:workers";
import { valid, initLimits, reserve, execute, readChat } from "./query.mjs";
import { prompt, chatPrompt, filePrompt, fileSelectPrompt, fileScopePrompt, fileReviewPrompt, snapshot } from "./generated.mjs";

const headers = {
  "access-control-allow-origin": "https://jacks3456.github.io",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers": "content-type",
  "access-control-expose-headers": "x-analysis-turn",
  "cache-control": "no-store",
};
const reply = (body, status = 200) => Response.json(body, { status, headers });
export class Planner extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = ctx.storage.sql;
    initLimits(this.db);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS quota(day TEXT PRIMARY KEY,n INTEGER NOT NULL)",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS daily(day TEXT,channel TEXT,region TEXT,net INTEGER,gross INTEGER,orders INTEGER)",
    );
    if (![...this.db.exec("SELECT 1 FROM daily LIMIT 1")].length) {
      this.db.exec(
        "INSERT INTO daily SELECT value->>0,value->>1,value->>2,value->>3,value->>4,value->>5 FROM json_each(?)",
        snapshot,
      );
    }
  }
  async fetch(req) {
    if (new URL(req.url).pathname === "/health") {
      const total = execute(this.db, {
        metric: "net_sales",
        start: "2025-01-01",
        end: "2026-01-01",
        group_by: [],
      });
      return reply({ ready: total.rows[0].net_sales === 1727055078 });
    }
    const { question, previous, pending, context, file_task, turn } =
      await req.json();
    const file = new URL(req.url).pathname === "/api/file-plan";
    if (
      file &&
      (!["profile", "query", "select", "scope", "review"].includes(file_task) || typeof context !== "string")
    )
      return reply({ detail: "文件分析参数无效" }, 400);
    if (
      typeof question !== "string" ||
      (context !== undefined &&
        (typeof context !== "string" ||
          context.length > (file ? 14000 : 2400))) ||
      !question.trim() ||
      question.length > 500 ||
      (previous && !valid(previous)) ||
      (pending != null && (typeof pending !== "string" || pending.length > 500))
    )
      return reply({ detail: "输入无效" }, 400);
    if (!this.env.DEEPSEEK_API_KEY)
      return reply({ detail: "模型尚未配置" }, 503);
    const ip = req.headers.get("cf-connecting-ip");
    if (!ip || (turn != null && (!file || typeof turn !== "string" || turn.length !== 36)))
      return reply({detail:"请求来源或分析标识无效"},400);
    const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value)))).join(".");
    const [client,q] = await Promise.all([digest(ip),digest(question)]);
    const slot = this.ctx.storage.transactionSync(() =>
      reserve(this.db,Date.now(),client,q,file ? file_task : undefined,turn));
    if (slot.error === "turn") return reply({detail:"本次分析已过期或达到调用上限，请重新提问。"},409);
    if (slot.error) return reply({detail:(slot.error==="ip" ?
      "当前 IP 今日已用完 100 次提问额度" : "全站今日已用完 2,000 次模型调用额度") +
      "，北京时间零点重置。仍可查看四个离线示例。"},429);
    if (file) {
      const response = await this.answer(question,undefined,undefined,undefined,context,undefined,file_task);
      if(response.ok && slot.token) response.headers.set("x-analysis-turn",slot.token);
      return response;
    }
    if (req.headers.get("accept")?.includes("application/x-ndjson")) {
      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        start: async (controller) => {
          const send = (event) =>
            controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
          try {
            send({ progress: "正在思考…" });
            const response = await this.answer(
              question,
              previous,
              pending,
              (message) => send({ progress: message }),
              context,
              send,
            );
            const data = await response.json();
            send(response.ok ? { result: data } : { detail: data.detail });
            controller.close();
          } catch (error) {
            controller.error(error);
          }
        },
      });
      return new Response(stream, {
        headers: {
          ...headers,
          "content-type": "application/x-ndjson; charset=utf-8",
        },
      });
    }
    return this.answer(question, previous, pending);
  }
  async answer(
    question,
    previous,
    pending,
    progress = () => {},
    context,
    send,
    task,
  ) {
    const chat = !task && context !== undefined;
    let stage = "connection";
    try {
      const response = await fetch(
        "https://api.deepseek.com/chat/completions",
        {
          method: "POST",
          redirect: "manual",
          headers: {
            Authorization: "Bearer " + this.env.DEEPSEEK_API_KEY,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            model: "deepseek-flash",
            thinking: { type: "disabled" },
            ...(chat
              ? { stream: true }
              : { response_format: { type: "json_object" } }),
            temperature: 0,
            max_tokens: task ? 1000 : chat ? 1200 : 400,
            messages: [
              {
                role: "system",
                content: task
                  ? (task === "review" ? fileReviewPrompt : task === "scope" ? fileScopePrompt : task === "select" ? fileSelectPrompt : filePrompt)
                  : chat
                    ? chatPrompt
                    : prompt +
                      "演示数据仅支持2025年。无年份的月份默认为2025年。",
              },
              {
                role: "user",
                content: JSON.stringify({
                  task: task === "query" ? "plan" : task,
                  question,
                  previous,
                  pending,
                  context,
                }),
              },
            ],
          }),
          signal: AbortSignal.timeout(40000),
        },
      );
      if (!response.ok)
        return reply(
          { detail: "模型服务响应异常", code: response.status },
          502,
        );
      stage = "plan";
      const content = chat
        ? await readChat(response.body, send)
        : (await response.json()).choices[0].message.content;
      if (chat && !content.startsWith("{"))
        return reply({ status: "chat", message: content.replace(/^!/, "") });
      if (task) return reply(JSON.parse(content));
      const { status, plan } = JSON.parse(content);
      if (status !== "ok" || !valid(plan))
        return reply({
          status: "clarify",
          message:
            "仅支持 2025 年的净销售额、支付订单数和客单价查询。请明确时间和指标。",
        });
      stage = "data";
      progress(
        plan.analysis === "delta" ? "正在核对两期差额…" : "正在汇总查询结果…",
      );
      return reply(execute(this.db, plan));
    } catch (e) {
      return reply(
        { stage, kind: e.name, detail: "模型服务暂时不可用，请稍后重试。" },
        502,
      );
    }
  }
}
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.hostname === "datapilot.flowradar.cc" && url.pathname === "/"
      ? "/DataPilot/"
      : url.pathname;
    if (req.method === "GET" || req.method === "HEAD") {
      if (path === "/" || path === "/DataPilot")
        return Response.redirect(new URL("/DataPilot/", url), 302);
      const asset = assets.get(path.endsWith("/") ? path + "index.html" : path);
      if (asset)
        return new Response(req.method === "HEAD" ? null : asset[0], {
          headers: {
            "content-type": asset[1] + "; charset=utf-8",
            "x-content-type-options": "nosniff",
            "cache-control": path.startsWith("/DataPilot/_next/static/")
              ? "public, max-age=31536000, immutable"
              : "no-cache",
          },
        });
    }
    if (req.method === "OPTIONS") return new Response(null, { headers });
    if (path !== "/health" || req.method !== "GET") {
      if (
        !["/api/query", "/api/file-plan"].includes(path) ||
        req.method !== "POST" ||
        ![url.origin, headers["access-control-allow-origin"]].includes(
          req.headers.get("origin"),
        )
      )
        return reply({}, 403);
      if (
        Number(req.headers.get("content-length") || Infinity) >
        (path === "/api/file-plan" ? 65536 : 16384)
      )
        return reply({}, 413);
      try {
        await req.clone().json();
      } catch {
        return reply({}, 400);
      }
    }
    return env.PLANNER.get(env.PLANNER.idFromName("global-v1")).fetch(req);
  },
};
