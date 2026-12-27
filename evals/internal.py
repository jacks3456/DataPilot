"""Read-only daily evaluation of the deployed synthetic data, without any model calls."""
import json
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path
from statistics import median
from time import perf_counter

import httpx
import psycopg


def evaluate():
    with psycopg.connect(host="127.0.0.1", dbname="datapilot", user="datapilot_reader",
                         password=os.environ["READER_PASSWORD"], connect_timeout=5) as db:
        db.execute("SET TRANSACTION READ ONLY")
        monthly = db.execute("""
            SELECT to_char(day, 'YYYY-MM'), sum(amount_fen)
            FROM analytics.sales_events WHERE day >= '2025-01-01' AND day < '2026-01-01'
            GROUP BY 1 ORDER BY 1
        """).fetchall()
        if len(monthly) != 12 or sum(v for _, v in monthly) != 1727055078:
            raise ValueError("Annual total mismatch")
    samples = []
    sessions = set()
    with httpx.Client(base_url="http://127.0.0.1:8090", trust_env=False, timeout=15) as client:
        for name in ("trend", "channels", "regions", "change"):
            expected = json.loads(Path(f"frontend/public/demo/{name}.json").read_text())
            for _ in range(5):
                start = perf_counter()
                result = client.post("/api/examples/" + name).raise_for_status().json()
                samples.append((perf_counter() - start) * 1000)
                if any(result.get(k) != expected.get(k) for k in ("status", "rows", "unit", "totals")):
                    raise ValueError(name + " mismatch")
                if result["session_id"] in sessions:
                    raise ValueError("Duplicate session")
                sessions.add(result["session_id"])
    return dict(monthly_net_fen=dict(monthly), requests=len(samples),
                p50_ms=round(median(samples), 2), p95_ms=round(sorted(samples)[18], 2))


def main():
    folder = Path(os.environ["STATE_DIRECTORY"])
    now = datetime.now(timezone(timedelta(hours=8)))
    report = {"started": now.isoformat(), "ok": False}
    try:
        report.update(evaluate(), ok=True)
    except Exception as exc:
        report["error"] = type(exc).__name__
        raise
    finally:
        data = json.dumps(report, indent=2)
        for name in ("latest", now.date().isoformat()):
            tmp = folder / (name + ".tmp")
            tmp.write_text(data)
            tmp.replace(folder / (name + ".json"))
        for old in sorted(folder.glob("20??-??-??.json"))[:-30]:
            old.unlink()
        print(data)


if __name__ == "__main__":
    main()
