"""Runtime path resolution supporting both source and PyInstaller frozen modes."""

from __future__ import annotations

import sys
from pathlib import Path


def is_frozen() -> bool:
    """Return True when running inside a PyInstaller bundle."""
    return bool(getattr(sys, "frozen", False))


BUNDLE_DIR = Path(sys._MEIPASS) if is_frozen() else Path(__file__).resolve().parent.parent
STATIC_DIR = BUNDLE_DIR / "app" / "static"

DATA_DIR = (
    Path(sys.executable).resolve().parent / "data"
    if is_frozen()
    else Path(__file__).resolve().parent.parent / "data"
)
DB_PATH = DATA_DIR / "spelling_bee_study.db"
CONFIG_PATH = DATA_DIR / "config.json"
AUDIO_CACHE_DIR = DATA_DIR / "audio_cache"
