"""Populate study_app data directory with 2027 words, 2024-25 history, MW cache, MP3s, and config."""

from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import shutil
import sqlite3
import sys
from pathlib import Path

import openpyxl

STUDY_APP_DIR = Path(__file__).resolve().parent.parent
PARENT_ROOT = STUDY_APP_DIR.parent
sys.path.insert(0, str(STUDY_APP_DIR))

from app.db import db_session, init_schema, normalize_word  # noqa: E402

PARENT_DATA_DIR = PARENT_ROOT / "data"
PARENT_DB_PATH = PARENT_DATA_DIR / "spelling_bee.db"
EXTRACTED_JSON_PATH = PARENT_DATA_DIR / "extracted_2027.json"
XLSX_PATH = PARENT_ROOT / "Spelling Bee Test.xlsx"
PARENT_AUDIO_DIR = PARENT_DATA_DIR / "audio_cache"
PARENT_CONFIG_PATH = PARENT_DATA_DIR / "config.json"

SHEET_SPECS = [
    ("2025-School 123", 2025, 4, 5),
    ("2025-New&Favorite", 2025, 4, 5),
    ("2025-Champions 1", 2025, 4, 5),
    ("2025-Champions 2", 2025, 4, 5),
    ("2025-Champions 3", 2025, 4, 5),
    ("2024-School Test", 2024, 1, 2),
    ("2024-School Spelling Bee", 2024, 1, 2),
    ("2024-New & Favorites", 2024, 1, 2),
    ("2024-Champions 1", 2024, 1, 2),
    ("2024-Champions 2", 2024, 1, 2),
    ("2024-Champions 3", 2024, 1, 2),
]


def parse_header_date(val: object, fallback_year: int, col_idx: int) -> str:
    if isinstance(val, dt.datetime):
        return val.date().isoformat()
    if isinstance(val, dt.date):
        return val.isoformat()
    if isinstance(val, (int, float)):
        try:
            base = dt.datetime(1899, 12, 30)
            return (base + dt.timedelta(days=float(val))).date().isoformat()
        except Exception:
            pass
    if isinstance(val, str):
        s = val.strip()
        m = re.search(r"(\d{4}-\d{2}-\d{2})", s)
        if m:
            return m.group(1)
        if s:
            return s
    return f"{fallback_year}-col{col_idx}"


def _load_source_words() -> list[dict]:
    if EXTRACTED_JSON_PATH.exists():
        return json.loads(EXTRACTED_JSON_PATH.read_text(encoding="utf-8"))
    if PARENT_DB_PATH.exists():
        src = sqlite3.connect(str(PARENT_DB_PATH))
        src.row_factory = sqlite3.Row
        try:
            rows = src.execute(
                """
                SELECT word, display_word, normalized, level, is_new_2027,
                       alt_spellings, pdf_definition, word_story, sort_order
                FROM words
                ORDER BY sort_order ASC, id ASC
                """
            ).fetchall()
            out = []
            for r in rows:
                d = dict(r)
                d["alt_spellings"] = json.loads(d.get("alt_spellings") or "[]")
                d["is_new_2027"] = bool(d.get("is_new_2027"))
                out.append(d)
            return out
        finally:
            src.close()
    raise FileNotFoundError(
        f"Neither {EXTRACTED_JSON_PATH} nor {PARENT_DB_PATH} exists."
    )


def populate_words(conn: sqlite3.Connection) -> tuple[int, int]:
    items = _load_source_words()
    existing = {
        (r["normalized"], r["level"]): r["id"]
        for r in conn.execute("SELECT id, normalized, level FROM words").fetchall()
    }
    inserted = 0
    updated = 0
    for item in items:
        key = (item["normalized"], item["level"])
        alts_json = json.dumps(item.get("alt_spellings", []), ensure_ascii=False)
        if key in existing:
            conn.execute(
                """
                UPDATE words
                SET word = ?, display_word = ?, is_new_2027 = ?, alt_spellings = ?,
                    pdf_definition = COALESCE(?, pdf_definition),
                    word_story = COALESCE(?, word_story),
                    sort_order = ?
                WHERE id = ?
                """,
                (
                    item["word"],
                    item["display_word"],
                    1 if item.get("is_new_2027") else 0,
                    alts_json,
                    item.get("pdf_definition"),
                    item.get("word_story"),
                    item.get("sort_order", 0),
                    existing[key],
                ),
            )
            updated += 1
        else:
            conn.execute(
                """
                INSERT INTO words (
                    word, display_word, normalized, level, is_new_2027,
                    alt_spellings, pdf_definition, word_story,
                    is_starred, notes, is_reviewed, reviewed_at, sort_order
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, '', 0, NULL, ?)
                """,
                (
                    item["word"],
                    item["display_word"],
                    item["normalized"],
                    item["level"],
                    1 if item.get("is_new_2027") else 0,
                    alts_json,
                    item.get("pdf_definition"),
                    item.get("word_story"),
                    item.get("sort_order", 0),
                ),
            )
            inserted += 1
    return inserted, updated


