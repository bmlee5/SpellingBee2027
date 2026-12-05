/* Spelling Bee 2027 Study Companion SPA */

const state = {
  stats: null,
  settings: null,
  voices: [],
  wordCache: new Map(), // wordId -> full word detail from /api/words/{id}
  audioEl: new Audio(),
  activeModalWordId: null,
  wb: {
    level: "All",
    status: "all",
    letter: "",
    q: "",
    limit: 50,
    offset: 0,
    total: 0,
    items: [],
  },
};

const $ = (id) => document.getElementById(id);

function showToast(msg, ms = 2600) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add("hidden"), ms);
}

async function api(url, opts = {}) {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
    ...opts,
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const data = await res.json();
      detail = data.detail || detail;
    } catch {}
    throw new Error(detail);
  }
  return res.json();
}

function levelBadgeClass(level) {
  if (level === "One Bee") return "badge-one";
  if (level === "Two Bee") return "badge-two";
  if (level === "Three Bee") return "badge-three";
  if (level === "School") return "badge-school";
  return "badge-new";
}

function pctText(val) {
  if (val === null || val === undefined) return "—";
  return `${Math.round(val * 100)}%`;
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function triggerFileExport(kind) {
  if (window.pywebview?.api) {
    try {
      const res =
        kind === "excel"
          ? await window.pywebview.api.save_excel()
          : await window.pywebview.api.save_db();
      if (res?.saved) {
        showToast(`Saved to ${res.path}`);
      }
      return;
    } catch (err) {
      showToast(`Export error: ${err.message || err}`);
      return;
    }
  }
  window.location.href = kind === "excel" ? "/api/export/excel" : "/api/export/db";
}

/* ==================== SPEECH / AUDIO ==================== */
function loadVoices() {
  if (!("speechSynthesis" in window)) return;
  const all = window.speechSynthesis.getVoices();
  const en = all.filter((v) => v.lang && v.lang.toLowerCase().startsWith("en"));
  state.voices = en.length ? en : all;

  const sel = $("ttsVoiceSelect");
  if (!sel) return;
  const savedName = state.settings?.tts_voice || "";
  sel.innerHTML = "";
  const autoOpt = document.createElement("option");
  autoOpt.value = "";
  autoOpt.textContent = "Auto (Best English Voice)";
  sel.appendChild(autoOpt);

  state.voices.forEach((v) => {
    const opt = document.createElement("option");
    opt.value = v.name;
    opt.textContent = `${v.name} (${v.lang})`;
    if (v.name === savedName) opt.selected = true;
    sel.appendChild(opt);
  });
}

function pickBestVoice() {
  const saved = state.settings?.tts_voice;
  if (saved) {
    const found = state.voices.find((v) => v.name === saved);
    if (found) return found;
  }
  return (
    state.voices.find((v) => /natural|online|aria|jenny|guy|google us/i.test(v.name)) ||
    state.voices.find((v) => v.lang === "en-US") ||
    state.voices[0] ||
    null
  );
}

function speakTextTTS(text, rate = null) {
  if (!("speechSynthesis" in window)) {
    showToast("Speech synthesis is unavailable.");
    return;
  }
  window.speechSynthesis.cancel();
  const utt = new SpeechSynthesisUtterance(text);
  const voice = pickBestVoice();
  if (voice) utt.voice = voice;
  utt.lang = voice?.lang || "en-US";
  const baseRate = Number(state.settings?.tts_rate || 0.95);
  utt.rate = rate !== null ? rate : baseRate;
  window.speechSynthesis.speak(utt);
}

function playWordAudio(detail, slow = false) {
  if (!detail) return;
  state.audioEl.pause();
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();

  const audioUrl = detail.mw?.audio_url;
  if (audioUrl) {
    state.audioEl.src = audioUrl;
    state.audioEl.playbackRate = slow ? 0.72 : 1.0;
    state.audioEl.play().catch(() => {
      speakTextTTS(detail.word, slow ? 0.68 : null);
    });
  } else {
    speakTextTTS(detail.word, slow ? 0.68 : null);
  }
}

/* ==================== STATS & SETTINGS ==================== */
async function refreshStats() {
  const stats = await api("/api/stats");
  state.stats = stats;

  const pill = $("mwStatusPill");
  if (stats.api_status?.has_collegiate_key || stats.api_status?.has_medical_key) {
    pill.textContent = "Merriam-Webster Ready";
    pill.className = "status-pill status-ok";
  } else {
    pill.textContent = "Speech Fallback (Add MW Keys)";
    pill.className = "status-pill status-warn";
  }

  updateLevelFilterOptions();
  updateWbReviewedSummary();
  renderProgressTab();
  updateCacheStatsDisplay();
}

function updateLevelFilterOptions() {
  if (!state.stats) return;
  const map = {};
  (state.stats.levels || []).forEach((l) => (map[l.level] = l));

  const sel = $("wbLevelFilter");
  const cur = sel.value;
  const setLabel = (value, text) => {
    const opt = sel.querySelector(`option[value="${value}"]`);
    if (opt) opt.textContent = text;
  };

  setLabel("All", `All Levels (${(state.stats.overall?.total_words || 0).toLocaleString()})`);
  if (map["One Bee"]) setLabel("One Bee", `One Bee (${map["One Bee"].total_words.toLocaleString()})`);
  if (map["Two Bee"]) setLabel("Two Bee", `Two Bee (${map["Two Bee"].total_words.toLocaleString()})`);
  if (map["Three Bee"]) setLabel("Three Bee", `Three Bee (${map["Three Bee"].total_words.toLocaleString()})`);
  if (state.stats.new_2027) {
    setLabel("New 2027", `New 2027 (${state.stats.new_2027.total_words.toLocaleString()})`);
  }
  if (map["School"]) {
    $("wbSchoolOption").classList.remove("hidden");
    setLabel("School", `School List (${map["School"].total_words.toLocaleString()})`);
  }
  sel.value = cur;
}

function updateWbReviewedSummary() {
  const el = $("wbReviewedSummary");
  if (!el || !state.stats) return;
  const lvl = state.wb.level;
  let target = state.stats.overall;
  let label = "Overall";
  if (lvl === "New 2027") {
    target = state.stats.new_2027;
    label = "New 2027";
  } else if (lvl && lvl !== "All") {
    const found = (state.stats.levels || []).find((l) => l.level === lvl);
    if (found) {
      target = found;
      label = lvl;
    }
  }
  if (!target) {
    el.textContent = "";
    return;
  }
  const pct = Math.round((target.reviewed_pct || 0) * 100);
  el.textContent = `${label}: ${target.reviewed_count.toLocaleString()} / ${target.total_words.toLocaleString()} reviewed (${pct}%)`;
}

async function loadSettings() {
  const s = await api("/api/settings");
  state.settings = s;
  $("colKeyInput").value = s.collegiate_key_masked || "";
  $("medKeyInput").value = s.medical_key_masked || "";
  $("ttsRateRange").value = s.tts_rate || 0.95;
  $("ttsRateLabel").textContent = `${Number(s.tts_rate || 0.95).toFixed(2)}x`;
  loadVoices();
}

/* ==================== NAVIGATION ==================== */
function switchTab(tabName) {
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((panel) => {
    panel.classList.toggle("active", panel.id === `tab-${tabName}`);
  });
  if (tabName === "wordbank") {
    updateWbReviewedSummary();
  }
  if (tabName === "progress") {
    refreshStats();
  }
}

document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});
$("mwStatusPill").addEventListener("click", () => switchTab("settings"));

