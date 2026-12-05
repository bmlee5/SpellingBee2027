"""FastAPI backend for the Spelling Bee 2027 Study Companion."""

from __future__ import annotations

from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from app.db import (
    backup_database_to_path,
    create_session,
    db_session,
    get_overview_stats,
    get_word_by_id,
    init_schema,
    list_words,
    normalize_word,
    select_session_words,
)
from app.exporter import export_workbook_bytes
from app.mw_client import (
    get_or_fetch_mw_data,
    load_config,
    resolve_audio_path,
    save_config,
    test_keys,
)
from app.paths import DATA_DIR, DB_PATH, STATIC_DIR


@asynccontextmanager
async def _lifespan(_app: FastAPI):
    with db_session() as conn:
        init_schema(conn)
    yield


app = FastAPI(title="Spelling Bee 2027 Study Companion", lifespan=_lifespan)


class SessionCreateRequest(BaseModel):
    level: str = "Two Bee"
    strategy: str = "smart_mix"
    count: int = Field(default=25, ge=1, le=200)
    start_letter: str | None = None
    include_past_mastered: bool = True
    custom_word_ids: list[int] | None = None
    status_filter: str | None = None
    q: str | None = None


class AttemptCreateRequest(BaseModel):
    session_id: int
    word_id: int
    correct: bool
    mistake_note: str = ""


class WordPatchRequest(BaseModel):
    is_reviewed: bool | None = None
    is_starred: bool | None = None
    notes: str | None = None


class WordImportRequest(BaseModel):
    level: str = "School"
    words_text: str


class SettingsUpdateRequest(BaseModel):
    collegiate_key: str | None = None
    medical_key: str | None = None
    tts_voice: str | None = None
    tts_rate: float | None = None


class SettingsTestRequest(BaseModel):
    collegiate_key: str = ""
    medical_key: str = ""


class PrefetchRequest(BaseModel):
    level: str = "One Bee"
    count: int = Field(default=50, ge=1, le=200)


def _mask_key(k: str) -> str:
    if not k:
        return ""
    if len(k) <= 8:
        return "•" * len(k)
    return f"{k[:4]}••••{k[-4:]}"


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/stats")
def api_stats() -> dict[str, Any]:
    cfg = load_config()
    with db_session() as conn:
        stats = get_overview_stats(conn)
    stats["api_status"] = {
        "has_collegiate_key": bool(cfg.get("collegiate_key")),
        "has_medical_key": bool(cfg.get("medical_key")),
    }
    return stats


