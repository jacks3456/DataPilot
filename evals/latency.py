"""Measure the example endpoint without calling a model."""

from time import perf_counter
from statistics import median
from fastapi.testclient import TestClient
from backend.app import main

with TestClient(main.app) as c:
    data = {}
    ids = set()
    for cold in (True, False):
        samples = []
        for _ in range(10):
            for key in ["trend", "regions", "channels", "change"]:
                if cold:
                    main.example_rows.cache_clear()
                start = perf_counter()
                r = c.post("/api/examples/" + key)
                samples.append((perf_counter() - start) * 1000)
                r.raise_for_status()
                d = r.json()
                assert d["session_id"] not in ids
                ids.add(d["session_id"])
                assert d["status"] == "ok" and d["rows"] == data.setdefault(
                    key, d["rows"]
                )
        print(
            "cold" if cold else "warm",
            "p50",
            round(median(samples), 2),
            "p95",
            round(sorted(samples)[37], 2),
            "ms",
        )
