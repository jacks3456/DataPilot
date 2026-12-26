import json
import os

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from backend.app import main
from backend.app.query import Plan, build_query

client = TestClient(main.app)
BASE = dict(metric="net_sales", start="2025-06-01", end="2025-07-01", group_by=["channel"])


def post(question="2025年6月各渠道净销售额是多少？"):
    return client.post("/api/query", json={"question": question})


def mock_model(monkeypatch, decision):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-only")

    def respond(url, **kwargs):
        assert kwargs["json"]["response_format"]["type"] == "json_object"
        return httpx.Response(200, request=httpx.Request("POST", url),
                              json={"choices": [{"message": {"content": json.dumps(decision)}}]})
    monkeypatch.setattr(main.httpx, "post", respond)


@pytest.mark.parametrize("overrides", [
    {"metric": "drop table"}, {"group_by": ["day", "month"]}, {"region": "华东' OR true"},
    {"sql": "delete from raw.orders"}, {"end": "2025-06-01"}, {"end": "2028-01-01"},
    {"channel": "unknown"}, {"group_by": ["region", "region"]}])
def test_invalid(overrides):
    with pytest.raises(ValidationError):
        Plan.model_validate_json(json.dumps({**BASE, **overrides}))


def test_bound_parameters():
    plan = Plan.model_validate_json(json.dumps(dict(BASE, region="华东")))
    sql = build_query(plan).compile()
    assert "华东" not in str(sql) and "华东" in sql.params.values()


@pytest.mark.parametrize("status", ["clarify", "unsupported", "denied"])
def test_no_execution(monkeypatch, status):
    mock_model(monkeypatch, {"status": status})
    monkeypatch.setattr(main, "database", lambda: pytest.fail("unexpected connection"))
    assert post().json()["status"] == status


def test_errors(monkeypatch):
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    assert post().status_code == 503
    assert post(" ").status_code == 422
    mock_model(monkeypatch, {"status": "ok", "plan": dict(BASE, sql="select 1")})
    assert post().status_code == 502


@pytest.mark.skipif(not os.getenv("TEST_DB"), reason="requires demo PostgreSQL")
def test_database(monkeypatch):
    mock_model(monkeypatch, {"status": "ok", "plan": BASE})
    data = post().json()
    assert sum(row["net_sales"] for row in data["rows"]) == 115020339
    mock_model(monkeypatch, {"status": "ok", "plan": dict(
        BASE, start="2025-01-01", end="2026-01-01", group_by=["day", "region"])})
    data = post().json()
    assert data["truncated"] and len(data["rows"]) == 500
    mock_model(monkeypatch, {"status": "ok", "plan": dict(
        BASE, start="2024-01-01", end="2024-02-01", group_by=[])})
    assert post().json()["status"] == "empty"


@pytest.mark.skipif(not os.getenv("TEST_LIVE"), reason="requires DeepSeek and demo PostgreSQL")
def test_live():
    data = post().json()
    assert {r["channel"]: r["net_sales"] for r in data["rows"]} == {
        "直播": 6832768, "门店": 34503476, "搜索": 37045525, "商城": 36638570}
    with main.database().connect() as conn:
        for question, metric, expression, condition in [
            ("2025年5月华东地区支付订单数", "paid_orders", "count(*)",
             "region='华东' and day >= '2025-05-01' and day < '2025-06-01'"),
            ("2025年6月直播渠道客单价", "average_order_value", "round(avg(paid_fen),2)",
             "channel='直播' and day >= '2025-06-01' and day < '2025-07-01'")]:
            expected = conn.exec_driver_sql(
                f"SELECT {expression} FROM analytics.paid_orders WHERE {condition}").scalar_one()
            assert post(question).json()["rows"] == [{metric: float(expected)}]


def test_filter_grounding():
    decision = main.Decision.model_validate_json(json.dumps({"status": "ok", "plan": BASE}))
    fixed = main.ground_filters("直播渠道销售额", decision)
    assert fixed.plan.channel == "直播" and fixed.plan.group_by == []
    assert main.ground_filters("直播和商城销售额", decision).status == "unsupported"
    assert main.ground_filters("不含直播的销售额", decision).status == "unsupported"


def test_stream_reuses_browser_plan(monkeypatch):
    prior = dict(BASE, region="华东")
    mock_model(monkeypatch, {"status":"ok", "plan":prior})
    monkeypatch.setattr(main, "execute", lambda plan,engine: dict(status="ok", plan=plan, rows=[]))
    monkeypatch.setattr(main,"database",lambda: None)
    headers={"Accept":"application/x-ndjson"}
    r=client.post("/api/query",json=dict(question="按渠道", previous=prior),headers=headers)
    events=[json.loads(line) for line in r.text.splitlines()]
    assert events[0]["progress"] and events[1]["progress"]
    assert events[-1]["result"]["plan"]["region"]=="华东"
    assert client.post("/api/query",json=dict(question="继续",previous={"sql":"select 1"}),headers=headers).status_code==422
