from datetime import timedelta
from threading import Lock
from typing import Optional

from cachetools import TTLCache
from fastapi import HTTPException
from langgraph.graph import END, START, StateGraph
from pydantic import ValidationError
from typing_extensions import TypedDict

from .query import Decision, Plan


class Turn(TypedDict, total=False):
    question: str
    previous: Optional[Plan]
    pending: str
    attempts: int
    feedback: str
    decision: Decision
    result: dict


def comparison(plan):
    previous = (plan.start - timedelta(days=1)).replace(day=1)
    return Plan(**{**plan.model_dump(), "start": previous,
                   "group_by": ["month", *plan.group_by], "analysis": "query"})


def breakdown(plan, result):
    dimension = plan.group_by[0]
    prior = comparison(plan).start
    periods = {prior: {}, plan.start: {}}
    for row in result["rows"]:
        periods[row["month"]][row[dimension]] = row[plan.metric]
    before, after = periods.values()
    if result["truncated"] or not before or not after:
        return dict(status="empty", message="两个月均需有完整记录，无法计算环比。",
                    plan=plan, rows=[], sql=result["sql"], params=result["params"])
    base, current = sum(before.values()), sum(after.values())
    change = current - base
    rows = []
    for key in sorted(before.keys() | after.keys()):
        old, new = before.get(key, 0), after.get(key, 0)
        delta = new - old
        rows.append({dimension: key, "previous": old, "current": new, "delta": delta,
                     "contribution_pct": round(100 * delta / change, 2) if change else None})
    rows.sort(key=lambda r: r["delta"], reverse=change > 0)
    if sum(r["delta"] for r in rows) != change:
        raise HTTPException(500, "差额对账失败")
    label = "净销售额" if plan.metric == "net_sales" else "支付订单数"

    def fmt(n):
        return f"{abs(n)/100:,.2f} 元" if plan.metric == "net_sales" else f"{abs(n):,} 笔"

    summary = f"{plan.start.year}年{plan.start.month}月{label}与上月持平。"
    if change:
        verb = "增加" if change > 0 else "减少"
        top = rows[0]
        summary = (f"{plan.start.year}年{plan.start.month}月{label}比上月{verb} {fmt(change)}，"
                   f"其中{top[dimension]}{verb} {fmt(top['delta'])}，"
                   f"占净变化的 {top['contribution_pct']}%。")
    return {**result, "plan": plan, "rows": rows, "columns": list(rows[0]),
            "previous_start": prior, "summary": summary,
            "totals": dict(previous=base, current=current, delta=change,
                           growth_pct=round(change*100/base, 2) if base > 0 else None)}


def create_graph(propose, ground, run):
    def plan_turn(state):
        try:
            decision = propose(state["question"], state["previous"], state["pending"],
                               state.get("feedback", ""))
        except ValidationError as exc:
            if state["attempts"]:
                raise HTTPException(502, "修正后查询计划仍未通过校验") from None
            known = set(Plan.model_fields) | {"status", "plan"}
            errors = [",".join(k for k in e["loc"] if k in known) + " " + e["type"]
                      for e in exc.errors(include_input=False)[:4]]
            return {"feedback": "请重新生成合法计划。错误字段及类型 " + ", ".join(errors)}
        checked = ground(state["question"], decision, state["previous"])
        return {"decision": checked, "feedback": ""}

    def route(state):
        if state["feedback"]:
            return "repair"
        plan = state["decision"].plan
        if not plan:
            return "stop"
        return "attribute" if plan.analysis == "delta" else "lookup"

    def stop(state):
        status = state["decision"].status
        messages = {"clarify": "请补充指标或明确的年月范围。", "denied": "仅允许只读聚合。",
                    "unsupported": "支持单指标查询及净销售额、支付订单数的相邻自然月贡献拆解。"}
        return {"result": dict(status=status, message=messages[status])}

    def attribute(state):
        plan = state["decision"].plan
        return {"result": breakdown(plan, run(comparison(plan)))}

    graph = StateGraph(Turn)
    graph.add_node("planner", plan_turn)
    graph.add_node("repair", lambda s: {"attempts": s["attempts"] + 1})
    graph.add_node("stop", stop)
    graph.add_node("attribute", attribute)
    graph.add_node("lookup", lambda s: {"result": run(s["decision"].plan)})
    graph.add_edge(START, "planner")
    graph.add_conditional_edges("planner", route, {k: k for k in ("repair", "lookup", "attribute", "stop")})
    graph.add_edge("repair", "planner")
    for node in ("stop", "lookup", "attribute"):
        graph.add_edge(node, END)
    return graph.compile()


_sessions = TTLCache(maxsize=512, ttl=1800)
_guard = Lock()
_locks = [Lock() for _ in range(64)]


def converse(graph, sid, question):
    with _locks[hash(sid) % len(_locks)]:
        with _guard:
            previous, pending = _sessions.get(sid, (None, ""))
        state = graph.invoke(dict(question=question, previous=previous, pending=pending, attempts=0))
        result = state["result"]
        if result["status"] == "ok":
            previous = result["plan"]
        pending = question if result["status"] == "clarify" else ""
        with _guard:
            _sessions[sid] = previous, pending
        return dict(result, session_id=sid, retries=state["attempts"])


def start_example(sid, plan, run):
    """Seed an ordinary follow-up session without a model call."""
    result = breakdown(plan, run(comparison(plan))) if plan.analysis == "delta" else run(plan)
    if result["status"] == "ok":
        with _guard:
            _sessions[sid] = plan, ""
    return dict(result, session_id=sid, retries=0)
