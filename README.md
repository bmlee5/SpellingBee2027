# Spelling Bee 2027 · Pronouncer Console & Study Companion

This repository contains two local applications built around the official **2027 Scripps *Words of the Champions*** study guide:

1. **Parent Pronouncer Console** (root folder) — a local web app built for parent-led oral Spelling Bee practice, simulating a real competition stage with one-click Merriam-Webster human audio, official stage prompts, spaced review of missed words, 2024–2025 history carry-over, and one-click Excel export.
2. **Student Study Companion** (`study_app/`) — a standalone Windows desktop app (`pywebview` + FastAPI packaged with PyInstaller) designed for independent student study, with **Practice** (listen-and-type self-quiz), **Word Bank** (auto-checked `Reviewed` tracking), **Progress**, and **Settings**, requiring no Python installation on the student's PC.

---

## Features

- **Complete 2027 Word Bank (`scripts/extract_pdf.py`):**
  - Extracts all **3,992** unique words across **One Bee** (1,000), **Two Bee** (1,999), **Three Bee** (992), and **New 2027** (503) directly from `SpellingBee2027.pdf`, cleanly decoding FilsonPro font ligatures (`ff`, `fi`, `fl`, `ffi`, `ffl`, `fj`).
  - Preserves alternate spellings (`OR ...*`), **84** inline PDF definitions, and all **13** full-page **Word Stories**.
- **2024–2025 History Import (`scripts/import_history.py`):**
  - Imports prior test attempts from `Spelling Bee Test.xlsx` and cross-references overlapping 2027 words so you immediately see past accuracy and previously missed words.
- **Merriam-Webster Dictionary API v3 + Local Cache (`app/mw_client.py`):**
  - Integrates **Collegiate Dictionary** and **Medical Dictionary** APIs for authentic human MP3 pronunciations, phonetic respellings, syllable breaks, parts of speech, language of origin (etymology), definitions, and example sentences.
  - Automatically caches every JSON lookup and MP3 file locally (`data/spelling_bee.db` and `data/audio_cache/`) so repeated practice uses zero extra API quota.
  - Falls back smoothly to your browser's speech synthesis (`Web Speech API`) for Unabridged-only words or offline practice.
- **Parent Pronouncer Console (`Practice` Tab):**
  - Smart session builder: **Smart Mix** (blends 2027 missed words, 2024–25 missed words, and untested words), **Untested First**, **Missed in 2027**, **Missed in 2024–25**, **Random**, and **Alphabetical (A–Z)**.
  - Official Bee Stage Card ready for every question (*"Definition?"*, *"Part of speech?"*, *"Language of origin?"*, *"Use it in a sentence?"*, *"Alternate pronunciations?"*).
  - Fast 1-key scoring, mistake notes, undo, skip, and automatic background pre-fetching of the next word.
- **Word Bank & Custom List Import (`Word Bank` Tab):**
  - Search, filter by level/status (`Untested`, `Needs Review`, `Missed in 2024–25`, `Never Tested (2024–27)`, `Starred`), star words, save parent memory notes, navigate with top & bottom pagination (auto-scrolling back to the top on page change), and import the **450-word School Spelling Bee Study List** (or any custom list).
- **Progress Tracking & Excel Export (`Progress` Tab & `app/exporter.py`):**
  - Per-level mastery cards, expandable session-by-session word logs, and **1-click Export to Excel (`.xlsx`)** in the date-column format with `SUM`/`COUNTIF` summary formulas.

---

## Project Structure

```text
SpellingBee/
├── app/
│   ├── __init__.py
│   ├── db.py              # SQLite schema, stats queries, and smart selection strategies
│   ├── exporter.py        # .xlsx progress workbook generator
│   ├── mw_client.py       # Merriam-Webster Collegiate + Medical API v3 client & cache
│   ├── server.py          # FastAPI backend & REST API
│   └── static/
│       ├── index.html     # Single-page frontend
│       ├── styles.css
│       └── app.js
├── data/
│   └── config.example.json # Template for local Settings (copy/auto-created as config.json)
├── scripts/
│   ├── extract_pdf.py     # Extracts & validates words/stories from SpellingBee2027.pdf
│   ├── import_history.py  # Imports 2024–2025 attempts from Spelling Bee Test.xlsx
│   └── init_db.py         # Idempotent DB setup + extraction + history import
├── requirements.txt
├── start.bat              # Windows 1-click launcher
├── study_app/             # Standalone Student Study Companion (Windows Desktop App)
│   ├── app/
│   │   ├── __init__.py
│   │   ├── db.py          # Study DB schema, Reviewed tracking, Practice sessions & stats
│   │   ├── exporter.py    # Summary + per-level .xlsx study & practice export
│   │   ├── mw_client.py   # Portable Merriam-Webster v3 client & relative audio cache
│   │   ├── paths.py       # Source vs frozen PyInstaller path resolution
│   │   ├── server.py      # FastAPI backend & REST API
│   │   └── static/        # Practice, Word Bank, Progress, Settings SPA
│   ├── scripts/
│   │   └── prepare_data.py # Populates study DB, history, cached audio & config
│   ├── desktop.py         # Native Edge WebView2 window launcher + Save As API
│   ├── build_windows_app.ps1 # Builds .exe, full .zip, and update-only .zip
│   └── requirements.txt
└── README.md
```

---

## Setup Instructions (Windows)

### 1. Prerequisites
- Python **3.11+** (tested on Python 3.12)

