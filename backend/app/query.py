from datetime import date
from pathlib import Path
from typing import Literal, Optional

import sqlalchemy as sa
import yaml
from pydantic import BaseModel, ConfigDict, Field, model_validator

ROOT = Path(__file__).resolve().parents[2]
CATALOG = yaml.safe_load((ROOT / "catalog/metrics.yaml").read_text(encoding="utf8"))
METRICS = CATALOG["metrics"]
Dimension = Literal["day", "week", "month", "region", "channel"]


class Plan(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)
    metric: Literal["net_sales", "paid_orders", "average_order_value"]
    analysis: Literal["query", "delta"] = "query"
    start: date
    end: date
    group_by: list[Dimension] = Field(max_length=3)
    region: Optional[Literal["华东", "华南", "华北", "西部"]] = None
    channel: Optional[Literal["商城", "搜索", "直播", "门店"]] = None

    @model_validator(mode="after")
    def validate_range(self):
        if not 0 < (self.end - self.start).days <= 366:
            raise ValueError("invalid period")
        if self.analysis == "delta":
            if (self.metric == "average_order_value" or self.start.day != 1 or
                    self.start.year < 2 or self.end.day != 1 or (self.end-self.start).days > 31
                    or self.group_by not in (["channel"], ["region"])
                    or getattr(self, self.group_by[0])):
                raise ValueError("delta requires one full month and one unfiltered dimension")
        groups = set(self.group_by)
        if len(groups) != len(self.group_by) or len(groups & {"day", "week", "month"}) > 1:
            raise ValueError("invalid grouping")
        return self


class Decision(BaseModel):
    model_config = ConfigDict(extra="forbid")
    status: Literal["ok", "clarify", "unsupported", "denied"]
    plan: Optional[Plan] = None

    @model_validator(mode="after")
    def check_status(self):
        if (self.status == "ok") != (self.plan is not None):
            raise ValueError("inconsistent status")
        return self


def build_query(plan: Plan):
    spec = METRICS[plan.metric]
    schema, name = spec["view"].split(".")
    source = sa.table(name, sa.column("day", sa.Date), sa.column("region"),
                      sa.column("channel"), sa.column(spec["column"], sa.Integer),
                      schema=schema)
    c = source.c
    dimensions = {key: c[key] for key in CATALOG["dimensions"]}
    for grain in ("week", "month"):
        dimensions[grain] = sa.cast(
            sa.func.date_trunc(grain, sa.cast(c.day, sa.DateTime)), sa.Date
        ).label(grain)
    groups = [dimensions[key] for key in plan.group_by]
    aggregate = {"avg": sa.func.avg, "sum": sa.func.sum, "count": sa.func.count}
    value = aggregate[spec["aggregate"]](c[spec["column"]])
    if spec["aggregate"] == "avg":
        value = sa.func.round(value, 2)
    stmt = sa.select(*groups, value.label(plan.metric)).where(
        c.day >= plan.start, c.day < plan.end)
    for key in ("channel", "region"):
        if getattr(plan, key):
            stmt = stmt.where(c[key] == getattr(plan, key))
    return stmt.group_by(*groups).having(sa.func.count() > 0).order_by(*groups).limit(501)


def execute(plan, engine):
    stmt = build_query(plan)
    sql = stmt.compile(dialect=engine.dialect)
    with engine.begin() as conn:
        conn.exec_driver_sql("SET TRANSACTION READ ONLY")
        conn.exec_driver_sql("SET LOCAL statement_timeout = '5s'")
        if conn.scalar(sa.text("SELECT current_user")) != "datapilot_reader":
            raise PermissionError
        result = conn.execute(stmt)
        rows = [dict(row) for row in result.mappings()]
    return dict(status="ok" if rows else "empty", plan=plan, sql=str(sql),
                params=sql.params, columns=list(result.keys()), rows=rows[:500],
                truncated=len(rows) > 500, unit=METRICS[plan.metric]["unit"])
