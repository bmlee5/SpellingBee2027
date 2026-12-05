"""Merriam-Webster Dictionary API v3 client, markup cleaner, and local cache."""

from __future__ import annotations

import json
import re
import sqlite3
import unicodedata
from datetime import datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

import requests

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
CONFIG_PATH = DATA_DIR / "config.json"
AUDIO_CACHE_DIR = DATA_DIR / "audio_cache"

DEFAULT_CONFIG = {
    "collegiate_key": "",
    "medical_key": "",
    "tts_voice": "",
    "tts_rate": 0.95,
}


def load_config() -> dict[str, Any]:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not CONFIG_PATH.exists():
        CONFIG_PATH.write_text(json.dumps(DEFAULT_CONFIG, indent=2), encoding="utf-8")
        return dict(DEFAULT_CONFIG)
    try:
        data = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        merged = dict(DEFAULT_CONFIG)
        merged.update(data)
        return merged
    except Exception:
        return dict(DEFAULT_CONFIG)


def save_config(updates: dict[str, Any]) -> dict[str, Any]:
    cfg = load_config()
    for k in ("collegiate_key", "medical_key", "tts_voice", "tts_rate"):
        if k in updates and updates[k] is not None:
            cfg[k] = updates[k].strip() if isinstance(updates[k], str) else updates[k]
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    CONFIG_PATH.write_text(json.dumps(cfg, indent=2), encoding="utf-8")
    return cfg


def clean_mw_markup(text: str) -> str:
    """Strip Merriam-Webster inline formatting tokens into clean readable prose."""
    if not text:
        return ""
    s = text
    # Remove cross-reference blocks like {dx}...{/dx} or {dx_def}...{/dx_def}
    s = re.sub(r"\{dx(?:_def|_ety)?\}.*?\{/dx(?:_def|_ety)?\}", "", s)
    s = re.sub(r"\{ma\}.*?\{/ma\}", "", s)
    # Replace quote/dash/colon tokens
    s = s.replace("{bc}", ": ")
    s = s.replace("{ldquo}", "“").replace("{rdquo}", "”")
    # Link/synonym tags: {a_link|word}, {d_link|word|target}, {et_link|word|target}, {sx|word||}
    s = re.sub(r"\{(?:a_link|d_link|et_link|i_link|dxt|sx)\|([^|}]+)(?:\|[^}]*)?\}", r"\1", s)
    # Formatting wrappers like {it}, {/it}, {wi}, {/wi}, {b}, {/b}, {sc}, {/sc}, {inf}, {sup}
    s = re.sub(r"\{/?(?:it|wi|b|sc|inf|sup|phrase|gloss|parahw|qword|mat)\}", "", s)
    # Any remaining {token}
    s = re.sub(r"\{[^}]+\}", "", s)
    s = re.sub(r"\s+", " ", s).strip()
    if s.startswith(": "):
        s = s[2:].strip()
    return s


def build_audio_url(audio_filename: str) -> str:
    """Build official Merriam-Webster v3 MP3 URL from audio filename."""
    if audio_filename.startswith("bix"):
        subdir = "bix"
    elif audio_filename.startswith("gg"):
        subdir = "gg"
    elif not audio_filename[0].isalpha():
        subdir = "number"
    else:
        subdir = audio_filename[0].lower()
    return f"https://media.merriam-webster.com/audio/prons/en/us/mp3/{subdir}/{audio_filename}.mp3"


def _strip_accents(word: str) -> str:
    nfkd = unicodedata.normalize("NFKD", word)
    return "".join(c for c in nfkd if not unicodedata.combining(c))


def _query_mw_endpoint(ref: str, word: str, api_key: str) -> list[dict[str, Any]]:
    if not api_key:
        return []
    url = f"https://www.dictionaryapi.com/api/v3/references/{ref}/json/{quote(word)}?key={quote(api_key)}"
    resp = requests.get(url, timeout=8)
    resp.raise_for_status()
    data = resp.json()
    if isinstance(data, list):
        return [item for item in data if isinstance(item, dict)]
    return []


def _extract_examples(entry: dict[str, Any], limit: int = 3) -> list[str]:
    examples: list[str] = []

    def walk(node: Any) -> None:
        if len(examples) >= limit:
            return
        if isinstance(node, dict):
            if "t" in node and isinstance(node["t"], str):
                cleaned = clean_mw_markup(node["t"])
                if cleaned and cleaned not in examples:
                    examples.append(cleaned)
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(entry.get("def", []))
    return examples[:limit]


