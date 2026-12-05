"""Initialize the SQLite database with 2027 extracted words and 2024-2025 history idempotently."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

from app.db import db_session, init_schema  # noqa: E402
from scripts.extract_pdf import OUT_PATH as EXTRACTED_PATH, main as run_extract  # noqa: E402
from scripts.import_history import import_history  # noqa: E402


def load_2027_words() -> None:
    if not EXTRACTED_PATH.exists():
        run_extract()

    items = json.loads(EXTRACTED_PATH.read_text(encoding="utf-8"))

    with db_session() as conn:
        init_schema(conn)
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
                    INSERT INTO words (word, display_word, normalized, level, is_new_2027, alt_spellings, pdf_definition, word_story, sort_order)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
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

    print(f"Words synced: {inserted} inserted, {updated} updated.")


def main() -> None:
    load_2027_words()
    import_history(clear_existing=True)


if __name__ == "__main__":
    main()
