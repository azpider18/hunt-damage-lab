"""HTTP client with on-disk cache, conditional GET (ETag/Last-Modified), rate limiting and retries."""
from __future__ import annotations

import gzip
import hashlib
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timezone
from urllib.parse import urlparse

from . import config
from .state import JsonStore


@dataclass
class Response:
    url: str
    status: int            # 200 downloaded, 304 not modified (body served from cache)
    body: bytes
    changed: bool          # content differs from the last cached version
    not_modified: bool


class HttpClient:
    def __init__(self, meta: JsonStore):
        self.meta = meta  # url -> {etag, last_modified, sha256, fetched_at, status}
        self._last_hit: dict[str, float] = {}
        config.CACHE_DIR.mkdir(parents=True, exist_ok=True)
        self.stats = {"requests": 0, "not_modified": 0, "downloaded": 0, "changed": 0}

    def _cache_path(self, url: str):
        return config.CACHE_DIR / (hashlib.sha1(url.encode("utf-8")).hexdigest() + ".bin")

    def cached(self, url: str) -> bytes | None:
        """Last cached body for a URL, without touching the network."""
        p = self._cache_path(url)
        return p.read_bytes() if p.exists() else None

    def _throttle(self, url: str) -> None:
        host = urlparse(url).netloc
        wait = self._last_hit.get(host, 0) + config.MIN_INTERVAL_S - time.monotonic()
        if wait > 0:
            time.sleep(wait)
        self._last_hit[host] = time.monotonic()

    def get(self, url: str, conditional: bool = True) -> Response:
        meta = self.meta.data.get(url, {})
        cache_file = self._cache_path(url)
        headers = {
            "User-Agent": config.USER_AGENT,
            "Accept-Language": "en",
            "Accept-Encoding": "gzip",
        }
        if conditional and cache_file.exists():
            if meta.get("etag"):
                headers["If-None-Match"] = meta["etag"]
            if meta.get("last_modified"):
                headers["If-Modified-Since"] = meta["last_modified"]

        last_err: Exception | None = None
        for attempt in range(1, config.RETRIES + 1):
            self._throttle(url)
            self.stats["requests"] += 1
            try:
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, timeout=config.TIMEOUT_S) as r:
                    raw = r.read()
                    if (r.headers.get("Content-Encoding") or "").lower() == "gzip":
                        raw = gzip.decompress(raw)
                    return self._store(url, r.status, raw, r.headers.get("ETag"), r.headers.get("Last-Modified"))
            except urllib.error.HTTPError as e:
                e.close()  # avoids ResourceWarning (Python 3.14)
                if e.code == 304:
                    self.stats["not_modified"] += 1
                    meta["checked_at"] = _now()
                    self.meta.data[url] = meta
                    return Response(url, 304, cache_file.read_bytes(), False, True)
                if e.code in (429, 500, 502, 503, 504) and attempt < config.RETRIES:
                    last_err = e
                    time.sleep(2 ** attempt)
                    continue
                raise
            except (urllib.error.URLError, TimeoutError) as e:
                last_err = e
                if attempt < config.RETRIES:
                    time.sleep(2 ** attempt)
                    continue
                raise
        raise RuntimeError(f"GET failed {url}: {last_err}")

    def _store(self, url, status, raw, etag, last_modified) -> Response:
        sha = hashlib.sha256(raw).hexdigest()
        prev = self.meta.data.get(url, {})
        changed = sha != prev.get("sha256")
        self._cache_path(url).write_bytes(raw)
        self.meta.data[url] = {
            "etag": etag,
            "last_modified": last_modified,
            "sha256": sha,
            "fetched_at": _now(),
            "checked_at": _now(),
            "status": status,
        }
        self.stats["downloaded"] += 1
        self.stats["changed"] += int(changed)
        return Response(url, status, raw, changed, False)


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