def _pick_best_entry(entries: list[dict[str, Any]], target_word: str) -> dict[str, Any] | None:
    if not entries:
        return None
    norm_target = _strip_accents(target_word.lower()).replace("’", "'")
    # Prefer exact headword match (stripping MW '*' syllable markers)
    for e in entries:
        hw = e.get("hwi", {}).get("hw", "").replace("*", "")
        if _strip_accents(hw.lower()) == norm_target:
            return e
    # Next prefer entries that actually have audio or shortdef
    for e in entries:
        if e.get("shortdef") or e.get("hwi", {}).get("prs"):
            return e
    return entries[0]


def _parse_entry(entry: dict[str, Any], source: str) -> dict[str, Any]:
    hwi = entry.get("hwi", {})
    hw = hwi.get("hw", "")
    syllables = hw.replace("*", "·") if hw else ""

    prs_list = list(hwi.get("prs", []) or [])
    for vr in entry.get("vrs", []) or []:
        for p in vr.get("prs", []) or []:
            prs_list.append(p)

    phonetics: list[str] = []
    audio_filename: str | None = None
    for p in prs_list:
        mw_pron = p.get("mw")
        if mw_pron and mw_pron not in phonetics:
            phonetics.append(mw_pron)
        sound = p.get("sound") or {}
        if not audio_filename and sound.get("audio"):
            audio_filename = sound["audio"]

    phonetic = phonetics[0] if phonetics else ""
    alt_phonetics = phonetics[1:] if len(phonetics) > 1 else []

    et_parts: list[str] = []
    for item in entry.get("et", []) or []:
        if isinstance(item, list) and len(item) >= 2 and item[0] == "text":
            cleaned = clean_mw_markup(item[1])
            if cleaned:
                et_parts.append(cleaned)
    etymology = " ".join(et_parts).strip()

    definitions = [clean_mw_markup(d) for d in (entry.get("shortdef") or []) if d]
    examples = _extract_examples(entry, limit=3)

    return {
        "source": source,
        "phonetic": phonetic,
        "alt_phonetics": alt_phonetics,
        "syllables": syllables,
        "part_of_speech": entry.get("fl") or "",
        "etymology": etymology,
        "definitions": definitions,
        "examples": examples,
        "audio_filename": audio_filename,
    }


def _download_audio(audio_filename: str) -> str | None:
    if not audio_filename:
        return None
    AUDIO_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    local_file = AUDIO_CACHE_DIR / f"{audio_filename}.mp3"
    if local_file.exists() and local_file.stat().st_size > 0:
        return str(local_file)
    url = build_audio_url(audio_filename)
    try:
        resp = requests.get(url, timeout=8)
        if resp.status_code == 200 and resp.content:
            local_file.write_bytes(resp.content)
            return str(local_file)
    except Exception:
        return None
    return None


def _row_to_cache_dict(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "source": row["source"],
        "phonetic": row["phonetic"] or "",
        "alt_phonetics": json.loads(row["alt_phonetics"] or "[]"),
        "syllables": row["syllables"] or "",
        "part_of_speech": row["part_of_speech"] or "",
        "etymology": row["etymology"] or "",
        "definitions": json.loads(row["definitions"] or "[]"),
        "examples": json.loads(row["examples"] or "[]"),
        "audio_filename": row["audio_filename"],
        "has_audio": bool(row["audio_local_path"] and Path(row["audio_local_path"]).exists()),
        "fetched_at": row["fetched_at"],
    }


