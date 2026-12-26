"""Export only the fixed synthetic fixture, never arbitrary database rows."""

import json
from pathlib import Path
from backend.app.main import database

with database().connect() as conn:
    rows = conn.exec_driver_sql(
        """
    with sales as (
      select day, channel, region, sum(amount_fen) net
      from analytics.sales_events group by 1,2,3
    ), paid as (
      select day, channel, region, sum(paid_fen) gross, count(*) orders
      from analytics.paid_orders group by 1,2,3
    )
    select to_char(day,'YYYY-MM-DD'),channel,region,net,coalesce(gross,0),coalesce(orders,0)
    from sales left join paid using(day,channel,region)
    where day >= '2025-01-01' and day < '2026-01-01'
    order by day, channel, region
    """
    ).all()
    assert sum(r[3] for r in rows) == 1727055078
    assert sum(r[3] for r in rows if r[0].startswith("2025-06")) == 115020339
    assert all(
        r[1] in ("直播", "搜索", "商城", "门店")
        and r[2] in ("华东", "华南", "华北", "西部")
        for r in rows
    )
    Path(__file__).with_name("data.json").write_text(
        json.dumps([list(r) for r in rows], ensure_ascii=False, separators=(",", ":"))
    )
