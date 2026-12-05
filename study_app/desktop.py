"""Native Windows desktop launcher using FastAPI + uvicorn + pywebview (Edge WebView2)."""

from __future__ import annotations

import socket
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import requests
import uvicorn
import webview

from app.db import backup_database_to_path, db_session
from app.exporter import export_workbook_bytes
from app.paths import DB_PATH
from app.server import app as fastapi_app


def _find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def _wait_for_server(port: int, timeout_s: float = 12.0) -> None:
    deadline = time.monotonic() + timeout_s
    url = f"http://127.0.0.1:{port}/api/settings"
    while time.monotonic() < deadline:
        try:
            r = requests.get(url, timeout=1.0)
            if r.status_code == 200:
                return
        except Exception:
            pass
        time.sleep(0.1)
    raise RuntimeError("Local Spelling Bee server did not start in time.")


def _save_dialog_mode() -> Any:
    file_dialog_enum = getattr(webview, "FileDialog", None)
    if file_dialog_enum is not None and hasattr(file_dialog_enum, "SAVE"):
        return file_dialog_enum.SAVE
    return getattr(webview, "SAVE_DIALOG", 20)


def _normalize_dialog_path(result: Any) -> str | None:
    if not result:
        return None
    if isinstance(result, (list, tuple)):
        return str(result[0]) if result else None
    return str(result)


_main_window: webview.Window | None = None


class DesktopApi:
    """JS-callable native Save As helpers for Excel and SQLite backups."""

    def save_excel(self) -> dict[str, Any]:
        win = _main_window or (webview.windows[0] if webview.windows else None)
        if not win:
            return {"saved": False}
        default_name = f"Spelling_Bee_2027_Study_Progress_{datetime.now().strftime('%Y-%m-%d')}.xlsx"
        chosen = win.create_file_dialog(
            _save_dialog_mode(),
            save_filename=default_name,
            file_types=("Excel Workbook (*.xlsx)",),
        )
        path_str = _normalize_dialog_path(chosen)
        if not path_str:
            return {"saved": False}
        out_path = Path(path_str)
        if out_path.suffix.lower() != ".xlsx":
            out_path = out_path.with_suffix(".xlsx")
        with db_session() as conn:
            xlsx_bytes = export_workbook_bytes(conn)
        out_path.write_bytes(xlsx_bytes)
        return {"saved": True, "path": str(out_path)}

    def save_db(self) -> dict[str, Any]:
        win = _main_window or (webview.windows[0] if webview.windows else None)
        if not win:
            return {"saved": False}
        default_name = f"spelling_bee_study_backup_{datetime.now().strftime('%Y-%m-%d')}.db"
        chosen = win.create_file_dialog(
            _save_dialog_mode(),
            save_filename=default_name,
            file_types=("SQLite Database (*.db)",),
        )
        path_str = _normalize_dialog_path(chosen)
        if not path_str:
            return {"saved": False}
        out_path = Path(path_str)
        if out_path.suffix.lower() != ".db":
            out_path = out_path.with_suffix(".db")
        backup_database_to_path(out_path, DB_PATH)
        return {"saved": True, "path": str(out_path)}


def main() -> None:
    global _main_window
    port = _find_free_port()
    config = uvicorn.Config(
        fastapi_app,
        host="127.0.0.1",
        port=port,
        log_config=None,
        access_log=False,
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()

    _wait_for_server(port)

    api = DesktopApi()
    _main_window = webview.create_window(
        "Spelling Bee 2027 · Study Companion",
        f"http://127.0.0.1:{port}/",
        width=1240,
        height=840,
        min_size=(900, 620),
        js_api=api,
    )

    try:
        webview.start(gui="edgechromium")
    finally:
        server.should_exit = True
        thread.join(timeout=3.0)


if __name__ == "__main__":
    main()
