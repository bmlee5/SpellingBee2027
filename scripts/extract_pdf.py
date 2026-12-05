"""Extract and validate all 2027 Words of the Champions from SpellingBee2027.pdf."""

from __future__ import annotations

import json
import re
import unicodedata
from collections import Counter
from pathlib import Path
import pymupdf

ROOT_DIR = Path(__file__).resolve().parent.parent
PDF_PATH = ROOT_DIR / "SpellingBee2027.pdf"
OUT_PATH = ROOT_DIR / "data" / "extracted_2027.json"

# Column x0 boundaries in the 3-column layout (page width = 432pt)
COL_BREAK_1 = 150.0
COL_BREAK_2 = 270.0

# Word Story pages (1-indexed PDF pages 83..95)
STORY_PAGES = {
    83: "boondoggle",
    84: "debunk",
    85: "discombobulate",
    86: "karaoke",
    87: "logodaedaly",
    88: "mondegreen",
    89: "panjandrum",
    90: "shindig",
    91: "blarney",
    92: "anorak",
    93: "malapropism",
    94: "brouhaha",
    95: "zugzwang",
}


def normalize_word(word: str) -> str:
    """Lowercase and strip diacritics for fuzzy cross-referencing."""
    s = unicodedata.normalize("NFKD", word.strip().lower())
    s = "".join(c for c in s if not unicodedata.combining(c))
    return s.replace("’", "'")


def fix_word_ligatures(text: str) -> str:
    """Fix FilsonProRegular ToUnicode ligature quirks in word list and gray callout spans."""
    return (
        text.replace("\ufb00", "ff")
        .replace("\ufb01", "fi")
        .replace("\ufb02", "fl")
        .replace("\ufb03", "ffi")
        .replace("\ufb04", "ffl")
        .replace("!", "ff")
    )


def fix_story_ligatures(text: str) -> str:
    """Fix FilsonProBook (Tc5) ligature quirks in Word Story pages."""
    text = (
        text.replace("\ufb00", "ff")
        .replace("\ufb01", "fi")
        .replace("\ufb02", "fl")
        .replace("\ufb03", "ffi")
        .replace("\ufb04", "ffl")
        .replace("%", "ffl")
    )
    # In Tc5, '!' inside a word (between letters) is 'ffi' (e.g., di!culties)
    text = re.sub(r"(?<=[A-Za-z])!(?=[A-Za-z])", "ffi", text)
    return text


def extract_level_pages(doc: pymupdf.Document, start_page: int, end_page: int, level_name: str) -> list[dict]:
    """Extract ordered words, alternate spellings, and inline PDF definitions for a page range (1-indexed)."""
    entries: list[dict] = []
    seen_in_level: set[str] = set()
    duplicates: list[tuple[int, str]] = []

    for page_num in range(start_page, end_page + 1):
        page = doc[page_num - 1]
        # Gray inline definition boxes have fill ~ (0.903, 0.907, 0.910)
        gray_rects = [
            dr["rect"]
            for dr in page.get_drawings()
            if dr.get("fill")
            and len(dr["fill"]) == 3
            and all(0.85 <= c <= 0.95 for c in dr["fill"])
            and dr["rect"].width > 40
            and dr["rect"].height > 10
        ]

        col_items: dict[int, list[tuple[float, str, str]]] = {0: [], 1: [], 2: []}

        text_dict = page.get_text("dict")
        for block in text_dict["blocks"]:
            if block["type"] != 0:
                continue
            for line in block["lines"]:
                for span in line["spans"]:
                    txt = span["text"].strip()
                    if not txt:
                        continue
                    # Word list items consistently use 8.0pt FilsonProRegular in color 197636
                    if round(span["size"], 1) == 8.0 and span["color"] == 197636:
                        x0, y0 = span["bbox"][0], span["bbox"][1]
                        col = 0 if x0 < COL_BREAK_1 else (1 if x0 < COL_BREAK_2 else 2)
                        cleaned = fix_word_ligatures(txt)
                        # Tc11 char 0x24 (/f_j) extracts as 'f' in PyMuPDF on page 25 for 'fjeld'
                        if cleaned == "feld" and page_num == 25:
                            cleaned = "fjeld"
                        col_items[col].append((y0, "word", cleaned))

        for rect in gray_rects:
            col = 0 if rect.x0 < COL_BREAK_1 else (1 if rect.x0 < COL_BREAK_2 else 2)
            def_text = " ".join(page.get_text("text", clip=rect).split())
            def_text = fix_word_ligatures(def_text)
            if def_text:
                col_items[col].append((rect.y0, "def", def_text))

        for col in (0, 1, 2):
            col_items[col].sort(key=lambda item: item[0])
            for _, kind, val in col_items[col]:
                if kind == "def":
                    if entries:
                        entries[-1]["pdf_definition"] = val
                    continue

                if val.startswith("OR "):
                    if entries:
                        alt_raw = val[3:].strip()
                        alt_clean = alt_raw.rstrip("*").strip()
                        entries[-1]["alt_spellings"].append({"display": alt_raw, "word": alt_clean})
                    continue

                display_word = val
                clean_word = val.rstrip("*").strip()
                norm = normalize_word(clean_word)

                # Deduplicate exact duplicates within the same level (e.g., 'brace' appears twice on p.8)
                if norm in seen_in_level and level_name != "New 2027":
                    duplicates.append((page_num, clean_word))
                    continue
                seen_in_level.add(norm)

                entries.append(
                    {
                        "word": clean_word,
                        "display_word": display_word,
                        "normalized": norm,
                        "level": level_name,
                        "page": page_num,
                        "alt_spellings": [],
                        "pdf_definition": None,
                        "is_new_2027": False,
                        "word_story": None,
                    }
                )

    if duplicates:
        print(f"  [{level_name}] Skipped {len(duplicates)} duplicate(s): {duplicates}")
    return entries