def populate_history(conn: sqlite3.Connection) -> int:
    if not XLSX_PATH.exists():
        print(f"Workbook not found at {XLSX_PATH}; skipping history import.")
        return 0

    wb = openpyxl.load_workbook(str(XLSX_PATH), data_only=True, read_only=True)
    conn.execute("DELETE FROM historical_attempts")

    word_rows = conn.execute("SELECT id, normalized FROM words").fetchall()
    norm_to_id: dict[str, int] = {}
    for r in word_rows:
        norm_to_id.setdefault(r["normalized"], r["id"])
        if "/" in r["normalized"]:
            for part in r["normalized"].split("/"):
                norm_to_id.setdefault(part.strip(), r["id"])

    to_insert: list[tuple[int | None, str, int, str, str, int]] = []
    for sheet_name, year, header_row, first_row in SHEET_SPECS:
        if sheet_name not in wb.sheetnames:
            continue
        ws = wb[sheet_name]
        header_vals: tuple = ()
        for r_idx, row in enumerate(ws.iter_rows(values_only=True), start=1):
            if r_idx == header_row:
                header_vals = row
            if r_idx < first_row or len(row) < 3:
                continue
            raw_word = row[2]
            if not raw_word or not isinstance(raw_word, str):
                continue
            word_str = raw_word.strip()
            if not word_str or word_str in ("Words", "Total:", "Correct:", "Percentage:"):
                continue

            norm = normalize_word(word_str)
            word_id = norm_to_id.get(norm)
            for col_idx in range(3, len(row)):
                cell_val = row[col_idx]
                if cell_val is None:
                    continue
                s_val = str(cell_val).strip()
                if s_val not in ("0", "1"):
                    continue
                correct = int(s_val)
                hdr = header_vals[col_idx] if col_idx < len(header_vals) else None
                test_date = parse_header_date(hdr, year, col_idx + 1)
                to_insert.append((word_id, word_str, year, sheet_name, test_date, correct))

    conn.executemany(
        """
        INSERT INTO historical_attempts (word_id, raw_word, year, sheet_name, test_date, correct)
        VALUES (?, ?, ?, ?, ?, ?)
        """,
        to_insert,
    )
    wb.close()
    return len(to_insert)


def copy_audio_files(target_audio_dir: Path) -> int:
    target_audio_dir.mkdir(parents=True, exist_ok=True)
    if not PARENT_AUDIO_DIR.exists():
        return 0
    copied = 0
    for mp3 in PARENT_AUDIO_DIR.glob("*.mp3"):
        shutil.copy2(mp3, target_audio_dir / mp3.name)
        copied += 1
    return copied


def copy_mw_cache(conn: sqlite3.Connection, target_audio_dir: Path) -> int:
    if not PARENT_DB_PATH.exists():
        return 0
    src = sqlite3.connect(str(PARENT_DB_PATH))
    src.row_factory = sqlite3.Row
    try:
        target_words = {
            (r["normalized"], r["level"]): r["id"]
            for r in conn.execute("SELECT id, normalized, level FROM words").fetchall()
        }
        rows = src.execute(
            """
            SELECT w.normalized, w.level, m.*
            FROM mw_cache m
            JOIN words w ON w.id = m.word_id
            """
        ).fetchall()

        copied = 0
        for r in rows:
            target_id = target_words.get((r["normalized"], r["level"]))
            if not target_id:
                continue
            af = r["audio_filename"]
            rel_audio: str | None = None
            if af and (target_audio_dir / f"{af}.mp3").exists():
                rel_audio = f"{af}.mp3"
            elif r["audio_local_path"]:
                candidate_name = Path(r["audio_local_path"]).name
                if (target_audio_dir / candidate_name).exists():
                    rel_audio = candidate_name

            conn.execute(
                """
                INSERT INTO mw_cache (
                    word_id, source, phonetic, alt_phonetics, syllables, part_of_speech,
                    etymology, definitions, examples, audio_filename, audio_local_path, fetched_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(word_id) DO UPDATE SET
                    source = excluded.source,
                    phonetic = excluded.phonetic,
                    alt_phonetics = excluded.alt_phonetics,
                    syllables = excluded.syllables,
                    part_of_speech = excluded.part_of_speech,
                    etymology = excluded.etymology,
                    definitions = excluded.definitions,
                    examples = excluded.examples,
                    audio_filename = excluded.audio_filename,
                    audio_local_path = excluded.audio_local_path,
                    fetched_at = excluded.fetched_at
                """,
                (
                    target_id,
                    r["source"],
                    r["phonetic"],
                    r["alt_phonetics"],
                    r["syllables"],
                    r["part_of_speech"],
                    r["etymology"],
                    r["definitions"],
                    r["examples"],
                    af,
                    rel_audio,
                    r["fetched_at"],
                ),
            )
            copied += 1
        return copied
    finally:
        src.close()


