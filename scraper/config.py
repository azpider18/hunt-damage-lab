"""Central configuration. Every value can be overridden with HSW_* environment variables."""
from __future__ import annotations

import os
from pathlib import Path

ROOT = Path(os.environ.get("HSW_ROOT", Path(__file__).resolve().parent.parent))
STATE_DIR = ROOT / "state"              # incremental state (not committed)
CACHE_DIR = ROOT / "cache" / "http"     # raw HTTP bodies (not committed)
DATA_DIR = ROOT / "data"                # publishable output (committed)
WEB_DATA_DIR = ROOT / "web" / "data"    # data consumed by the front end (committed)
WEB_IMG_DIR = ROOT / "web" / "img" / "weapons"  # weapon pictures (committed)

USER_AGENT = os.environ.get(
    "HSW_USER_AGENT",
    "HuntShowdownWeb-ETL/0.1 (fan project; contact: fill in)",
)
SOURCE_URL = os.environ.get("HSW_SOURCE_URL", "").rstrip("/")  # upstream URLs come from the environment (secrets)
# secondary source; empty string disables it
SECONDARY_URL = os.environ.get("HSW_SECONDARY_URL", "").rstrip("/")

MIN_INTERVAL_S = float(os.environ.get("HSW_MIN_INTERVAL", "1.0"))  # between requests to the same host
TIMEOUT_S = float(os.environ.get("HSW_TIMEOUT", "30"))
RETRIES = int(os.environ.get("HSW_RETRIES", "3"))
ROTATION_SIZE = int(os.environ.get("HSW_ROTATION", "10"))  # detail pages revalidated per run without a trigger
