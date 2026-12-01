"""Keeps the live data in a GitHub Gist, so the site reads fresh data without being redeployed.

The gist holds two kinds of files (a gist is flat, so the folder goes into the name):
  weapons.json, world.json, constants.json, meta.json   -> what the site loads (copies of web/data/)
  baseline--<name>.json                                 -> data/current/<name>.json, the incremental baseline
  changelog.json                                        -> data/changelog.json

Usage (env GIST_ID and GIST_TOKEN, a token with the "gist" scope):
    python -m scraper.gist pull   # gist -> data/current/ + data/changelog.json (before the scraper)
    python -m scraper.gist push   # web/data/ + baseline + changelog -> gist, only the files that changed
Without GIST_ID / GIST_TOKEN both commands do nothing (local runs keep working as before).
"""
from __future__ import annotations

import json
import os
import sys
import urllib.error
import urllib.request

from . import config

API = "https://api.github.com/gists/"
SITE_FILES = ("weapons.json", "world.json", "constants.json", "meta.json")
BASELINE_FILES = ("weapons.json", "world.json", "constants.json", "world_extra.json")
BASELINE_PREFIX = "baseline--"


def _env() -> tuple[str, str] | None:
    gist_id, token = os.environ.get("GIST_ID", "").strip(), os.environ.get("GIST_TOKEN", "").strip()
    return (gist_id, token) if gist_id and token else None


def _request(method: str, url: str, token: str, body: dict | None = None) -> dict:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={
        "Authorization": f"Bearer {token}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": config.USER_AGENT,
        **({"Content-Type": "application/json"} if data else {}),
    })
    with urllib.request.urlopen(req, timeout=config.TIMEOUT_S) as r:
        return json.loads(r.read().decode("utf-8"))


def _contents(gist: dict, token: str) -> dict[str, str]:
    """{file name: text}. Files over ~1 MB come truncated in the API answer: read their raw URL."""
    out = {}
    for name, f in (gist.get("files") or {}).items():
        text = f.get("content")
        if f.get("truncated") or text is None:
            req = urllib.request.Request(f["raw_url"], headers={"Authorization": f"Bearer {token}", "User-Agent": config.USER_AGENT})
            with urllib.request.urlopen(req, timeout=config.TIMEOUT_S) as r:
                text = r.read().decode("utf-8")
        out[name] = text
    return out


def _local_files() -> dict[str, str]:
    """Files to publish, read from disk: {gist file name: text}."""
    files = {}
    for name in SITE_FILES:
        p = config.WEB_DATA_DIR / name
        if p.exists():
            files[name] = p.read_text(encoding="utf-8")
    for name in BASELINE_FILES:
        p = config.DATA_DIR / "current" / name
        if p.exists():
            files[BASELINE_PREFIX + name] = p.read_text(encoding="utf-8")
    p = config.DATA_DIR / "changelog.json"
    if p.exists():
        files["changelog.json"] = p.read_text(encoding="utf-8")
    return files


def pull(log=print) -> int:
    env = _env()
    if not env:
        log("[gist] GIST_ID / GIST_TOKEN not set: skipped")
        return 0
    gist_id, token = env
    remote = _contents(_request("GET", API + gist_id, token), token)
    written = 0
    for name, text in remote.items():
        if name.startswith(BASELINE_PREFIX) and name[len(BASELINE_PREFIX):] in BASELINE_FILES:
            dest = config.DATA_DIR / "current" / name[len(BASELINE_PREFIX):]
        elif name == "changelog.json":
            dest = config.DATA_DIR / "changelog.json"
        else:
            continue
        json.loads(text)  # never write a broken baseline
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(text, encoding="utf-8", newline="\n")
        written += 1
    log(f"[gist] pulled {written} baseline file(s)" if written else "[gist] empty gist: the scraper starts from scratch")
    return written


def push(log=print) -> list[str]:
    env = _env()
    if not env:
        log("[gist] GIST_ID / GIST_TOKEN not set: skipped")
        return []
    gist_id, token = env
    remote = _contents(_request("GET", API + gist_id, token), token)
    changed = {name: text for name, text in _local_files().items() if remote.get(name) != text}
    if not changed:
        log("[gist] up to date")
        return []
    _request("PATCH", API + gist_id, token, {"files": {name: {"content": text} for name, text in changed.items()}})
    log(f"[gist] updated: {', '.join(sorted(changed))}")
    return sorted(changed)


def main(argv: list[str] | None = None) -> int:
    argv = sys.argv[1:] if argv is None else argv
    cmd = argv[0] if argv else ""
    if cmd not in ("pull", "push"):
        print(__doc__)
        return 2
    try:
        pull() if cmd == "pull" else push()
    except urllib.error.HTTPError as e:
        e.close()
        print(f"[gist] {cmd} failed: HTTP {e.code} (check GIST_ID and that GIST_TOKEN has the gist scope)")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