@app.get("/api/words")
def api_list_words(
    level: str | None = None,
    status: str | None = None,
    letter: str | None = None,
    q: str | None = None,
    limit: int = Query(default=50, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
) -> dict[str, Any]:
    with db_session() as conn:
        return list_words(conn, level=level, status=status, letter=letter, q=q, limit=limit, offset=offset)


@app.get("/api/words/{word_id}")
def api_get_word(word_id: int, fetch_mw: bool = True) -> dict[str, Any]:
    with db_session() as conn:
        word = get_word_by_id(conn, word_id)
        if not word:
            raise HTTPException(status_code=404, detail="Word not found")
        mw = get_or_fetch_mw_data(conn, word_id, word["word"], force=False) if fetch_mw else None
        if mw:
            if mw.get("has_audio"):
                fn = mw.get("audio_filename")
                mw["audio_url"] = f"/api/audio/{word_id}?f={fn}" if fn else f"/api/audio/{word_id}"
            else:
                mw["audio_url"] = None
        word["mw"] = mw
        return word


@app.post("/api/words/{word_id}/refresh-mw")
def api_refresh_word_mw(word_id: int) -> dict[str, Any]:
    with db_session() as conn:
        word = get_word_by_id(conn, word_id)
        if not word:
            raise HTTPException(status_code=404, detail="Word not found")
        mw = get_or_fetch_mw_data(conn, word_id, word["word"], force=True)
        if mw:
            fn = mw.get("audio_filename")
            mw["audio_url"] = (
                (f"/api/audio/{word_id}?f={fn}" if fn else f"/api/audio/{word_id}")
                if mw.get("has_audio")
                else None
            )
        word["mw"] = mw
        return word


@app.patch("/api/words/{word_id}")
def api_patch_word(word_id: int, body: WordPatchRequest) -> dict[str, Any]:
    with db_session() as conn:
        existing = conn.execute("SELECT id FROM words WHERE id = ?", (word_id,)).fetchone()
        if not existing:
            raise HTTPException(status_code=404, detail="Word not found")
        if body.is_reviewed is not None:
            if body.is_reviewed:
                now = datetime.now().isoformat(timespec="seconds")
                conn.execute(
                    "UPDATE words SET is_reviewed = 1, reviewed_at = COALESCE(reviewed_at, ?) WHERE id = ?",
                    (now, word_id),
                )
            else:
                conn.execute(
                    "UPDATE words SET is_reviewed = 0, reviewed_at = NULL WHERE id = ?",
                    (word_id,),
                )
        if body.is_starred is not None:
            conn.execute("UPDATE words SET is_starred = ? WHERE id = ?", (1 if body.is_starred else 0, word_id))
        if body.notes is not None:
            conn.execute("UPDATE words SET notes = ? WHERE id = ?", (body.notes, word_id))
        return get_word_by_id(conn, word_id)


@app.get("/api/audio/{word_id}")
def api_get_audio(word_id: int) -> FileResponse:
    with db_session() as conn:
        row = conn.execute("SELECT word FROM words WHERE id = ?", (word_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Word not found")
        cache = conn.execute(
            "SELECT audio_filename, audio_local_path FROM mw_cache WHERE word_id = ?",
            (word_id,),
        ).fetchone()
        resolved = (
            resolve_audio_path(cache["audio_filename"], cache["audio_local_path"])
            if cache
            else None
        )
        if resolved is None:
            get_or_fetch_mw_data(conn, word_id, row["word"], force=False)
            cache2 = conn.execute(
                "SELECT audio_filename, audio_local_path FROM mw_cache WHERE word_id = ?",
                (word_id,),
            ).fetchone()
            resolved = (
                resolve_audio_path(cache2["audio_filename"], cache2["audio_local_path"])
                if cache2
                else None
            )
        if resolved is None or not resolved.exists():
            raise HTTPException(status_code=404, detail="No Merriam-Webster audio cached for this word")
        return FileResponse(resolved, media_type="audio/mpeg")


@app.post("/api/sessions")
def api_create_session(body: SessionCreateRequest) -> dict[str, Any]:
    with db_session() as conn:
        words = select_session_words(
            conn,
            level=body.level,
            strategy=body.strategy,
            count=body.count,
            start_letter=body.start_letter,
            include_past_mastered=body.include_past_mastered,
            custom_word_ids=body.custom_word_ids,
            status_filter=body.status_filter,
            q=body.q,
        )
        if not words:
            raise HTTPException(status_code=400, detail="No words matched the selected filters.")
        session = create_session(
            conn,
            level_filter=body.level,
            strategy=body.strategy,
            target_count=len(words),
        )
        return {"session": session, "words": words}


@app.get("/api/sessions")
def api_list_sessions(limit: int = Query(default=50, ge=1, le=200)) -> list[dict[str, Any]]:
    with db_session() as conn:
        rows = conn.execute(
            """
            SELECT
                s.*,
                COUNT(a.id) AS tested_count,
                SUM(CASE WHEN a.correct = 1 THEN 1 ELSE 0 END) AS correct_count
            FROM sessions s
            LEFT JOIN attempts a ON a.session_id = s.id
            GROUP BY s.id
            ORDER BY s.id DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            tc = d["tested_count"] or 0
            cc = d["correct_count"] or 0
            d["accuracy"] = round(cc / tc, 4) if tc > 0 else None
            out.append(d)
        return out


@app.get("/api/sessions/{session_id}")
def api_get_session_detail(session_id: int) -> dict[str, Any]:
    with db_session() as conn:
        s_row = conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        if not s_row:
            raise HTTPException(status_code=404, detail="Session not found")
        attempts = conn.execute(
            """
            SELECT a.id, a.word_id, a.correct, a.mistake_note, a.tested_at,
                   w.word, w.level, w.is_new_2027
            FROM attempts a
            JOIN words w ON w.id = a.word_id
            WHERE a.session_id = ?
            ORDER BY a.id ASC
            """,
            (session_id,),
        ).fetchall()
        return {
            "session": dict(s_row),
            "attempts": [dict(a) for a in attempts],
        }


@app.post("/api/sessions/{session_id}/complete")
def api_complete_session(session_id: int) -> dict[str, Any]:
    with db_session() as conn:
        now = datetime.now().isoformat(timespec="seconds")
        conn.execute(
            "UPDATE sessions SET completed_at = COALESCE(completed_at, ?) WHERE id = ?",
            (now, session_id),
        )
        row = conn.execute("SELECT * FROM sessions WHERE id = ?", (session_id,)).fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="Session not found")
        return dict(row)


@app.delete("/api/sessions/{session_id}")
def api_delete_session(session_id: int) -> dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM sessions WHERE id = ?", (session_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Session not found")
        return {"deleted": True, "id": session_id}


@app.post("/api/attempts")
def api_create_attempt(body: AttemptCreateRequest) -> dict[str, Any]:
    with db_session() as conn:
        now = datetime.now().isoformat(timespec="seconds")
        cur = conn.execute(
            """
            INSERT INTO attempts (session_id, word_id, correct, mistake_note, tested_at)
            VALUES (?, ?, ?, ?, ?)
            """,
            (body.session_id, body.word_id, 1 if body.correct else 0, body.mistake_note.strip(), now),
        )
        conn.execute(
            "UPDATE words SET is_reviewed = 1, reviewed_at = COALESCE(reviewed_at, ?) WHERE id = ?",
            (now, body.word_id),
        )
        aid = cur.lastrowid
        row = conn.execute("SELECT * FROM attempts WHERE id = ?", (aid,)).fetchone()
        return dict(row)


@app.delete("/api/attempts/{attempt_id}")
def api_delete_attempt(attempt_id: int) -> dict[str, Any]:
    with db_session() as conn:
        cur = conn.execute("DELETE FROM attempts WHERE id = ?", (attempt_id,))
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="Attempt not found")
        return {"deleted": True, "id": attempt_id}


@app.post("/api/words/import")
def api_import_words(body: WordImportRequest) -> dict[str, Any]:
    level = body.level.strip() or "School"
    raw_lines = [line.strip() for line in body.words_text.replace(",", "\n").splitlines()]
    candidates = [w for w in raw_lines if w]
    if not candidates:
        raise HTTPException(status_code=400, detail="No words provided to import.")

    with db_session() as conn:
        existing_in_level = {
            r["normalized"]
            for r in conn.execute("SELECT normalized FROM words WHERE level = ?", (level,)).fetchall()
        }
        max_sort = conn.execute("SELECT COALESCE(MAX(sort_order), 0) AS m FROM words").fetchone()["m"]
        added = 0
        skipped = 0
        for raw in candidates:
            clean = raw.rstrip("*").strip()
            norm = normalize_word(clean)
            if not norm or norm in existing_in_level:
                skipped += 1
                continue
            existing_in_level.add(norm)
            max_sort += 1
            conn.execute(
                """
                INSERT INTO words (word, display_word, normalized, level, is_new_2027, alt_spellings, sort_order)
                VALUES (?, ?, ?, ?, 0, '[]', ?)
                """,
                (clean, raw, norm, level, max_sort),
            )
            added += 1

    return {"level": level, "added": added, "skipped": skipped}


@app.get("/api/export/excel")
def api_export_excel() -> Response:
    with db_session() as conn:
        xlsx_bytes = export_workbook_bytes(conn)
    filename = f"Spelling_Bee_2027_Study_Progress_{datetime.now().strftime('%Y-%m-%d')}.xlsx"
    return Response(
        content=xlsx_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


@app.get("/api/export/db")
def api_export_db() -> FileResponse:
    if not DB_PATH.exists():
        raise HTTPException(status_code=404, detail="Database file not found")
    backup_path = DATA_DIR / "spelling_bee_study_backup.db"
    backup_database_to_path(backup_path, DB_PATH)
    return FileResponse(
        backup_path,
        media_type="application/octet-stream",
        filename=f"spelling_bee_study_backup_{datetime.now().strftime('%Y-%m-%d')}.db",
    )


@app.get("/api/settings")
def api_get_settings() -> dict[str, Any]:
    cfg = load_config()
    return {
        "has_collegiate_key": bool(cfg.get("collegiate_key")),
        "has_medical_key": bool(cfg.get("medical_key")),
        "collegiate_key_masked": _mask_key(cfg.get("collegiate_key", "")),
        "medical_key_masked": _mask_key(cfg.get("medical_key", "")),
        "tts_voice": cfg.get("tts_voice", ""),
        "tts_rate": cfg.get("tts_rate", 0.95),
    }


@app.post("/api/settings")
def api_update_settings(body: SettingsUpdateRequest) -> dict[str, Any]:
    payload = body.model_dump(exclude_none=True)
    for key_field in ("collegiate_key", "medical_key"):
        if key_field in payload and "••••" in payload[key_field]:
            payload.pop(key_field)
    save_config(payload)
    return api_get_settings()


@app.post("/api/settings/test-mw")
def api_test_mw(body: SettingsTestRequest) -> dict[str, Any]:
    cfg = load_config()
    col_key = body.collegiate_key
    med_key = body.medical_key
    if not col_key or "••••" in col_key:
        col_key = cfg.get("collegiate_key", "")
    if not med_key or "••••" in med_key:
        med_key = cfg.get("medical_key", "")
    return test_keys(col_key, med_key)


@app.post("/api/cache/prefetch")
def api_cache_prefetch(body: PrefetchRequest) -> dict[str, Any]:
    cfg = load_config()
    if not cfg.get("collegiate_key") and not cfg.get("medical_key"):
        raise HTTPException(
            status_code=400,
            detail="Please save at least one Merriam-Webster API key in Settings before pre-caching.",
        )
    with db_session() as conn:
        if body.level in ("All", "All 2027"):
            where = "1=1"
            params: list[Any] = []
        elif body.level == "New 2027":
            where = "w.is_new_2027 = 1"
            params = []
        else:
            where = "w.level = ?"
            params = [body.level]

        rows = conn.execute(
            f"""
            SELECT w.id, w.word
            FROM words w
            LEFT JOIN mw_cache m ON m.word_id = w.id
            WHERE {where} AND m.word_id IS NULL
            ORDER BY w.sort_order ASC, w.id ASC
            LIMIT ?
            """,
            params + [body.count],
        ).fetchall()

        fetched = 0
        with_audio = 0
        for r in rows:
            res = get_or_fetch_mw_data(conn, r["id"], r["word"], force=False)
            if res and res.get("source") != "none":
                fetched += 1
                if res.get("has_audio"):
                    with_audio += 1

    return {
        "attempted": len(rows),
        "fetched": fetched,
        "with_audio": with_audio,
    }


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")
