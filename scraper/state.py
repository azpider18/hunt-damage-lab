"""Persistent JSON files with atomic writes."""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any


class JsonStore:
    def __init__(self, path: Path, default: Any = None):
        self.path = Path(path)
        self.data = default if default is not None else {}
        if self.path.exists():
            with self.path.open("r", encoding="utf-8") as fh:
                self.data = json.load(fh)

    def save(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        tmp = self.path.with_suffix(self.path.suffix + ".tmp")
        with tmp.open("w", encoding="utf-8", newline="\n") as fh:
            json.dump(self.data, fh, ensure_ascii=False, indent=2, sort_keys=True)
            fh.write("\n")
        os.replace(tmp, self.path)


def write_json(path: Path, data: Any) -> None:
    store = JsonStore.__new__(JsonStore)
    store.path = Path(path)
    store.data = data
    store.save()
