"""Export 2027 Spelling Bee study review progress to an Excel (.xlsx) workbook."""

from __future__ import annotations

import io
import sqlite3
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill

from app.db import get_overview_stats

HEADER_FILL = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid")
SUBHEADER_FILL = PatternFill(start_color="F5F5F4", end_color="F5F5F4", fill_type="solid")
HEADER_FONT = Font(bold=True, color="1C1917")
BOLD_FONT = Font(bold=True)


def _write_summary_sheet(ws, stats: dict) -> None:
    ws.title = "Summary"
    headers = ["Level", "Total Words", "Reviewed", "Remaining", "Reviewed %"]
    for col_idx, h in enumerate(headers, start=1):
        c = ws.cell(row=1, column=col_idx, value=h)
        c.font = HEADER_FONT
        c.fill = HEADER_FILL
        if col_idx > 1:
            c.alignment = Alignment(horizontal="right")

    rows_data = list(stats.get("levels") or [])
    if stats.get("new_2027"):
        rows_data.append(stats["new_2027"])

    row_idx = 2
    for item in rows_data:
        ws.cell(row=row_idx, column=1, value=item["level"])
        ws.cell(row=row_idx, column=2, value=item["total_words"])
        ws.cell(row=row_idx, column=3, value=item["reviewed_count"])
        ws.cell(row=row_idx, column=4, value=item["unreviewed_count"])
        pct_cell = ws.cell(row=row_idx, column=5, value=item["reviewed_pct"])
        pct_cell.number_format = "0.0%"
        row_idx += 1

    ov = stats["overall"]
    for col_idx in range(1, 6):
        ws.cell(row=row_idx, column=col_idx).fill = SUBHEADER_FILL
        ws.cell(row=row_idx, column=col_idx).font = BOLD_FONT
    ws.cell(row=row_idx, column=1, value="Overall")
    ws.cell(row=row_idx, column=2, value=ov["total_words"])
    ws.cell(row=row_idx, column=3, value=ov["reviewed_count"])
    ws.cell(row=row_idx, column=4, value=ov["unreviewed_count"])
    ov_pct = ws.cell(row=row_idx, column=5, value=ov["reviewed_pct"])
    ov_pct.number_format = "0.0%"

    ws.column_dimensions["A"].width = 18
    ws.column_dimensions["B"].width = 14
    ws.column_dimensions["C"].width = 14
    ws.column_dimensions["D"].width = 14
    ws.column_dimensions["E"].width = 14
    ws.freeze_panes = "A2"


def _write_level_sheet(ws, words: list[sqlite3.Row]) -> None:
    headers = ["Reviewed", "Reviewed Date", "Word", "Starred", "2024-25 History", "Notes"]
    for col_idx, h in enumerate(headers, start=1):
        c = ws.cell(row=1, column=col_idx, value=h)
        c.font = HEADER_FONT
        c.fill = HEADER_FILL

    for idx, w in enumerate(words, start=2):
        ws.cell(row=idx, column=1, value="Yes" if w["is_reviewed"] else "No")
        ws.cell(row=idx, column=2, value=w["reviewed_at"] or "")
        ws.cell(row=idx, column=3, value=w["word"])
        ws.cell(row=idx, column=4, value="Yes" if w["is_starred"] else "")
        total_h = w["total_hist"] or 0
        correct_h = w["correct_hist"] or 0
        ws.cell(row=idx, column=5, value=f"{correct_h}/{total_h}" if total_h > 0 else "")
        ws.cell(row=idx, column=6, value=w["notes"] or "")

    ws.column_dimensions["A"].width = 11
    ws.column_dimensions["B"].width = 20
    ws.column_dimensions["C"].width = 24
    ws.column_dimensions["D"].width = 10
    ws.column_dimensions["E"].width = 16
    ws.column_dimensions["F"].width = 38
    ws.freeze_panes = "A2"


def export_workbook_bytes(conn: sqlite3.Connection) -> bytes:
    """Build and serialize the 2027 study progress Excel workbook."""
    wb = Workbook()
    summary_ws = wb.active
    stats = get_overview_stats(conn)
    _write_summary_sheet(summary_ws, stats)

    base_sql = """
        WITH hist_stats AS (
            SELECT word_id, COUNT(*) AS total_hist, SUM(correct) AS correct_hist
            FROM historical_attempts
            WHERE word_id IS NOT NULL
            GROUP BY word_id
        )
        SELECT w.word, w.is_reviewed, w.reviewed_at, w.is_starred, w.notes,
               COALESCE(h.total_hist, 0) AS total_hist,
               COALESCE(h.correct_hist, 0) AS correct_hist
        FROM words w
        LEFT JOIN hist_stats h ON h.word_id = w.id
    """

    tab_specs = [
        ("One Bee", base_sql + " WHERE w.level = 'One Bee' ORDER BY w.sort_order ASC, w.id ASC"),
        ("Two Bee", base_sql + " WHERE w.level = 'Two Bee' ORDER BY w.sort_order ASC, w.id ASC"),
        ("Three Bee", base_sql + " WHERE w.level = 'Three Bee' ORDER BY w.sort_order ASC, w.id ASC"),
        ("New 2027", base_sql + " WHERE w.is_new_2027 = 1 ORDER BY w.normalized ASC, w.id ASC"),
    ]

    school_words = conn.execute(
        base_sql + " WHERE w.level = 'School' ORDER BY w.sort_order ASC, w.id ASC"
    ).fetchall()
    if school_words:
        tab_specs.append(("School", ""))

    for tab_name, query in tab_specs:
        rows = school_words if tab_name == "School" else conn.execute(query).fetchall()
        ws = wb.create_sheet(title=tab_name)
        _write_level_sheet(ws, rows)

    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf.getvalue()
