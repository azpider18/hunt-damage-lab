"""Decoder for the 'devalue' format SvelteKit uses in __data.json.

Each node is a flat array: index 0 is the root, and objects/arrays hold
indices pointing at other positions of the same array.
"""
from __future__ import annotations

import math
from typing import Any

UNDEFINED, HOLE, NAN, POS_INF, NEG_INF, NEG_ZERO = -1, -2, -3, -4, -5, -6
_SPECIAL = {UNDEFINED: None, HOLE: None, NAN: math.nan, POS_INF: math.inf, NEG_INF: -math.inf, NEG_ZERO: -0.0}


def unflatten(values: list) -> Any:
    if isinstance(values, int):
        return _SPECIAL.get(values)
    memo: dict[int, Any] = {}

    def hydrate(i: int) -> Any:
        if i in _SPECIAL:
            return _SPECIAL[i]
        if i in memo:
            return memo[i]
        v = values[i]
        if v is None or isinstance(v, (str, int, float, bool)):
            memo[i] = v
            return v
        if isinstance(v, list):
            if v and isinstance(v[0], str):  # typed value: ["Date", iso], ["Set", ...], ["Map", ...]
                kind = v[0]
                if kind == "Date":
                    memo[i] = v[1]
                elif kind == "Set":
                    out: list = []
                    memo[i] = out
                    out.extend(hydrate(x) for x in v[1:])
                elif kind == "Map":
                    m: dict = {}
                    memo[i] = m
                    for k, val in zip(v[1::2], v[2::2]):
                        m[hydrate(k)] = hydrate(val)
                else:
                    memo[i] = {"__type": kind, "raw": v[1:]}
                return memo[i]
            arr: list = []
            memo[i] = arr
            arr.extend(None if x == HOLE else hydrate(x) for x in v)
            return arr
        if isinstance(v, dict):
            obj: dict = {}
            memo[i] = obj
            for k, idx in v.items():
                obj[k] = hydrate(idx)
            return obj
        raise ValueError(f"unexpected devalue value at {i}: {v!r}")

    return hydrate(0)