def copy_config(target_data_dir: Path, include_keys: bool = True) -> bool:
    target_cfg = target_data_dir / "config.json"
    default_cfg = {
        "collegiate_key": "",
        "medical_key": "",
        "tts_voice": "",
        "tts_rate": 0.95,
    }
    if include_keys and PARENT_CONFIG_PATH.exists():
        shutil.copy2(PARENT_CONFIG_PATH, target_cfg)
        return True
    target_cfg.write_text(json.dumps(default_cfg, indent=2), encoding="utf-8")
    return False


def main() -> None:
    parser = argparse.ArgumentParser(description="Prepare Spelling Bee 2027 Study Companion data.")
    parser.add_argument(
        "--output-data-dir",
        type=Path,
        default=STUDY_APP_DIR / "data",
        help="Target data directory to populate.",
    )
    parser.add_argument(
        "--no-keys",
        action="store_true",
        help="Do not copy API keys into config.json.",
    )
    args = parser.parse_args()

    data_dir = args.output_data_dir.resolve()
    data_dir.mkdir(parents=True, exist_ok=True)
    db_path = data_dir / "spelling_bee_study.db"
    audio_dir = data_dir / "audio_cache"

    mp3_count = copy_audio_files(audio_dir)

    with db_session(db_path) as conn:
        init_schema(conn)
        ins, upd = populate_words(conn)
        hist_count = populate_history(conn)
        mw_count = copy_mw_cache(conn, audio_dir)

    # Checkpoint WAL and switch to DELETE journal mode so DB is a clean single file
    chk = sqlite3.connect(str(db_path))
    try:
        chk.execute("PRAGMA wal_checkpoint(TRUNCATE)")
        chk.execute("PRAGMA journal_mode=DELETE")
        chk.commit()
    finally:
        chk.close()

    copied_keys = copy_config(data_dir, include_keys=not args.no_keys)

    # Print verification summary
    ver = sqlite3.connect(str(db_path))
    try:
        by_level = ver.execute("SELECT level, COUNT(*) FROM words GROUP BY level ORDER BY level").fetchall()
        new_2027 = ver.execute("SELECT COUNT(*) FROM words WHERE is_new_2027 = 1").fetchone()[0]
        new_lvl_flag = ver.execute(
            "SELECT word, is_new_2027 FROM words WHERE level = 'New 2027'"
        ).fetchall()
        reviewed = ver.execute("SELECT COUNT(*) FROM words WHERE is_reviewed = 1").fetchone()[0]
        abs_paths = ver.execute(
            "SELECT COUNT(*) FROM mw_cache WHERE audio_local_path LIKE '%:%' OR audio_local_path LIKE '%\\%'"
        ).fetchone()[0]
    finally:
        ver.close()

    print("=== Study Companion Data Preparation Summary ===")
    print(f"  Target data dir:       {data_dir}")
    print(f"  Words synced:          {ins} inserted, {upd} updated")
    print(f"  Words by level:        {by_level}")
    print(f"  New 2027 (flag=1):     {new_2027}")
    print(f"  Raw level='New 2027':  {new_lvl_flag}")
    print(f"  Reviewed words:        {reviewed}")
    print(f"  2024-25 hist attempts: {hist_count}")
    print(f"  MW cache rows copied:  {mw_count} (abs paths: {abs_paths})")
    print(f"  MP3 files copied:      {mp3_count}")
    print(f"  API keys copied:       {copied_keys}")


if __name__ == "__main__":
    main()
