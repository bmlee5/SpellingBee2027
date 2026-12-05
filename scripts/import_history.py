"""Import 2024 and 2025 test attempts from Spelling Bee Test.xlsx into SQLite."""

from __future__ import annotations

import datetime as dt
import re
import sys
from pathlib import Path
import openpyxl

ROOT_DIR = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT_DIR))

from app.db import db_session, init_schema, normalize_word  # noqa: E402

XLSX_PATH = ROOT_DIR / "Spelling Bee Test.xlsx"

# Sheet configuration: (sheet_name, year, header_row, first_word_row)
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
        # Excel serial date (1899-12-30 epoch)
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


def import_history(clear_existing: bool = True) -> dict[str, int]:
    if not XLSX_PATH.exists():
        print(f"Workbook not found at {XLSX_PATH}; skipping history import.")
        return {"imported": 0, "matched_attempts": 0}

    wb = openpyxl.load_workbook(str(XLSX_PATH), data_only=True, read_only=True)

    with db_session() as conn:
        init_schema(conn)
        if clear_existing:
            conn.execute("DELETE FROM historical_attempts")

        # Build lookup of normalized 2027 word -> word_id
        word_rows = conn.execute("SELECT id, word, normalized FROM words").fetchall()
        norm_to_id: dict[str, int] = {}
        for r in word_rows:
            norm_to_id.setdefault(r["normalized"], r["id"])
            # Also handle slash words like fractur/fraktur
            if "/" in r["normalized"]:
                for part in r["normalized"].split("/"):
                    norm_to_id.setdefault(part.strip(), r["id"])

        to_insert: list[tuple[int | None, str, int, str, str, int]] = []
        matched_attempts = 0
        unique_hist_words: set[str] = set()
        matched_2027_ids: set[int] = set()

        for sheet_name, year, header_row, first_row in SHEET_SPECS:
            if sheet_name not in wb.sheetnames:
                continue
            ws = wb[sheet_name]
            rows_iter = ws.iter_rows(values_only=True)
            header_vals: tuple = ()
            for r_idx, row in enumerate(rows_iter, start=1):
                if r_idx == header_row:
                    header_vals = row
                if r_idx < first_row:
                    continue
                if len(row) < 3:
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
                    unique_hist_words.add(norm)
                    if word_id is not None:
                        matched_attempts += 1
                        matched_2027_ids.add(word_id)

        conn.executemany(
            """
            INSERT INTO historical_attempts (word_id, raw_word, year, sheet_name, test_date, correct)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            to_insert,
        )

    wb.close()
    print("=== Historical Import Summary ===")
    print(f"  Total 2024-2025 attempts imported: {len(to_insert)}")
    print(f"  Unique historical words tested:    {len(unique_hist_words)}")
    print(f"  Attempts matched to 2027 list:     {matched_attempts}")
    print(f"  Unique 2027 words with history:    {len(matched_2027_ids)}")
    return {
        "imported": len(to_insert),
        "matched_attempts": matched_attempts,
        "matched_2027_words": len(matched_2027_ids),
    }


if __name__ == "__main__":
    import_history()
