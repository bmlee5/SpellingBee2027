"""Export 2027 Spelling Bee progress to an Excel (.xlsx) workbook matching the parent's format."""

from __future__ import annotations

import io
import sqlite3
from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter


HEADER_FILL = PatternFill(start_color="FEF3C7", end_color="FEF3C7", fill_type="solid")
SUBHEADER_FILL = PatternFill(start_color="F5F5F4", end_color="F5F5F4", fill_type="solid")
BOLD_FONT = Font(bold=True)
HEADER_FONT = Font(bold=True, color="1C1917")


def _write_tab(ws, words: list[sqlite3.Row], sessions_in_tab: list[tuple[int, str]], attempts_map: dict[tuple[int, int], int]) -> None:
    last_row = max(5, 4 + len(words))
    last_col_letter = get_column_letter(max(4, 3 + len(sessions_in_tab)))

    # Summary rows 1-3 (mirrors original Spelling Bee Test.xlsx)
    ws["A1"] = f"=SUM(D1:{last_col_letter}1)"
    ws["B1"] = "Total Tested"
    ws["C1"] = "Total:"

    ws["A2"] = f"=SUM(D2:{last_col_letter}2)"
    ws["B2"] = "Total Correct"
    ws["C2"] = "Correct:"

    ws["A3"] = f'=COUNTIF(A5:A{last_row}, ">=0")'
    ws["B3"] = "Unique Tested"
    ws["C3"] = "Percentage:"

    ws["A4"] = "% per Word"
    ws["B4"] = "Correct Count"
    ws["C4"] = "Words"

    for col_idx in range(1, 4):
        ws.cell(row=4, column=col_idx).font = HEADER_FONT
        ws.cell(row=4, column=col_idx).fill = HEADER_FILL
    for r in range(1, 4):
        ws.cell(row=r, column=2).font = BOLD_FONT
        ws.cell(row=r, column=3).font = BOLD_FONT
        ws.cell(row=r, column=1).fill = SUBHEADER_FILL

    # Session columns starting at D (column 4)
    for offset, (sid, label) in enumerate(sessions_in_tab):
        col = 4 + offset
        col_letter = get_column_letter(col)
        ws.cell(row=1, column=col, value=f'=COUNTIF({col_letter}5:{col_letter}{last_row}, ">-1")')
        ws.cell(row=2, column=col, value=f'=COUNTIF({col_letter}5:{col_letter}{last_row}, ">0")')
        pct_cell = ws.cell(row=3, column=col, value=f"=IF({col_letter}1>0, {col_letter}2/{col_letter}1, 0)")
        pct_cell.number_format = "0.0%"

        hdr_cell = ws.cell(row=4, column=col, value=label)
        hdr_cell.font = HEADER_FONT
        hdr_cell.fill = HEADER_FILL
        hdr_cell.alignment = Alignment(horizontal="center")
        ws.column_dimensions[col_letter].width = max(13, len(label) + 2)

    # Word rows starting at row 5
    for idx, w in enumerate(words):
        r = 5 + idx
        word_id = w["id"]

        pct_w = ws.cell(
            row=r,
            column=1,
            value=f'=IF(COUNTIF(D{r}:{last_col_letter}{r}, ">-1")>0, COUNTIF(D{r}:{last_col_letter}{r}, ">0")/COUNTIF(D{r}:{last_col_letter}{r}, ">-1"), "N/A")',
        )
        pct_w.number_format = "0%"
        ws.cell(row=r, column=2, value=f"=SUM(D{r}:{last_col_letter}{r})")
        ws.cell(row=r, column=3, value=w["word"])

        for offset, (sid, _) in enumerate(sessions_in_tab):
            val = attempts_map.get((word_id, sid))
            if val is not None:
                c = ws.cell(row=r, column=4 + offset, value=val)
                c.alignment = Alignment(horizontal="center")

    ws.column_dimensions["A"].width = 13
    ws.column_dimensions["B"].width = 14
    ws.column_dimensions["C"].width = 24
    ws.freeze_panes = "D5"


def export_workbook_bytes(conn: sqlite3.Connection) -> bytes:
    """Build and serialize the 2027 Excel progress workbook."""
    wb = Workbook()
    # Remove default blank sheet after adding ours
    default_ws = wb.active

    # Load all 2027 sessions & attempts
    sessions = conn.execute(
        "SELECT id, session_date FROM sessions ORDER BY session_date ASC, id ASC"
    ).fetchall()

    # Disambiguate multiple sessions on the same date
    date_counts: dict[str, int] = {}
    session_labels: dict[int, str] = {}
    for s in sessions:
        d = s["session_date"]
        date_counts[d] = date_counts.get(d, 0) + 1
        session_labels[s["id"]] = d if date_counts[d] == 1 else f"{d} #{date_counts[d]}"

    # Keep latest attempt per (word_id, session_id)
    att_rows = conn.execute(
        "SELECT word_id, session_id, correct FROM attempts ORDER BY id ASC"
    ).fetchall()
    attempts_map: dict[tuple[int, int], int] = {}
    sessions_with_words: dict[int, set[int]] = {}
    for a in att_rows:
        attempts_map[(a["word_id"], a["session_id"])] = a["correct"]
        sessions_with_words.setdefault(a["session_id"], set()).add(a["word_id"])

    tab_specs = [
        ("2027-One Bee", "SELECT id, word FROM words WHERE level = 'One Bee' ORDER BY sort_order ASC"),
        ("2027-Two Bee", "SELECT id, word FROM words WHERE level = 'Two Bee' ORDER BY sort_order ASC"),
        ("2027-Three Bee", "SELECT id, word FROM words WHERE level = 'Three Bee' ORDER BY sort_order ASC"),
        ("2027-New 2027", "SELECT id, word FROM words WHERE is_new_2027 = 1 ORDER BY normalized ASC"),
    ]

    school_words = conn.execute(
        "SELECT id, word FROM words WHERE level = 'School' ORDER BY sort_order ASC"
    ).fetchall()
    if school_words:
        tab_specs.append(("2027-School", "SELECT id, word FROM words WHERE level = 'School' ORDER BY sort_order ASC"))

    for tab_name, query in tab_specs:
        words = conn.execute(query).fetchall()
        word_ids = {w["id"] for w in words}
        sessions_in_tab = [
            (s["id"], session_labels[s["id"]])
            for s in sessions
            if sessions_with_words.get(s["id"], set()) & word_ids
        ]
        ws = wb.create_sheet(title=tab_name)
        _write_tab(ws, words, sessions_in_tab, attempts_map)

    wb.remove(default_ws)
    buf = io.BytesIO()
    wb.save(buf)
    buf.seek(0)
    return buf.getvalue()