def extract_word_stories(doc: pymupdf.Document) -> dict[str, str]:
    """Extract the 13 full-page Word Stories (pages 83..95)."""
    stories: dict[str, str] = {}
    for page_num, target_word in STORY_PAGES.items():
        page = doc[page_num - 1]
        lines = []
        for block in page.get_text("dict")["blocks"]:
            if block["type"] != 0:
                continue
            for line in block["lines"]:
                line_txt = "".join(span["text"] for span in line["spans"]).strip()
                if not line_txt:
                    continue
                # Skip standalone page number
                if line_txt == str(page_num):
                    continue
                lines.append((line["bbox"][1], fix_story_ligatures(line_txt)))
        lines.sort(key=lambda t: t[0])
        # Group into readable paragraphs while skipping duplicate title line
        story_text = "\n".join(t for _, t in lines)
        stories[normalize_word(target_word)] = story_text
    return stories


def main() -> None:
    pymupdf.TOOLS.mupdf_display_errors(False)
    doc = pymupdf.open(str(PDF_PATH))

    one_bee = extract_level_pages(doc, 7, 17, "One Bee")
    two_bee = extract_level_pages(doc, 18, 37, "Two Bee")
    three_bee = extract_level_pages(doc, 39, 49, "Three Bee")
    new_2027 = extract_level_pages(doc, 51, 56, "New 2027")
    stories = extract_word_stories(doc)

    main_words = one_bee + two_bee + three_bee
    by_norm: dict[str, dict] = {w["normalized"]: w for w in main_words}

    # Mark New 2027 words and capture any New-only additions (e.g., amphioxus)
    new_only_added: list[str] = []
    for nw in new_2027:
        match = by_norm.get(nw["normalized"])
        if match:
            match["is_new_2027"] = True
            # Merge any alt_spellings from the New list not already present
            existing_alts = {a["word"].lower() for a in match["alt_spellings"]}
            for alt in nw["alt_spellings"]:
                if alt["word"].lower() not in existing_alts:
                    match["alt_spellings"].append(alt)
                    existing_alts.add(alt["word"].lower())
        else:
            nw["is_new_2027"] = True
            nw["level"] = "New 2027"
            main_words.append(nw)
            by_norm[nw["normalized"]] = nw
            new_only_added.append(nw["word"])

    # Attach Word Stories
    for norm_key, story_text in stories.items():
        if norm_key in by_norm:
            by_norm[norm_key]["word_story"] = story_text

    # Assign stable sort_order
    for idx, w in enumerate(main_words, start=1):
        w["sort_order"] = idx

    # Validation checks
    bad_chars = re.compile(r'[!"#$%0-9\ufb00-\ufb06]')
    bad_words = [w["word"] for w in main_words if bad_chars.search(w["word"]) or len(w["word"]) > 45]
    assert not bad_words, f"Found invalid extracted words: {bad_words}"

    level_counts = Counter(w["level"] for w in main_words)
    new_count = sum(1 for w in main_words if w["is_new_2027"])
    def_count = sum(1 for w in main_words if w["pdf_definition"])
    story_count = sum(1 for w in main_words if w["word_story"])

    print("=== Extraction Summary ===")
    print(f"  One Bee:        {level_counts['One Bee']}")
    print(f"  Two Bee:        {level_counts['Two Bee']}")
    print(f"  Three Bee:      {level_counts['Three Bee']}")
    if level_counts["New 2027"]:
        print(f"  New-only:       {level_counts['New 2027']} ({new_only_added})")
    print(f"  Total unique:   {len(main_words)}")
    print(f"  New for 2027:   {new_count} (PDF section entries: {len(new_2027)})")
    print(f"  PDF inline defs:{def_count}")
    print(f"  Word Stories:   {story_count}")

    OUT_PATH.parent.mkdir(parents=True, exist_ok=True)
    OUT_PATH.write_text(json.dumps(main_words, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Saved -> {OUT_PATH}")


if __name__ == "__main__":
    main()