/* ==================== WORD BANK TAB ==================== */
function initWordBank() {
  const alphaBar = $("wbAlphaBar");
  const allBtn = document.createElement("button");
  allBtn.className = "alpha-btn active";
  allBtn.textContent = "All";
  allBtn.dataset.letter = "";
  alphaBar.appendChild(allBtn);
  for (let c = 65; c <= 90; c++) {
    const ch = String.fromCharCode(c);
    const btn = document.createElement("button");
    btn.className = "alpha-btn";
    btn.textContent = ch;
    btn.dataset.letter = ch;
    alphaBar.appendChild(btn);
  }

  alphaBar.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-letter]");
    if (!btn) return;
    alphaBar.querySelectorAll(".alpha-btn").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.wb.letter = btn.dataset.letter;
    state.wb.offset = 0;
    loadWordBank();
  });

  let searchTimer;
  $("wbSearch").addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.wb.q = $("wbSearch").value;
      state.wb.offset = 0;
      loadWordBank();
    }, 220);
  });

  $("wbLevelFilter").addEventListener("change", () => {
    state.wb.level = $("wbLevelFilter").value;
    state.wb.offset = 0;
    updateWbReviewedSummary();
    loadWordBank();
  });

  $("wbStatusFilter").addEventListener("change", () => {
    state.wb.status = $("wbStatusFilter").value;
    state.wb.offset = 0;
    loadWordBank();
  });

  async function goPrevPage() {
    if (state.wb.offset <= 0) return;
    state.wb.offset = Math.max(0, state.wb.offset - state.wb.limit);
    await loadWordBank();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  async function goNextPage() {
    if (state.wb.offset + state.wb.limit >= state.wb.total) return;
    state.wb.offset += state.wb.limit;
    await loadWordBank();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  $("wbPrevBtn").addEventListener("click", goPrevPage);
  $("wbNextBtn").addEventListener("click", goNextPage);
  $("wbPrevBtnBottom").addEventListener("click", goPrevPage);
  $("wbNextBtnBottom").addEventListener("click", goNextPage);

  $("openImportModalBtn").addEventListener("click", () => $("importModal").classList.remove("hidden"));
  $("closeImportModal").addEventListener("click", () => $("importModal").classList.add("hidden"));
  $("submitImportBtn").addEventListener("click", submitImportWords);
}

async function fetchWordDetail(wordId) {
  if (state.wordCache.has(wordId)) return state.wordCache.get(wordId);
  const detail = await api(`/api/words/${wordId}`);
  state.wordCache.set(wordId, detail);
  return detail;
}

function updateRowReviewedDOM(wordId, isReviewed) {
  const row = document.querySelector(`tr[data-word-id="${wordId}"]`);
  if (row) {
    row.classList.toggle("row-reviewed", !!isReviewed);
    const cb = row.querySelector(".reviewed-checkbox");
    if (cb) cb.checked = !!isReviewed;
  }
  const item = state.wb.items.find((w) => w.id === wordId);
  if (item) item.is_reviewed = !!isReviewed;
  if (state.wordCache.has(wordId)) {
    state.wordCache.get(wordId).is_reviewed = !!isReviewed;
  }
  if (state.activeModalWordId === wordId) {
    renderModalReviewedButton(!!isReviewed);
  }
}

async function setWordReviewed(wordId, val = true) {
  updateRowReviewedDOM(wordId, val);
  try {
    const updated = await api(`/api/words/${wordId}`, {
      method: "PATCH",
      body: JSON.stringify({ is_reviewed: !!val }),
    });
    updateRowReviewedDOM(wordId, updated.is_reviewed);
    if (state.wordCache.has(wordId)) {
      state.wordCache.get(wordId).reviewed_at = updated.reviewed_at;
    }
    refreshStats().catch(() => {});
  } catch (err) {
    showToast(err.message);
  }
}

function renderModalReviewedButton(isReviewed) {
  const btn = $("modalReviewedBtn");
  if (!btn) return;
  btn.textContent = isReviewed ? "✓ Reviewed" : "○ Not Reviewed";
  btn.classList.toggle("is-reviewed", !!isReviewed);
}

async function loadWordBank() {
  const params = new URLSearchParams({
    level: state.wb.level,
    status: state.wb.status,
    letter: state.wb.letter,
    q: state.wb.q,
    limit: String(state.wb.limit),
    offset: String(state.wb.offset),
  });
  const res = await api(`/api/words?${params.toString()}`);
  state.wb.total = res.total;
  state.wb.items = res.items;

  const start = res.total === 0 ? 0 : state.wb.offset + 1;
  const end = Math.min(res.total, state.wb.offset + res.items.length);
  const countText = `Showing ${start}–${end} of ${res.total.toLocaleString()} words`;
  const pageText = `Page ${Math.floor(state.wb.offset / state.wb.limit) + 1}`;
  const prevDisabled = state.wb.offset === 0;
  const nextDisabled = end >= res.total;

  $("wbCountInfo").textContent = countText;
  $("wbPageInfo").textContent = pageText;
  $("wbPrevBtn").disabled = prevDisabled;
  $("wbNextBtn").disabled = nextDisabled;

  $("wbCountInfoBottom").textContent = countText;
  $("wbPageInfoBottom").textContent = pageText;
  $("wbPrevBtnBottom").disabled = prevDisabled;
  $("wbNextBtnBottom").disabled = nextDisabled;

  const tbody = $("wbTableBody");
  if (!res.items.length) {
    tbody.innerHTML = `<tr><td colspan="7" class="muted" style="text-align:center; padding: 24px;">No words match the selected filters.</td></tr>`;
    return;
  }

  tbody.innerHTML = res.items
    .map((w) => {
      const scorePast = w.total_hist > 0 ? `${w.correct_hist}/${w.total_hist} (${pctText(w.accuracy_hist)})` : "—";
      return `
        <tr data-word-id="${w.id}" class="${w.is_reviewed ? "row-reviewed" : ""}">
          <td class="reviewed-cell">
            <input
              type="checkbox"
              class="reviewed-checkbox"
              aria-label="Mark ${escapeHtml(w.word)} as reviewed"
              ${w.is_reviewed ? "checked" : ""}
              onchange="toggleWbReviewed(${w.id}, this.checked)"
            />
          </td>
          <td>
            <button class="star-btn ${w.is_starred ? "starred" : ""}" style="font-size:1.15rem" onclick="toggleWbStar(${w.id}, ${!w.is_starred})">
              ${w.is_starred ? "★" : "☆"}
            </button>
          </td>
          <td>
            <button class="word-link" onclick="openWordModal(${w.id})">${escapeHtml(w.word)}</button>
            ${w.is_new_2027 ? '<span class="badge badge-new" style="margin-left:6px">New</span>' : ""}
          </td>
          <td><span class="badge ${levelBadgeClass(w.level)}">${escapeHtml(w.level)}</span></td>
          <td class="${w.total_hist > 0 && w.correct_hist < w.total_hist ? "counter-bad" : ""}">${scorePast}</td>
          <td class="small muted">${escapeHtml(w.notes || "")}</td>
          <td>
            <button class="btn btn-ghost btn-sm" title="Play pronunciation" onclick="quickPlayWord(${w.id}, '${escapeHtml(w.word).replace(/'/g, "\\'")}')">🔊</button>
            <button class="btn btn-ghost btn-sm" onclick="openWordModal(${w.id})">View</button>
          </td>
        </tr>`;
    })
    .join("");
}

window.toggleWbReviewed = async (wordId, checked) => {
  await setWordReviewed(wordId, checked);
};

window.toggleWbStar = async (wordId, val) => {
  await api(`/api/words/${wordId}`, { method: "PATCH", body: JSON.stringify({ is_starred: val }) });
  if (state.wordCache.has(wordId)) {
    state.wordCache.get(wordId).is_starred = val;
  }
  loadWordBank();
};

window.quickPlayWord = async (wordId, wordText) => {
  const existing = state.wb.items.find((w) => w.id === wordId) || state.wordCache.get(wordId);
  if (!existing?.is_reviewed) {
    setWordReviewed(wordId, true);
  }
  try {
    const detail = await fetchWordDetail(wordId);
    playWordAudio(detail, false);
  } catch {
    speakTextTTS(wordText);
  }
};

function updateModalStarBtn(isStarred) {
  const btn = $("modalStarBtn");
  btn.textContent = isStarred ? "★" : "☆";
  btn.classList.toggle("starred", !!isStarred);
}

window.openWordModal = async (wordId) => {
  state.activeModalWordId = wordId;
  $("wordModal").classList.remove("hidden");
  $("modalWordTitle").textContent = "Loading...";
  $("modalWordMeta").innerHTML = "";
  $("modalAltSpellings").textContent = "";
  $("modalBody").innerHTML = '<div class="muted">Loading dictionary entry...</div>';

  const w = await api(`/api/words/${wordId}`);
  state.wordCache.set(wordId, w);

  // Opening/viewing the word definition automatically checks it as Reviewed
  if (!w.is_reviewed) {
    w.is_reviewed = true;
    setWordReviewed(wordId, true);
  }

  $("modalWordTitle").textContent = w.word;
  updateModalStarBtn(w.is_starred);
  renderModalReviewedButton(w.is_reviewed);

  $("modalStarBtn").onclick = async () => {
    const nextVal = !w.is_starred;
    const updated = await api(`/api/words/${w.id}`, {
      method: "PATCH",
      body: JSON.stringify({ is_starred: nextVal }),
    });
    w.is_starred = updated.is_starred;
    updateModalStarBtn(w.is_starred);
    loadWordBank();
  };

  $("modalReviewedBtn").onclick = async () => {
    const nextVal = !w.is_reviewed;
    w.is_reviewed = nextVal;
    await setWordReviewed(w.id, nextVal);
  };

  const badges = [`<span class="badge ${levelBadgeClass(w.level)}">${escapeHtml(w.level)}</span>`];
  if (w.is_new_2027) badges.push(`<span class="badge badge-new">New 2027</span>`);
  $("modalWordMeta").innerHTML = badges.join("");

  const alts = w.alt_spellings || [];
  $("modalAltSpellings").textContent = alts.length
    ? `Also accepted: ${alts.map((a) => a.display || a.word).join(" / ")}`
    : "";

  const mw = w.mw || {};
  const defs = [];
  if (w.pdf_definition) defs.push(`[2027 Bee Guide] ${w.pdf_definition}`);
  (mw.definitions || []).forEach((d) => defs.push(d));

  const examples = mw.examples || [];
  const altProns = mw.alt_phonetics || [];
  const audioSourceLabel = mw.audio_url ? `Merriam-Webster (${mw.source})` : "Speech Synthesis";

  $("modalBody").innerHTML = `
    <div class="audio-strip" style="margin-bottom:14px">
      <button class="btn btn-primary btn-sm" id="modalPlayBtn">🔊 Play Pronunciation</button>
      <button class="btn btn-secondary btn-sm" id="modalSlowBtn">🐢 Slow</button>
      <div class="pron-info">
        <span class="phonetic-text">${mw.phonetic ? "\\" + escapeHtml(mw.phonetic) + "\\" : ""}</span>
        <span class="syllable-text">${mw.syllables ? "(" + escapeHtml(mw.syllables) + ")" : ""}</span>
        <span class="source-badge">${escapeHtml(audioSourceLabel)}</span>
      </div>
    </div>
    <div class="stage-card" style="margin-bottom:14px">
      <div class="stage-top-meta">
        <div><span class="stage-label">Part of Speech</span><div>${escapeHtml(mw.part_of_speech || "—")}</div></div>
        <div><span class="stage-label">Language of Origin</span><div>${escapeHtml(mw.etymology || "—")}</div></div>
      </div>
      <div>
        <span class="stage-label">Definitions</span>
        ${
          defs.length
            ? `<ol id="modalDefinitions" class="definition-list">${defs
                .map(
                  (d, idx) =>
                    `<li>${escapeHtml(d)} <button type="button" class="speak-mini-btn" data-def-idx="${idx}" title="Read definition aloud">🔊</button></li>`
                )
                .join("")}</ol>`
            : '<div class="muted small">No definitions found. Check your Merriam-Webster API keys in Settings.</div>'
        }
      </div>
      ${
        examples.length
          ? `<div><span class="stage-label">Example Sentence</span><ul class="example-list">${examples
              .map((ex) => `<li>${escapeHtml(ex)}</li>`)
              .join("")}</ul></div>`
          : ""
      }
      ${
        altProns.length
          ? `<div><span class="stage-label">Alternate Pronunciations</span><div>${altProns
              .map((p) => `\\${escapeHtml(p)}\\`)
              .join("  ·  ")}</div></div>`
          : ""
      }
      ${
        w.word_story
          ? `<details class="story-details"><summary>📖 Word Story from 2027 Guide</summary><div class="story-body">${escapeHtml(
              w.word_story
            )}</div></details>`
          : ""
      }
    </div>
    <div class="form-field" style="margin-bottom:14px">
      <label>Study Notes</label>
      <div class="input-with-btn">
        <input type="text" id="modalNoteInput" class="input" value="${escapeHtml(
          w.notes || ""
        )}" placeholder="Memory cue, root word, or spelling reminder..." />
        <button class="btn btn-secondary btn-sm" id="modalSaveNoteBtn">Save Note</button>
      </div>
    </div>
    <div>
      <h3>2024–25 History (${w.correct_hist}/${w.total_hist})</h3>
      ${
        w.historical_attempts?.length
          ? w.historical_attempts
              .map(
                (h) =>
                  `<div class="small">${escapeHtml(h.test_date)} (${escapeHtml(h.sheet_name)}): <b class="${
                    h.correct ? "counter-good" : "counter-bad"
                  }">${h.correct ? "✓" : "✗"}</b></div>`
              )
              .join("")
          : '<div class="muted small">Not tested in 2024–25</div>'
      }
    </div>
  `;

  $("modalPlayBtn").addEventListener("click", () => {
    if (!w.is_reviewed) {
      w.is_reviewed = true;
      setWordReviewed(w.id, true);
    }
    playWordAudio(w, false);
  });
  $("modalSlowBtn").addEventListener("click", () => {
    if (!w.is_reviewed) {
      w.is_reviewed = true;
      setWordReviewed(w.id, true);
    }
    playWordAudio(w, true);
  });
  $("modalBody")
    .querySelectorAll("#modalDefinitions .speak-mini-btn")
    .forEach((btn) => {
      btn.addEventListener("click", () => speakTextTTS(defs[Number(btn.dataset.defIdx)]));
    });
  $("modalSaveNoteBtn").addEventListener("click", async () => {
    const val = $("modalNoteInput").value;
    await api(`/api/words/${w.id}`, { method: "PATCH", body: JSON.stringify({ notes: val }) });
    w.notes = val;
    showToast("Note saved");
    loadWordBank();
  });
};

function closeWordModal() {
  $("wordModal").classList.add("hidden");
  state.activeModalWordId = null;
}

$("closeWordModal").addEventListener("click", closeWordModal);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (!$("wordModal").classList.contains("hidden")) closeWordModal();
    if (!$("importModal").classList.contains("hidden")) $("importModal").classList.add("hidden");
  }
});

async function submitImportWords() {
  const level = $("importLevelInput").value.trim() || "School";
  const words_text = $("importWordsTextarea").value;
  const resBox = $("importResult");
  try {
    const res = await api("/api/words/import", {
      method: "POST",
      body: JSON.stringify({ level, words_text }),
    });
    resBox.textContent = `Imported ${res.added} new word(s) into "${res.level}" (${res.skipped} duplicate/blank skipped).`;
    resBox.classList.remove("hidden");
    $("importWordsTextarea").value = "";
    refreshStats();
    loadWordBank();
  } catch (err) {
    resBox.textContent = err.message;
    resBox.classList.remove("hidden");
  }
}

/* ==================== PROGRESS TAB ==================== */
function renderProgressTab() {
  if (!state.stats) return;
  const ov = state.stats.overall || { total_words: 0, reviewed_count: 0, unreviewed_count: 0, reviewed_pct: 0 };
  const ovPct = Math.round((ov.reviewed_pct || 0) * 100);
  $("overallProgressCard").innerHTML = `
    <div class="overall-top">
      <div>
        <h2>Overall 2027 Coverage</h2>
        <div class="muted small"><b>${ov.reviewed_count.toLocaleString()}</b> of <b>${ov.total_words.toLocaleString()}</b> words reviewed · <b>${ov.unreviewed_count.toLocaleString()}</b> remaining</div>
      </div>
      <div class="overall-pct">${ovPct}%</div>
    </div>
    <div class="progress-track" style="height: 13px;">
      <div class="progress-fill" style="width:${ovPct}%"></div>
    </div>
  `;

  const cards = [...(state.stats.levels || []), state.stats.new_2027].filter(Boolean);
  $("progressLevelCards").innerHTML = cards
    .map((l) => {
      const pct = Math.round((l.reviewed_pct || 0) * 100);
      return `
        <div class="level-card" onclick="jumpToLevel('${escapeHtml(l.level)}')" title="Click to study ${escapeHtml(l.level)} in Word Bank">
          <div class="level-card-top">
            <span class="badge ${levelBadgeClass(l.level)}">${escapeHtml(l.level)}</span>
            <span class="level-card-pct">${pct}% reviewed</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${pct}%"></div></div>
          <div class="level-card-metrics">
            <div><b>${l.reviewed_count.toLocaleString()} / ${l.total_words.toLocaleString()}</b><span class="muted">Reviewed</span></div>
            <div><b>${pct}%</b><span class="muted">Complete</span></div>
            <div><b>${l.unreviewed_count.toLocaleString()}</b><span class="muted">Remaining</span></div>
          </div>
        </div>`;
    })
    .join("");

  const h = state.stats.history || {};
  $("pastHistorySummary").innerHTML = `
    <p>Imported from <b>Spelling Bee Test.xlsx</b> (2024 & 2025 sheets):</p>
    <ul class="definition-list">
      <li><b>${(h.total_attempts || 0).toLocaleString()}</b> total past attempts logged</li>
      <li><b>${pctText(h.accuracy)}</b> historical accuracy</li>
      <li><b>${(h.matched_2027_words || 0).toLocaleString()}</b> words overlap with the 2027 word list</li>
      <li><b>${(h.missed_2027_words || 0).toLocaleString()}</b> overlapping 2027 words had at least one past miss</li>
    </ul>
  `;
}

window.jumpToLevel = (level) => {
  state.wb.level = level;
  state.wb.offset = 0;
  $("wbLevelFilter").value = level;
  switchTab("wordbank");
  loadWordBank();
};

/* ==================== SETTINGS TAB ==================== */
function initSettingsControls() {
  document.querySelectorAll(".toggle-vis").forEach((btn) => {
    btn.addEventListener("click", () => {
      const inp = $(btn.dataset.target);
      const isPwd = inp.type === "password";
      inp.type = isPwd ? "text" : "password";
      btn.textContent = isPwd ? "Hide" : "Show";
    });
  });

  $("ttsRateRange").addEventListener("input", () => {
    $("ttsRateLabel").textContent = `${Number($("ttsRateRange").value).toFixed(2)}x`;
  });

  $("saveKeysBtn").addEventListener("click", async () => {
    const col = $("colKeyInput").value.trim();
    const med = $("medKeyInput").value.trim();
    const out = $("keyTestResult");
    out.classList.remove("hidden");
    out.textContent = "Saving and testing keys with Merriam-Webster...";
    try {
      await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ collegiate_key: col, medical_key: med }),
      });
      const testRes = await api("/api/settings/test-mw", {
        method: "POST",
        body: JSON.stringify({ collegiate_key: col, medical_key: med }),
      });
      out.innerHTML = `
        <div><b>Collegiate:</b> ${escapeHtml(testRes.collegiate.message)}</div>
        <div><b>Medical:</b> ${escapeHtml(testRes.medical.message)}</div>
      `;
      await loadSettings();
      await refreshStats();
    } catch (err) {
      out.textContent = err.message;
    }
  });

  $("saveTtsBtn").addEventListener("click", async () => {
    await api("/api/settings", {
      method: "POST",
      body: JSON.stringify({
        tts_voice: $("ttsVoiceSelect").value,
        tts_rate: Number($("ttsRateRange").value),
      }),
    });
    await loadSettings();
    showToast("Speech settings saved");
  });

  $("testTtsBtn").addEventListener("click", () => {
    state.settings = {
      ...(state.settings || {}),
      tts_voice: $("ttsVoiceSelect").value,
      tts_rate: Number($("ttsRateRange").value),
    };
    speakTextTTS("Accommodate. Pronunciation check: supercalifragilistic.");
  });

  $("prefetchBtn").addEventListener("click", async () => {
    const level = $("prefetchLevelSelect").value;
    const out = $("prefetchResult");
    out.classList.remove("hidden");
    out.textContent = `Fetching up to 50 uncached words in ${level}...`;
    $("prefetchBtn").disabled = true;
    try {
      const res = await api("/api/cache/prefetch", {
        method: "POST",
        body: JSON.stringify({ level, count: 50 }),
      });
      out.textContent = `Attempted ${res.attempted} words: fetched ${res.fetched} entries (${res.with_audio} with MP3 audio).`;
      refreshStats();
    } catch (err) {
      out.textContent = err.message;
    } finally {
      $("prefetchBtn").disabled = false;
    }
  });

  $("progressExportExcelBtn").addEventListener("click", () => triggerFileExport("excel"));
  $("settingsExportExcelBtn").addEventListener("click", () => triggerFileExport("excel"));
  $("settingsBackupDbBtn").addEventListener("click", () => triggerFileExport("db"));
}

function updateCacheStatsDisplay() {
  if (!state.stats) return;
  const c = state.stats.cache || {};
  $("cacheStatsText").textContent = `${c.cached_words || 0} dictionary entries and ${c.cached_audio || 0} MP3 audio files cached locally.`;
}

/* ==================== BOOT ==================== */
async function boot() {
  initWordBank();
  initSettingsControls();

  if ("speechSynthesis" in window) {
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  await loadSettings();
  await refreshStats();
  await loadWordBank();
  updateCacheStatsDisplay();
}

boot().catch((err) => showToast(`Startup error: ${err.message}`, 5000));