### 2. Create Virtual Environment & Install Dependencies
```powershell
python -m venv .venv
.\.venv\Scripts\pip.exe install -r requirements.txt
```

### 3. Add Your Local Word List PDF (and Optional Past Spreadsheet)
Place your local files in the project root (these files are gitignored and never committed):
- `SpellingBee2027.pdf` — official 2027 *Words of the Champions* PDF *(required for extraction)*
- `Spelling Bee Test.xlsx` — optional 2024–2025 tracking spreadsheet to import prior history

### 4. Initialize the Local Database
```powershell
.\.venv\Scripts\python.exe scripts\init_db.py
```
This extracts the 2027 words into `data/extracted_2027.json`, creates `data/spelling_bee.db`, and imports any matching 2024–2025 history.

### 5. Launch the App
Double-click **`start.bat`** (or run):
```powershell
.\.venv\Scripts\python.exe -m uvicorn app.server:app --host 127.0.0.1 --port 8765
```
Then open `http://127.0.0.1:8765` in your browser.

---

## Student Study Companion (`study_app/`)

The `study_app/` application lets a student independently study the 2027 word list in a native Windows desktop window (`SpellingBee2027Study.exe`) without needing Python installed:

- **Practice (Default Tab — Listen & Type Quiz):** Select a level (`One Bee`, `Two Bee`, `Three Bee`, `New 2027`, `School`, `Missed Review`, `All 2027`), word selection strategy, and session size. Each word stays hidden (with spellcheck disabled, phonetics/syllables/notes hidden, and word occurrences masked as `_____` in definitions and examples) until typed correctly or revealed with **Show Answer**. Uses first-try scoring (case- and accent-insensitive, accepting official alternate spellings), lets the student retry after a miss, and automatically marks practiced words as **Reviewed**. Shortcuts: `Enter` (Check / Next), `Alt+P` (Play), `Alt+R` (Slow), `Alt+H` (Show Answer).
- **Word Bank:** Filter by level, A–Z bar, search, or status (`Not Reviewed`, `Reviewed`, `Untested in 2027`, `Needs Review`, `Any Miss in 2027`, `Mastered in 2027`, `Missed in 2024–25`, `Never Tested`, `Starred Only`), launch **Quiz Filtered Words**, and navigate with top & bottom pagination that auto-scrolls to the top on page change. Playing pronunciation or opening a word's definition automatically marks **Reviewed**, and the checkbox or modal toggle lets the student check/uncheck manually.
- **Progress:** Displays an overall coverage bar, per-level cards with reviewed count, percentage, practiced count, and 2027 accuracy, expandable **Recent 2027 Practice Sessions** (with session delete), **Imported 2024–2025 History**, and Excel export.
- **Settings:** Same Merriam-Webster API key management, speech voice/speed fallback, offline pre-caching (`Pre-cache Next 50 Words`), and `.db`/`.xlsx` backup tools.

### Building the Standalone Windows App

After initializing the root database (`scripts\init_db.py`), build the portable Windows distribution from `study_app\`:

```powershell
powershell -ExecutionPolicy Bypass -File .\study_app\build_windows_app.ps1
```

This creates an isolated `study_app\.venv`, populates `study_app\data\`, bundles `SpellingBee2027Study.exe` via PyInstaller, and outputs two archives in `study_app\dist\`:
- **`SpellingBee2027Study.zip`** — full portable package for first-time setup on another Windows PC (extract the folder and double-click `SpellingBee2027Study.exe`; click **More info → Run anyway** if Windows SmartScreen prompts on first launch).
- **`SpellingBee2027Study_UpdateOnly.zip`** — contains only `SpellingBee2027Study.exe`, `_internal\`, and `README.txt` (no `data\` folder). Extract over an existing installation while the app is closed to update features without overwriting the student's progress.

---

## Merriam-Webster API Setup (Optional, Free)

1. Register a free developer account at [dictionaryapi.com](https://dictionaryapi.com/) and request two free keys:
   - **Key 1:** **Merriam-Webster's Collegiate® Dictionary** *(covers most words + human MP3 audio)*
   - **Key 2:** **Merriam-Webster's Medical Dictionary** *(covers tough Two/Three Bee medical & science terms)*
2. Open the app's **Settings** tab, paste both keys, and click **Save & Test Keys**.
3. Your keys are stored locally in `data/config.json` (gitignored). You can also use **Pre-cache Next 50 Words** in Settings to download dictionary data and audio ahead of time for offline practice.

---

## Keyboard Shortcuts (During Active Oral Test)

| Key | Action |
| :--- | :--- |
| `Space` | Play pronunciation audio |
| `R` | Slow replay (`0.72x`) |
| `1` | Mark **Correct** |
| `0` | Mark **Missed** |
| `S` | **Skip** word without recording |
| `Z` | **Undo** last recorded attempt |

*(Shortcuts automatically pause while typing in the Mistake Note input.)*

---

## Privacy & Gitignore

All personal data, API keys, copyrighted word-list PDFs, downloaded audio, build outputs, and local databases stay strictly on your machine and are excluded from version control via `.gitignore`:
- `data/config.json` & `study_app/data/config.json`
- `data/spelling_bee.db*`, `study_app/data/*.db*`, `data/audio_cache/`, & `study_app/data/audio_cache/`
- `data/extracted_2027.json`
- `SpellingBee2027.pdf` & `*.xlsx`
- `study_app/.venv/`, `study_app/build/`, `study_app/dist/`, & `study_app/*.spec`
