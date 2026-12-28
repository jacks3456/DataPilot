import json
import os
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.app import main
from backend.app.query import Plan, Decision
from backend.app.workflow import breakdown, converse, create_graph

BASE = dict(start="2025-06-01", end="2025-07-01", metric="net_sales",
            analysis="delta", group_by=["channel"])
client = TestClient(main.app)


def make(**changes):
    return Plan.model_validate_json(json.dumps({**BASE, **changes}))


@pytest.mark.parametrize("changes", [dict(metric="average_order_value"), dict(group_by=[]),
                                     dict(channel="商城"), dict(end="2025-08-01")])
def test_bad_comparison(changes):
    with pytest.raises(ValidationError):
        make(**changes)


def test_offset():
    plan = make()
    result = breakdown(plan, dict(rows=[
        dict(month=plan.start.replace(month=5), channel="商城", net_sales=10),
        dict(month=plan.start, channel="直播", net_sales=10)], truncated=False))
    assert result["totals"]["delta"] == 0
    assert [r["delta"] for r in result["rows"]] == [-10, 10]
    assert all(r["contribution_pct"] is None for r in result["rows"])


def test_repair_and_isolation():
    calls = []

    def propose(question, previous, pending, feedback):
        calls.append((previous, pending, feedback))
        if question == "销售额":
            return Decision(status="clarify")
        if not feedback:
            make(metric="invalid")
        return Decision(status="ok", plan=make(analysis="query"))

    graph = create_graph(propose, main.ground_filters, lambda plan: dict(status="ok", plan=plan))
    sid = str(uuid4())
    converse(graph, sid, "销售额")
    assert converse(graph, sid, "2025年6月")["retries"] == 1
    assert calls[-1][1] == "销售额" and "metric" in calls[-1][2]
    converse(graph, sid, "按渠道")
    assert calls[-1][0].metric == "net_sales"
    converse(graph, str(uuid4()), "销售额")
    assert calls[-1][0] is None


@pytest.mark.skipif(not os.getenv("TEST_LIVE"), reason="requires model and demo DB")
def test_live_turns():
    def ask(question, sid=None):
        r = client.post("/api/query", json=dict(question=question, session_id=sid))
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["status"] == "ok", data
        print(data.get("summary"), data["plan"])
        return data

    data = ask("2025年6月净销售额比5月为什么下降？按渠道拆解贡献")
    assert data["totals"]["delta"] == -34849395
    assert data["rows"][0]["delta"] == -30815055
    sid = data["session_id"]
    weekly = ask("只看华东，按周展示", sid)
    assert weekly["plan"]["region"] == "华东" and weekly["plan"]["group_by"] == ["week"]
    assert weekly["plan"]["start"] == "2025-06-01"
    more = ask("换成华南", sid)
    assert more["plan"]["region"] == "华南" and more["plan"]["group_by"] == ["week"]


def test_retry_cap():
    calls = []

    def invalid(*args):
        calls.append(1)
        make(group_by=["day"])

    graph = create_graph(invalid, main.ground_filters, lambda _: pytest.fail("executed"))
    with pytest.raises(main.HTTPException) as exc:
        converse(graph, str(uuid4()), "试验")
    assert exc.value.status_code == 502 and len(calls) == 2


@pytest.mark.skipif(not os.getenv("TEST_DB"), reason="requires demo DB")
def test_examples(monkeypatch):
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    for name, count in [("trend", 12), ("channels", 4), ("regions", 4), ("change", 4)]:
        data = client.post("/api/examples/" + name).json()
        assert data["status"] == "ok" and len(data["rows"]) == count
        assert data["session_id"]
    assert data["totals"]["delta"] == -34849395
    assert client.post("/api/examples/unknown").status_code == 404


def test_file_plan_api(monkeypatch):
    from fastapi.testclient import TestClient
    from backend.app import main
    import httpx

    def fake(url, **kwargs):
        messages = kwargs["json"]["messages"]
        task = json.loads(messages[1]["content"])["task"]
        assert task in ("plan", "select", "scope", "review")
        assert messages[0]["content"] == {"review": main.FILE_REVIEW_PROMPT, "scope": main.FILE_SCOPE_PROMPT, "select": main.FILE_SELECT_PROMPT}.get(task, main.FILE_PROMPT)
        assert "json" in messages[0]["content"].lower()
        return httpx.Response(200, request=httpx.Request("POST",url),
            json={"choices":[{"message":{"content":'{"kind":"clarify","message":"哪一列？"}'}}]})
    monkeypatch.setenv("DEEPSEEK_API_KEY","fake")
    monkeypatch.setattr(main.httpx,"post",fake)
    with TestClient(main.app) as client:
        body = {"file_task":"query","context":"{}","question":"哪个最高"}
        assert client.post("/api/file-plan",json=body).json()["kind"] == "clarify"
        assert client.post("/api/file-plan",json={**body,"file_task":"scope"}).json()["kind"] == "clarify"
        assert client.post("/api/file-plan",json={**body,"file_task":"review"}).json()["kind"] == "clarify"
        assert client.post("/api/file-plan",json={**body,"file_task":"select"}).json()["kind"] == "clarify"
        assert client.post("/api/file-plan",json={**body,"file_task":"run"}).status_code == 422
