r"""Reads the source's JS modules shaped like `export default JSON.parse(`...`);`.

The payload is a JS template literal: its escapes must be "cooked"
(\\ -> \, \` -> `, \$ -> $, \n, \uXXXX, ...) before json.loads.
Verified against the browser's import() (identical result).
"""
from __future__ import annotations

import json
import re
from typing import Any

_MODULE_RE = re.compile(r"^\s*export\s+default\s+JSON\.parse\(`(?P<body>[\s\S]*)`\);?\s*$")
_SIMPLE = {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f", "v": "\v", "0": "\0"}


def cook_template_literal(s: str) -> str:
    out: list[str] = []
    i, n = 0, len(s)
    while i < n:
        c = s[i]
        if c != "\\":
            out.append(c)
            i += 1
            continue
        i += 1
        if i >= n:
            break
        e = s[i]
        if e in _SIMPLE:
            out.append(_SIMPLE[e])
            i += 1
        elif e == "u":
            if i + 1 < n and s[i + 1] == "{":
                j = s.index("}", i)
                out.append(chr(int(s[i + 2:j], 16)))
                i = j + 1
            else:
                out.append(chr(int(s[i + 1:i + 5], 16)))
                i += 5
        elif e == "x":
            out.append(chr(int(s[i + 1:i + 3], 16)))
            i += 3
        elif e == "\n":  # line continuation
            i += 1
        else:  # \\  \`  \$  \"  \'  etc.
            out.append(e)
            i += 1
    return "".join(out)


def parse_json_module(src: str) -> Any:
    m = _MODULE_RE.match(src)
    if not m:
        raise ValueError("module is not shaped like export default JSON.parse(`...`)")
    return json.loads(cook_template_literal(m.group("body")))
