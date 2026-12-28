"""Run from the root after python -m worker.export. Secrets never go into the module."""

import json
import os
from pathlib import Path
import httpx
from backend.app.main import PROMPT, CHAT_PROMPT, FILE_PROMPT, FILE_SELECT_PROMPT, FILE_SCOPE_PROMPT, FILE_REVIEW_PROMPT

root = Path(__file__).parent
account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
url = f"https://api.cloudflare.com/client/v4/accounts/{account}/workers/scripts/datapilot-query"
headers = {"Authorization": "Bearer " + os.environ["CLOUDFLARE_API_TOKEN"]}


def check(response):
    if not response.is_success:
        errors = response.json().get("errors", [])
        print("Cloudflare", response.status_code, [e["code"] for e in errors])
        for e in errors:
            msg = e.get("message", "")[:220]
            if all(
                os.environ[k] not in msg
                for k in (
                    "DEEPSEEK_API_KEY",
                    "CLOUDFLARE_API_TOKEN",
                    "CLOUDFLARE_ACCOUNT_ID",
                )
            ):
                print(msg)
        raise SystemExit(1)


with httpx.Client(headers=headers, timeout=45) as client:
    status = client.get(url + "/settings")
    meta = dict(
        main_module="index.mjs",
        compatibility_date="2025-09-01",
        bindings=[
            dict(name="PLANNER", type="durable_object_namespace", class_name="Planner"),
            dict(
                name="DEEPSEEK_API_KEY",
                type="secret_text",
                text=os.environ["DEEPSEEK_API_KEY"],
            ),
        ],
    )
    if status.status_code == 404:
        meta["migrations"] = {
            "new_tag": "v1",
            "steps": [{"new_sqlite_classes": ["Planner"]}],
        }
    else:
        check(status)
        if not any(
            b.get("class_name") == "Planner"
            for b in status.json()["result"]["bindings"]
        ):
            raise SystemExit("Existing service is not DataPilot")
    modules = {k: (root / k).read_text() for k in ("index.mjs", "query.mjs")}
    modules["generated.mjs"] = (
        "export const prompt="
        + json.dumps(PROMPT)
        + ";export const fileReviewPrompt=" + json.dumps(FILE_REVIEW_PROMPT)
        + ";export const fileScopePrompt=" + json.dumps(FILE_SCOPE_PROMPT)
        + ";export const fileSelectPrompt=" + json.dumps(FILE_SELECT_PROMPT)
        + ";export const filePrompt=" + json.dumps(FILE_PROMPT)
        + ";export const chatPrompt=" + json.dumps(CHAT_PROMPT)
        + ";\nexport const snapshot="
        + json.dumps((root / "data.json").read_text(), ensure_ascii=False)
        + ";"
    )
    files = {k: (k, v, "application/javascript+module") for k, v in modules.items()}
    # Bundle only the public static export, never local env files or reports.
    out = root.parent / "frontend" / "out"
    if "/DataPilot/_next/" not in (out / "index.html").read_text():
        raise SystemExit("Build frontend with NEXT_PUBLIC_PAGES=1 first")
    imports, entries = [], []
    types = {".html": "text/html", ".js": "text/javascript", ".css": "text/css",
             ".json": "application/json", ".txt": "text/plain"}
    for i, path in enumerate(sorted(out.rglob("*"))):
        if not path.is_file() or path.suffix not in types or path.is_symlink():
            continue
        name = f"asset{i}.bin"
        files[name] = (name, path.read_bytes(), "application/octet-stream")
        imports.append(f'import a{i} from "./{name}";')
        asset_url = json.dumps("/DataPilot/" + path.relative_to(out).as_posix())
        entries.append(f'[{asset_url}, [a{i}, "{types[path.suffix]}"]]')
    assets = "\n".join(imports) + "\nexport default new Map([" + ",".join(entries) + "]);"
    files["assets.mjs"] = ("assets.mjs", assets, "application/javascript+module")
    files["metadata"] = (None, json.dumps(meta), "application/json")
    check(client.put(url, files=files))
    check(
        client.post(
            url + "/subdomain", json={"enabled": True, "previews_enabled": False}
        )
    )
    print("Worker published")