def get_or_fetch_mw_data(
    conn: sqlite3.Connection,
    word_id: int,
    word_text: str,
    force: bool = False,
) -> dict[str, Any] | None:
    """Return cached MW dictionary info, fetching from Collegiate/Medical APIs if configured."""
    if not force:
        cached = conn.execute("SELECT * FROM mw_cache WHERE word_id = ?", (word_id,)).fetchone()
        if cached:
            # Ensure audio file wasn't deleted externally; re-download if needed
            if cached["audio_filename"] and (
                not cached["audio_local_path"] or not Path(cached["audio_local_path"]).exists()
            ):
                new_path = _download_audio(cached["audio_filename"])
                if new_path:
                    conn.execute(
                        "UPDATE mw_cache SET audio_local_path = ? WHERE word_id = ?",
                        (new_path, word_id),
                    )
                    conn.commit()
                    cached = conn.execute("SELECT * FROM mw_cache WHERE word_id = ?", (word_id,)).fetchone()
            return _row_to_cache_dict(cached)

    cfg = load_config()
    col_key = cfg.get("collegiate_key", "").strip()
    med_key = cfg.get("medical_key", "").strip()
    if not col_key and not med_key:
        return None

    # Candidate query variants (handles slash entries like fractur/fraktur and accented words)
    variants = [word_text]
    if "/" in word_text:
        variants = [p.strip() for p in word_text.split("/") if p.strip()]
    stripped = _strip_accents(variants[0])
    if stripped not in variants:
        variants.append(stripped)

    parsed: dict[str, Any] | None = None

    for candidate in variants:
        if col_key:
            try:
                entries = _query_mw_endpoint("collegiate", candidate, col_key)
                best = _pick_best_entry(entries, candidate)
                if best:
                    parsed = _parse_entry(best, "collegiate")
                    break
            except Exception:
                pass
        if med_key:
            try:
                entries = _query_mw_endpoint("medical", candidate, med_key)
                best = _pick_best_entry(entries, candidate)
                if best:
                    parsed = _parse_entry(best, "medical")
                    break
            except Exception:
                pass

    # If Collegiate returned an entry WITHOUT audio, check Medical for audio/extra defs
    if parsed and parsed["source"] == "collegiate" and not parsed["audio_filename"] and med_key:
        try:
            entries = _query_mw_endpoint("medical", variants[0], med_key)
            best = _pick_best_entry(entries, variants[0])
            if best:
                med_parsed = _parse_entry(best, "medical")
                if med_parsed["audio_filename"]:
                    parsed["audio_filename"] = med_parsed["audio_filename"]
                if not parsed["definitions"] and med_parsed["definitions"]:
                    parsed["definitions"] = med_parsed["definitions"]
        except Exception:
            pass

    if not parsed:
        parsed = {
            "source": "none",
            "phonetic": "",
            "alt_phonetics": [],
            "syllables": "",
            "part_of_speech": "",
            "etymology": "",
            "definitions": [],
            "examples": [],
            "audio_filename": None,
        }

    audio_local_path = _download_audio(parsed["audio_filename"]) if parsed["audio_filename"] else None
    fetched_at = datetime.now().isoformat(timespec="seconds")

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
            word_id,
            parsed["source"],
            parsed["phonetic"],
            json.dumps(parsed["alt_phonetics"], ensure_ascii=False),
            parsed["syllables"],
            parsed["part_of_speech"],
            parsed["etymology"],
            json.dumps(parsed["definitions"], ensure_ascii=False),
            json.dumps(parsed["examples"], ensure_ascii=False),
            parsed["audio_filename"],
            audio_local_path,
            fetched_at,
        ),
    )
    conn.commit()

    row = conn.execute("SELECT * FROM mw_cache WHERE word_id = ?", (word_id,)).fetchone()
    return _row_to_cache_dict(row) if row else None


def test_keys(collegiate_key: str, medical_key: str) -> dict[str, Any]:
    """Validate provided Merriam-Webster API keys with lightweight single-word queries."""
    results: dict[str, Any] = {}

    if collegiate_key.strip():
        try:
            url = f"https://www.dictionaryapi.com/api/v3/references/collegiate/json/accolade?key={quote(collegiate_key.strip())}"
            r = requests.get(url, timeout=8)
            data = r.json() if r.headers.get("content-type", "").startswith("application/json") else r.text
            if r.status_code == 200 and isinstance(data, list) and data and isinstance(data[0], dict):
                results["collegiate"] = {"ok": True, "message": "Collegiate key verified (audio & definitions ready)."}
            else:
                results["collegiate"] = {"ok": False, "message": f"Invalid Collegiate response: {str(data)[:120]}"}
        except Exception as exc:
            results["collegiate"] = {"ok": False, "message": f"Collegiate check error: {exc}"}
    else:
        results["collegiate"] = {"ok": False, "message": "No Collegiate key provided."}

    if medical_key.strip():
        try:
            url = f"https://www.dictionaryapi.com/api/v3/references/medical/json/dysautonomia?key={quote(medical_key.strip())}"
            r = requests.get(url, timeout=8)
            data = r.json() if r.headers.get("content-type", "").startswith("application/json") else r.text
            if r.status_code == 200 and isinstance(data, list) and data and isinstance(data[0], dict):
                results["medical"] = {"ok": True, "message": "Medical key verified."}
            else:
                results["medical"] = {"ok": False, "message": f"Invalid Medical response: {str(data)[:120]}"}
        except Exception as exc:
            results["medical"] = {"ok": False, "message": f"Medical check error: {exc}"}
    else:
        results["medical"] = {"ok": None, "message": "Optional Medical key not set."}

    return results
