"""SQLite database schema, helpers, and smart word-selection queries."""

from __future__ import annotations

import json
import random
import sqlite3
import unicodedata
from contextlib import contextmanager
from datetime import datetime, date
from pathlib import Path
from typing import Any, Iterator

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "spelling_bee.db"

LEVEL_ORDER = ["One Bee", "Two Bee", "Three Bee", "New 2027", "School"]


def normalize_word(word: str) -> str:
    """Lowercase and strip diacritics for fuzzy matching."""
    s = unicodedata.normalize("NFKD", word.strip().lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return s.replace("’", "'")


def get_connection(db_path: Path | None = None) -> sqlite3.Connection:
    path = db_path or DB_PATH
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(path), check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA journal_mode = WAL")
    return conn


@contextmanager
def db_session(db_path: Path | None = None) -> Iterator[sqlite3.Connection]:
    conn = get_connection(db_path)
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS words (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            word TEXT NOT NULL,
            display_word TEXT NOT NULL,
            normalized TEXT NOT NULL,
            level TEXT NOT NULL,
            is_new_2027 INTEGER NOT NULL DEFAULT 0,
            alt_spellings TEXT NOT NULL DEFAULT '[]',
            pdf_definition TEXT,
            word_story TEXT,
            is_starred INTEGER NOT NULL DEFAULT 0,
            notes TEXT NOT NULL DEFAULT '',
            sort_order INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS sessions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_date TEXT NOT NULL,
            title TEXT NOT NULL,
            level_filter TEXT NOT NULL,
            strategy TEXT NOT NULL,
            target_count INTEGER NOT NULL DEFAULT 25,
            started_at TEXT NOT NULL,
            completed_at TEXT
        );

        CREATE TABLE IF NOT EXISTS attempts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
            word_id INTEGER NOT NULL REFERENCES words(id) ON DELETE CASCADE,
            correct INTEGER NOT NULL,
            mistake_note TEXT NOT NULL DEFAULT '',
            tested_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS historical_attempts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            word_id INTEGER REFERENCES words(id) ON DELETE SET NULL,
            raw_word TEXT NOT NULL,
            year INTEGER NOT NULL,
            sheet_name TEXT NOT NULL,
            test_date TEXT NOT NULL,
            correct INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS mw_cache (
            word_id INTEGER PRIMARY KEY REFERENCES words(id) ON DELETE CASCADE,
            source TEXT NOT NULL,
            phonetic TEXT,
            alt_phonetics TEXT NOT NULL DEFAULT '[]',
            syllables TEXT,
            part_of_speech TEXT,
            etymology TEXT,
            definitions TEXT NOT NULL DEFAULT '[]',
            examples TEXT NOT NULL DEFAULT '[]',
            audio_filename TEXT,
            audio_local_path TEXT,
            fetched_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_words_norm ON words(normalized);
        CREATE INDEX IF NOT EXISTS idx_words_level ON words(level);
        CREATE INDEX IF NOT EXISTS idx_words_new ON words(is_new_2027);
        CREATE INDEX IF NOT EXISTS idx_attempts_word ON attempts(word_id);
        CREATE INDEX IF NOT EXISTS idx_attempts_session ON attempts(session_id);
        CREATE INDEX IF NOT EXISTS idx_hist_word ON historical_attempts(word_id);
        """
    )


def _word_stats_cte() -> str:
    return """
        WITH att_stats AS (
            SELECT
                word_id,
                COUNT(*) AS total_2027,
                SUM(correct) AS correct_2027,
                MAX(tested_at) AS last_tested_2027,
                (
                    SELECT a2.correct
                    FROM attempts a2
                    WHERE a2.word_id = attempts.word_id
                    ORDER BY a2.tested_at DESC, a2.id DESC
                    LIMIT 1
                ) AS last_result_2027
            FROM attempts
            GROUP BY word_id
        ),
        hist_stats AS (
            SELECT
                word_id,
                COUNT(*) AS total_hist,
                SUM(correct) AS correct_hist,
                MAX(test_date) AS last_tested_hist
            FROM historical_attempts
            WHERE word_id IS NOT NULL
            GROUP BY word_id
        )
    """


def _row_to_word_dict(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["alt_spellings"] = json.loads(d.get("alt_spellings") or "[]")
    d["is_new_2027"] = bool(d.get("is_new_2027"))
    d["is_starred"] = bool(d.get("is_starred"))
    total_2027 = d.get("total_2027") or 0
    correct_2027 = d.get("correct_2027") or 0
    total_hist = d.get("total_hist") or 0
    correct_hist = d.get("correct_hist") or 0
    d["total_2027"] = total_2027
    d["correct_2027"] = correct_2027
    d["accuracy_2027"] = round(correct_2027 / total_2027, 4) if total_2027 > 0 else None
    d["total_hist"] = total_hist
    d["correct_hist"] = correct_hist
    d["accuracy_hist"] = round(correct_hist / total_hist, 4) if total_hist > 0 else None
    return d


def get_overview_stats(conn: sqlite3.Connection) -> dict[str, Any]:
    """Return per-level and overall 2027 stats plus 2024-2025 history and cache counts."""
    rows = conn.execute(
        _word_stats_cte()
        + """
        SELECT
            w.level,
            COUNT(*) AS total_words,
            SUM(CASE WHEN COALESCE(a.total_2027, 0) > 0 THEN 1 ELSE 0 END) AS unique_tested,
            SUM(COALESCE(a.total_2027, 0)) AS total_attempts,
            SUM(COALESCE(a.correct_2027, 0)) AS total_correct,
            SUM(CASE WHEN COALESCE(a.total_2027, 0) > 0 AND COALESCE(a.last_result_2027, 1) = 0 THEN 1 ELSE 0 END) AS needs_review,
            SUM(CASE WHEN COALESCE(a.total_2027, 0) > 0 AND a.correct_2027 = a.total_2027 THEN 1 ELSE 0 END) AS mastered_count
        FROM words w
        LEFT JOIN att_stats a ON a.word_id = w.id
        GROUP BY w.level
        """
    ).fetchall()

    levels_map = {r["level"]: dict(r) for r in rows}
    levels: list[dict[str, Any]] = []
    for lvl in LEVEL_ORDER:
        if lvl in levels_map:
            item = levels_map[lvl]
            att = item["total_attempts"] or 0
            cor = item["total_correct"] or 0
            item["accuracy"] = round(cor / att, 4) if att > 0 else None
            levels.append(item)

    # Also compute virtual "New 2027 (All)" summary across is_new_2027=1
    new_row = conn.execute(
        _word_stats_cte()
        + """
        SELECT
            COUNT(*) AS total_words,
            SUM(CASE WHEN COALESCE(a.total_2027, 0) > 0 THEN 1 ELSE 0 END) AS unique_tested,
            SUM(COALESCE(a.total_2027, 0)) AS total_attempts,
            SUM(COALESCE(a.correct_2027, 0)) AS total_correct,
            SUM(CASE WHEN COALESCE(a.total_2027, 0) > 0 AND COALESCE(a.last_result_2027, 1) = 0 THEN 1 ELSE 0 END) AS needs_review,
            SUM(CASE WHEN COALESCE(a.total_2027, 0) > 0 AND a.correct_2027 = a.total_2027 THEN 1 ELSE 0 END) AS mastered_count
        FROM words w
        LEFT JOIN att_stats a ON a.word_id = w.id
        WHERE w.is_new_2027 = 1
        """
    ).fetchone()
    new_summary = dict(new_row)
    new_att = new_summary["total_attempts"] or 0
    new_cor = new_summary["total_correct"] or 0
    new_summary["level"] = "New 2027 (All)"
    new_summary["accuracy"] = round(new_cor / new_att, 4) if new_att > 0 else None

    overall = conn.execute(
        _word_stats_cte()
        + """
        SELECT
            COUNT(*) AS total_words,
            SUM(CASE WHEN COALESCE(a.total_2027, 0) > 0 THEN 1 ELSE 0 END) AS unique_tested,
            SUM(COALESCE(a.total_2027, 0)) AS total_attempts,
            SUM(COALESCE(a.correct_2027, 0)) AS total_correct,
            SUM(CASE WHEN COALESCE(a.total_2027, 0) > 0 AND COALESCE(a.last_result_2027, 1) = 0 THEN 1 ELSE 0 END) AS needs_review,
            SUM(CASE WHEN COALESCE(a.total_2027, 0) > 0 AND a.correct_2027 = a.total_2027 THEN 1 ELSE 0 END) AS mastered_count
        FROM words w
        LEFT JOIN att_stats a ON a.word_id = w.id
        """
    ).fetchone()
    ov = dict(overall)
    ov_att = ov["total_attempts"] or 0
    ov_cor = ov["total_correct"] or 0
    ov["accuracy"] = round(ov_cor / ov_att, 4) if ov_att > 0 else None

    hist_row = conn.execute(
        """
        SELECT
            COUNT(*) AS total_attempts,
            SUM(correct) AS total_correct,
            COUNT(DISTINCT word_id) AS matched_2027_words,
            COUNT(DISTINCT CASE WHEN word_id IS NOT NULL AND correct = 0 THEN word_id END) AS missed_2027_words
        FROM historical_attempts
        """
    ).fetchone()
    hist = dict(hist_row)
    h_att = hist["total_attempts"] or 0
    h_cor = hist["total_correct"] or 0
    hist["accuracy"] = round(h_cor / h_att, 4) if h_att > 0 else None

    cache_row = conn.execute(
        """
        SELECT
            COUNT(*) AS cached_words,
            SUM(CASE WHEN audio_local_path IS NOT NULL AND audio_local_path != '' THEN 1 ELSE 0 END) AS cached_audio
        FROM mw_cache
        WHERE source != 'none'
        """
    ).fetchone()

    sessions_count = conn.execute("SELECT COUNT(*) AS cnt FROM sessions").fetchone()["cnt"]

    return {
        "overall": ov,
        "levels": levels,
        "new_2027": new_summary,
        "history": hist,
        "cache": dict(cache_row),
        "sessions_count": sessions_count,
    }


def _build_word_filters(
    level: str | None = None,
    status: str | None = None,
    letter: str | None = None,
    q: str | None = None,
) -> tuple[str, list[Any]]:
    clauses: list[str] = ["1=1"]
    params: list[Any] = []

    if level and level not in ("All", "All 2027"):
        if level == "New 2027":
            clauses.append("w.is_new_2027 = 1")
        elif level == "Missed Review":
            clauses.append("(COALESCE(a.total_2027, 0) > 0 AND COALESCE(a.last_result_2027, 1) = 0)")
        else:
            clauses.append("w.level = ?")
            params.append(level)

    if status and status != "all":
        if status == "untested_2027":
            clauses.append("COALESCE(a.total_2027, 0) = 0")
        elif status == "missed_2027":
            clauses.append("COALESCE(a.total_2027, 0) > 0 AND COALESCE(a.correct_2027, 0) < a.total_2027")
        elif status == "needs_review":
            clauses.append("COALESCE(a.total_2027, 0) > 0 AND COALESCE(a.last_result_2027, 1) = 0")
        elif status == "mastered_2027":
            clauses.append("COALESCE(a.total_2027, 0) > 0 AND a.correct_2027 = a.total_2027")
        elif status == "missed_past":
            clauses.append("COALESCE(h.total_hist, 0) > 0 AND COALESCE(h.correct_hist, 0) < h.total_hist")
        elif status == "never_tested_ever":
            clauses.append("COALESCE(a.total_2027, 0) = 0 AND COALESCE(h.total_hist, 0) = 0")
        elif status == "starred":
            clauses.append("w.is_starred = 1")

    if letter and len(letter) == 1 and letter.isalpha():
        clauses.append("w.normalized LIKE ?")
        params.append(f"{letter.lower()}%")

    if q and q.strip():
        nq = normalize_word(q)
        clauses.append("(w.normalized LIKE ? OR LOWER(w.notes) LIKE ?)")
        params.extend([f"%{nq}%", f"%{q.strip().lower()}%"])

    return " AND ".join(clauses), params


def list_words(
    conn: sqlite3.Connection,
    level: str | None = None,
    status: str | None = None,
    letter: str | None = None,
    q: str | None = None,
    limit: int = 50,
    offset: int = 0,
) -> dict[str, Any]:
    where_sql, params = _build_word_filters(level=level, status=status, letter=letter, q=q)
    cte = _word_stats_cte()

    total = conn.execute(
        cte
        + f"""
        SELECT COUNT(*) AS cnt
        FROM words w
        LEFT JOIN att_stats a ON a.word_id = w.id
        LEFT JOIN hist_stats h ON h.word_id = w.id
        WHERE {where_sql}
        """,
        params,
    ).fetchone()["cnt"]

    rows = conn.execute(
        cte
        + f"""
        SELECT
            w.*,
            COALESCE(a.total_2027, 0) AS total_2027,
            COALESCE(a.correct_2027, 0) AS correct_2027,
            a.last_tested_2027,
            a.last_result_2027,
            COALESCE(h.total_hist, 0) AS total_hist,
            COALESCE(h.correct_hist, 0) AS correct_hist,
            h.last_tested_hist
        FROM words w
        LEFT JOIN att_stats a ON a.word_id = w.id
        LEFT JOIN hist_stats h ON h.word_id = w.id
        WHERE {where_sql}
        ORDER BY w.sort_order ASC, w.id ASC
        LIMIT ? OFFSET ?
        """,
        params + [limit, offset],
    ).fetchall()

    return {
        "total": total,
        "limit": limit,
        "offset": offset,
        "items": [_row_to_word_dict(r) for r in rows],
    }


def get_word_by_id(conn: sqlite3.Connection, word_id: int) -> dict[str, Any] | None:
    row = conn.execute(
        _word_stats_cte()
        + """
        SELECT
            w.*,
            COALESCE(a.total_2027, 0) AS total_2027,
            COALESCE(a.correct_2027, 0) AS correct_2027,
            a.last_tested_2027,
            a.last_result_2027,
            COALESCE(h.total_hist, 0) AS total_hist,
            COALESCE(h.correct_hist, 0) AS correct_hist,
            h.last_tested_hist
        FROM words w
        LEFT JOIN att_stats a ON a.word_id = w.id
        LEFT JOIN hist_stats h ON h.word_id = w.id
        WHERE w.id = ?
        """,
        (word_id,),
    ).fetchone()
    if not row:
        return None

    word_dict = _row_to_word_dict(row)
    attempts = conn.execute(
        """
        SELECT a.id, a.session_id, a.correct, a.mistake_note, a.tested_at, s.session_date, s.title
        FROM attempts a
        JOIN sessions s ON s.id = a.session_id
        WHERE a.word_id = ?
        ORDER BY a.tested_at DESC, a.id DESC
        """,
        (word_id,),
    ).fetchall()
    word_dict["attempts"] = [dict(r) for r in attempts]

    hist = conn.execute(
        """
        SELECT id, year, sheet_name, test_date, correct
        FROM historical_attempts
        WHERE word_id = ?
        ORDER BY year DESC, test_date DESC
        """,
        (word_id,),
    ).fetchall()
    word_dict["historical_attempts"] = [dict(r) for r in hist]
    return word_dict


def select_session_words(
    conn: sqlite3.Connection,
    level: str = "Two Bee",
    strategy: str = "smart_mix",
    count: int = 25,
    start_letter: str | None = None,
    include_past_mastered: bool = True,
    custom_word_ids: list[int] | None = None,
    status_filter: str | None = None,
    q: str | None = None,
) -> list[dict[str, Any]]:
    """Select ordered words for a practice session using the requested strategy."""
    cte = _word_stats_cte()

    if custom_word_ids:
        placeholders = ",".join("?" for _ in custom_word_ids)
        rows = conn.execute(
            cte
            + f"""
            SELECT w.*,
                COALESCE(a.total_2027, 0) AS total_2027,
                COALESCE(a.correct_2027, 0) AS correct_2027,
                a.last_tested_2027,
                a.last_result_2027,
                COALESCE(h.total_hist, 0) AS total_hist,
                COALESCE(h.correct_hist, 0) AS correct_hist,
                h.last_tested_hist
            FROM words w
            LEFT JOIN att_stats a ON a.word_id = w.id
            LEFT JOIN hist_stats h ON h.word_id = w.id
            WHERE w.id IN ({placeholders})
            ORDER BY w.sort_order ASC
            """,
            custom_word_ids,
        ).fetchall()
        return [_row_to_word_dict(r) for r in rows[:count]]

    where_sql, params = _build_word_filters(level=level, status=status_filter, q=q)
    rows = conn.execute(
        cte
        + f"""
        SELECT w.*,
            COALESCE(a.total_2027, 0) AS total_2027,
            COALESCE(a.correct_2027, 0) AS correct_2027,
            a.last_tested_2027,
            a.last_result_2027,
            COALESCE(h.total_hist, 0) AS total_hist,
            COALESCE(h.correct_hist, 0) AS correct_hist,
            h.last_tested_hist
        FROM words w
        LEFT JOIN att_stats a ON a.word_id = w.id
        LEFT JOIN hist_stats h ON h.word_id = w.id
        WHERE {where_sql}
        ORDER BY w.sort_order ASC, w.id ASC
        """,
        params,
    ).fetchall()

    pool = [_row_to_word_dict(r) for r in rows]
    if not include_past_mastered:
        filtered = [
            w
            for w in pool
            if not (w["total_2027"] == 0 and w["total_hist"] > 0 and w["correct_hist"] == w["total_hist"])
        ]
        if filtered:
            pool = filtered

    if not pool:
        return []

    if strategy == "alphabetical":
        if start_letter and len(start_letter) == 1 and start_letter.isalpha():
            sl = start_letter.lower()
            pool = [w for w in pool if w["normalized"] >= sl]
        # Prefer untested first in alphabetical mode? Keep exact alphabetical order, starting at start_letter
        return pool[:count]

    if strategy == "random":
        chosen = pool[:]
        random.shuffle(chosen)
        return chosen[:count]

    if strategy == "missed_2027":
        missed = [w for w in pool if w["total_2027"] > 0 and w["correct_2027"] < w["total_2027"]]
        # Prioritize words whose latest attempt was wrong, then lowest accuracy
        missed.sort(
            key=lambda w: (
                0 if w.get("last_result_2027") == 0 else 1,
                w["accuracy_2027"] if w["accuracy_2027"] is not None else 1.0,
                w.get("last_tested_2027") or "",
            )
        )
        return missed[:count]

    if strategy == "missed_past":
        past_missed = [w for w in pool if w["total_hist"] > 0 and w["correct_hist"] < w["total_hist"]]
        # Prioritize not yet mastered in 2027
        past_missed.sort(
            key=lambda w: (
                0 if w["total_2027"] == 0 else (1 if w["correct_2027"] < w["total_2027"] else 2),
                w["accuracy_hist"] if w["accuracy_hist"] is not None else 1.0,
            )
        )
        return past_missed[:count]

    if strategy == "untested_first":
        untested = [w for w in pool if w["total_2027"] == 0]
        tested = [w for w in pool if w["total_2027"] > 0]
        random.shuffle(untested)
        tested.sort(key=lambda w: (w["total_2027"], w["accuracy_2027"] or 1.0))
        return (untested + tested)[:count]

    # Default: smart_mix
    # ~35% missed in 2027 (needs review first), ~15% missed in 2024-25 (not yet mastered in 2027), remainder untested 2027
    missed_2027 = [
        w for w in pool if w["total_2027"] > 0 and (w.get("last_result_2027") == 0 or w["correct_2027"] < w["total_2027"])
    ]
    missed_2027.sort(
        key=lambda w: (
            0 if w.get("last_result_2027") == 0 else 1,
            w["accuracy_2027"] if w["accuracy_2027"] is not None else 1.0,
            w.get("last_tested_2027") or "",
        )
    )

    missed_past = [
        w
        for w in pool
        if w["total_hist"] > 0
        and w["correct_hist"] < w["total_hist"]
        and not (w["total_2027"] > 0 and w["correct_2027"] == w["total_2027"])
    ]
    random.shuffle(missed_past)

    untested = [w for w in pool if w["total_2027"] == 0]
    random.shuffle(untested)

    selected: list[dict[str, Any]] = []
    seen_ids: set[int] = set()

    def add_up_to(candidates: list[dict[str, Any]], cap: int) -> None:
        added = 0
        for w in candidates:
            if added >= cap or len(selected) >= count:
                break
            if w["id"] not in seen_ids:
                selected.append(w)
                seen_ids.add(w["id"])
                added += 1

    add_up_to(missed_2027, max(1, round(count * 0.35)) if missed_2027 else 0)
    add_up_to(missed_past, max(1, round(count * 0.15)) if missed_past else 0)
    add_up_to(untested, count)

    if len(selected) < count:
        # Fill remainder with least-tested words
        rest = sorted(pool, key=lambda w: (w["total_2027"], w["accuracy_2027"] or 1.0))
        add_up_to(rest, count)

    random.shuffle(selected)
    return selected[:count]


def create_session(
    conn: sqlite3.Connection,
    level_filter: str,
    strategy: str,
    target_count: int,
    title: str | None = None,
) -> dict[str, Any]:
    now = datetime.now()
    session_date = now.strftime("%Y-%m-%d")
    started_at = now.isoformat(timespec="seconds")
    if not title:
        title = f"{level_filter} · {strategy.replace('_', ' ').title()}"
    cur = conn.execute(
        """
        INSERT INTO sessions (session_date, title, level_filter, strategy, target_count, started_at)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        (session_date, title, level_filter, strategy, target_count, started_at),
    )
    sid = cur.lastrowid
    row = conn.execute("SELECT * FROM sessions WHERE id = ?", (sid,)).fetchone()
    return dict(row)
