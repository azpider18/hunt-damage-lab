"""Hashing and diffing of normalized records. Keys starting with '_' are metadata and ignored."""
from __future__ import annotations

import hashlib
import json
from typing import Any


def opaque_id(source_path: str) -> str:
    """Stable, non-readable stand-in for a path on the upstream site (never published as the path itself)."""
    return hashlib.sha256(source_path.encode("utf-8")).hexdigest()[:12]


def _content(rec: dict) -> dict:
    return {k: v for k, v in rec.items() if not k.startswith("_")}


def record_hash(rec: dict) -> str:
    blob = json.dumps(_content(rec), sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hashlib.sha256(blob.encode("utf-8")).hexdigest()


def _flatten(obj: Any, prefix: str = "") -> dict[str, Any]:
    if isinstance(obj, dict):
        out: dict[str, Any] = {}
        for k, v in obj.items():
            out.update(_flatten(v, f"{prefix}.{k}" if prefix else str(k)))
        return out
    return {prefix: obj}  # lists are compared as a whole (e.g. falloffCurve)


def diff_records(old: dict, new: dict) -> list[dict]:
    a, b = _flatten(_content(old)), _flatten(_content(new))
    changes = []
    for key in sorted(set(a) | set(b)):
        if a.get(key) != b.get(key):
            changes.append({"field": key, "old": a.get(key), "new": b.get(key)})
    return changes
