/* Spelling Bee 2027 Pronouncer Console SPA */

const state = {
  stats: null,
  settings: null,
  voices: [],
  // Session setup
  setup: {
    level: "Two Bee",
    strategy: "smart_mix",
    count: 25,
    startLetter: "A",
  },
  // Active session
  session: null,
  queue: [],
  idx: 0,
  correctCount: 0,
  missedCount: 0,
  streak: 0,
  historyLog: [], // {attemptId, wordId, word, correct, mistakeNote, idx}
  wordCache: new Map(), // wordId -> full word detail from /api/words/{id}
  audioEl: new Audio(),
  // Word Bank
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
    showToast("Browser speech synthesis is unavailable.");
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

/* ==================== INITIAL LOAD & STATS ==================== */
async function refreshStats() {
  const stats = await api("/api/stats");
  state.stats = stats;

  // Topbar MW indicator
  const pill = $("mwStatusPill");
  if (stats.api_status?.has_collegiate_key || stats.api_status?.has_medical_key) {
    pill.textContent = "Merriam-Webster Ready";
    pill.className = "status-pill status-ok";
  } else {
    pill.textContent = "Speech Fallback (Add MW Keys)";
    pill.className = "status-pill status-warn";
  }

  // Level counts on Setup pills
  const map = {};
  (stats.levels || []).forEach((l) => (map[l.level] = l));
  document.querySelectorAll("[data-count-level]").forEach((el) => {
    const lvl = el.dataset.countLevel;
    if (lvl === "All 2027") el.textContent = `(${stats.overall.total_words})`;
    else if (lvl === "New 2027") el.textContent = `(${stats.new_2027.total_words})`;
    else if (lvl === "Missed Review") el.textContent = `(${stats.overall.needs_review || 0})`;
    else if (map[lvl]) el.textContent = `(${map[lvl].total_words})`;
  });

  if (map["School"]) {
    $("schoolLevelPill").classList.remove("hidden");
    $("wbSchoolOption").classList.remove("hidden");
  }

  // Quick stats chips
  $("setupQuickStats").innerHTML = `
    <div class="quick-stat-chip"><b>${stats.overall.unique_tested} / ${stats.overall.total_words}</b><span>2027 Words Tested</span></div>
    <div class="quick-stat-chip"><b>${pctText(stats.overall.accuracy)}</b><span>2027 Accuracy</span></div>
    <div class="quick-stat-chip"><b>${stats.overall.needs_review || 0}</b><span>Need Review</span></div>
  `;

  renderProgressTab();
  updateCacheStatsDisplay();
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
  if (tabName === "wordbank" && state.wb.items.length === 0) {
    loadWordBank();
  }
  if (tabName === "progress") {
    refreshStats();
    loadSessionsList();
  }
}

document.querySelectorAll(".nav-tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});
$("mwStatusPill").addEventListener("click", () => switchTab("settings"));

/* ==================== PRACTICE SETUP & SESSION ==================== */
function initSetupControls() {
  // Populate A-Z start letter
  const sel = $("startLetterSelect");
  for (let code = 65; code <= 90; code++) {
    const ch = String.fromCharCode(code);
    const opt = document.createElement("option");
    opt.value = ch;
    opt.textContent = ch;
    sel.appendChild(opt);
  }
  sel.addEventListener("change", () => (state.setup.startLetter = sel.value));

  $("levelPills").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-level]");
    if (!btn) return;
    $("levelPills").querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    state.setup.level = btn.dataset.level;
  });

  $("strategyPills").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-strategy]");
    if (!btn) return;
    $("strategyPills").querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    state.setup.strategy = btn.dataset.strategy;
    $("alphaStartRow").classList.toggle("hidden", state.setup.strategy !== "alphabetical");
  });

  $("countPills").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-count]");
    if (!btn) return;
    $("countPills").querySelectorAll(".pill").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    state.setup.count = Number(btn.dataset.count);
  });

  $("startSessionBtn").addEventListener("click", () => startSession());
}

async function startSession(overridePayload = null) {
  try {
    const payload = overridePayload || {
      level: state.setup.level,
      strategy: state.setup.strategy,
      count: state.setup.count,
      start_letter: state.setup.strategy === "alphabetical" ? state.setup.startLetter : null,
      include_past_mastered: $("includePastMasteredCheck").checked,
    };

    const res = await api("/api/sessions", {
      method: "POST",
      body: JSON.stringify(payload),
    });

    state.session = res.session;
    state.queue = res.words;
    state.idx = 0;
    state.correctCount = 0;
    state.missedCount = 0;
    state.streak = 0;
    state.historyLog = [];
    state.wordCache.clear();

    $("practiceSetup").classList.add("hidden");
    $("practiceSummary").classList.add("hidden");
    $("practiceActive").classList.remove("hidden");

    switchTab("practice");
    await renderActiveWord();
  } catch (err) {
    showToast(err.message);
  }
}

async function fetchWordDetail(wordId) {
  if (state.wordCache.has(wordId)) return state.wordCache.get(wordId);
  const detail = await api(`/api/words/${wordId}`);
  state.wordCache.set(wordId, detail);
  return detail;
}

function prefetchNextWord() {
  const next = state.queue[state.idx + 1];
  if (next && !state.wordCache.has(next.id)) {
    fetchWordDetail(next.id).catch(() => {});
  }
}

async function renderActiveWord() {
  if (state.idx >= state.queue.length) {
    await finishSession();
    return;
  }

  const baseWord = state.queue[state.idx];
  $("sessionTitleLabel").textContent = state.session.title;
  $("sessionProgressText").textContent = `Word ${state.idx + 1} / ${state.queue.length}`;
  $("sessionProgressBar").style.width = `${Math.round((state.idx / state.queue.length) * 100)}%`;
  $("sessionCorrectCount").textContent = state.correctCount;
  $("sessionMissedCount").textContent = state.missedCount;
  $("sessionStreak").textContent = state.streak;
  $("undoBtn").disabled = state.historyLog.length === 0;
  $("mistakeNoteInput").value = "";

  // Render immediate word hero before MW network call finishes
  renderWordCardUI(baseWord, null);

  try {
    const detail = await fetchWordDetail(baseWord.id);
    if (state.queue[state.idx]?.id === baseWord.id) {
      renderWordCardUI(detail, detail.mw);
      if ($("autoPlayCheck").checked) {
        playWordAudio(detail, false);
      }
    }
  } catch {
    if ($("autoPlayCheck").checked) {
      playWordAudio(baseWord, false);
    }
  }

  prefetchNextWord();
}

function renderWordCardUI(wordObj, mw) {
  // Badges
  const badges = [`<span class="badge ${levelBadgeClass(wordObj.level)}">${escapeHtml(wordObj.level)}</span>`];
  if (wordObj.is_new_2027) badges.push(`<span class="badge badge-new">New 2027</span>`);
  $("activeBadges").innerHTML = badges.join("");

  $("activeWordText").textContent = wordObj.word;
  const starBtn = $("activeStarBtn");
  starBtn.textContent = wordObj.is_starred ? "★" : "☆";
  starBtn.classList.toggle("starred", !!wordObj.is_starred);

  // Alternate spellings
  const alts = wordObj.alt_spellings || [];
  $("activeAltSpellings").textContent = alts.length
    ? `Also accepted: ${alts.map((a) => a.display || a.word).join(" / ")}`
    : "";

  // History pills (2024-25 + 2027)
  const histPills = [];
  if (wordObj.total_hist > 0) {
    const missedBefore = wordObj.correct_hist < wordObj.total_hist;
    histPills.push(
      `<span class="badge ${missedBefore ? "badge-past-miss" : "badge-past"}">2024–25: ${wordObj.correct_hist}/${wordObj.total_hist} correct</span>`
    );
  }
  if (wordObj.total_2027 > 0) {
    histPills.push(
      `<span class="badge badge-past">2027 so far: ${wordObj.correct_2027}/${wordObj.total_2027}</span>`
    );
  }
  $("activeHistoryRow").innerHTML = histPills.join("");

  // Phonetic / Audio source
  $("activePhonetic").textContent = mw?.phonetic ? `\\${mw.phonetic}\\` : "";
  $("activeSyllables").textContent = mw?.syllables ? `(${mw.syllables})` : "";
  if (mw?.audio_url) {
    $("activeAudioSource").textContent = `Merriam-Webster (${mw.source})`;
  } else {
    $("activeAudioSource").textContent = "Browser Speech";
  }

  // Stage card
  $("activePos").textContent = mw?.part_of_speech || "—";
  $("activeEtymology").textContent = mw?.etymology || "—";

  const defs = [];
  if (wordObj.pdf_definition) defs.push(`[2027 Bee Guide] ${wordObj.pdf_definition}`);
  (mw?.definitions || []).forEach((d) => defs.push(d));

  const defList = $("activeDefinitions");
  defList.innerHTML = "";
  if (defs.length) {
    defs.forEach((d) => {
      const li = document.createElement("li");
      li.innerHTML = `${escapeHtml(d)} <button type="button" class="speak-mini-btn" title="Read definition aloud">🔊</button>`;
      li.querySelector("button").addEventListener("click", () => speakTextTTS(d));
      defList.appendChild(li);
    });
  } else {
    const li = document.createElement("li");
    li.className = "muted";
    li.textContent = mw
      ? "No definition found in Collegiate/Medical (may be Unabridged-only)."
      : state.stats?.api_status?.has_collegiate_key
      ? "Loading dictionary entry..."
      : "Add free Merriam-Webster API keys in Settings to display official definitions, language of origin, and human audio.";
    defList.appendChild(li);
  }

  const examples = mw?.examples || [];
  $("activeExamplesWrap").classList.toggle("hidden", examples.length === 0);
  $("activeExamples").innerHTML = examples.map((ex) => `<li>${escapeHtml(ex)}</li>`).join("");

  const altProns = mw?.alt_phonetics || [];
  $("activeAltPronsWrap").classList.toggle("hidden", altProns.length === 0);
  $("activeAltProns").textContent = altProns.map((p) => `\\${p}\\`).join("  ·  ");

  if (wordObj.word_story) {
    $("activeStoryWrap").classList.remove("hidden");
    $("activeStoryWrap").open = false;
    $("activeStoryText").textContent = wordObj.word_story;
  } else {
    $("activeStoryWrap").classList.add("hidden");
  }

  if (wordObj.notes) {
    $("activeNotesBanner").classList.remove("hidden");
    $("activeNotesBanner").textContent = `Parent note: ${wordObj.notes}`;
  } else {
    $("activeNotesBanner").classList.add("hidden");
  }
}

async function recordAttempt(correct) {
  if (!state.session || state.idx >= state.queue.length) return;
  const wordObj = state.queue[state.idx];
  const note = $("mistakeNoteInput").value.trim();

  const saved = await api("/api/attempts", {
    method: "POST",
    body: JSON.stringify({
      session_id: state.session.id,
      word_id: wordObj.id,
      correct,
      mistake_note: note,
    }),
  });

  if (correct) {
    state.correctCount += 1;
    state.streak += 1;
  } else {
    state.missedCount += 1;
    state.streak = 0;
  }

  state.historyLog.push({
    attemptId: saved.id,
    wordId: wordObj.id,
    word: wordObj.word,
    level: wordObj.level,
    correct,
    mistakeNote: note,
    idx: state.idx,
  });

  state.idx += 1;
  await renderActiveWord();
}

async function undoLastAttempt() {
  const last = state.historyLog.pop();
  if (!last) return;
  await api(`/api/attempts/${last.attemptId}`, { method: "DELETE" });
  if (last.correct) state.correctCount = Math.max(0, state.correctCount - 1);
  else state.missedCount = Math.max(0, state.missedCount - 1);
  state.streak = 0;
  state.idx = last.idx;
  state.wordCache.delete(last.wordId);
  await renderActiveWord();
  showToast(`Undid "${last.word}"`);
}

function skipCurrentWord() {
  if (!state.session || state.idx >= state.queue.length) return;
  state.idx += 1;
  renderActiveWord();
}

async function finishSession() {
  if (state.session) {
    await api(`/api/sessions/${state.session.id}/complete`, { method: "POST" }).catch(() => {});
  }
  state.audioEl.pause();
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();

  $("practiceActive").classList.add("hidden");
  $("practiceSummary").classList.remove("hidden");

  const total = state.correctCount + state.missedCount;
  const acc = total > 0 ? Math.round((state.correctCount / total) * 100) : 0;
  $("summaryTitle").textContent = `${state.session?.title || "Practice"} Complete`;
  $("summaryScoreBig").textContent = `${state.correctCount} / ${total} (${acc}%)`;

  const missed = state.historyLog.filter((h) => !h.correct);
  const missedList = $("summaryMissedList");
  if (missed.length) {
    $("summaryMissedSection").classList.remove("hidden");
    $("retestMissedBtn").classList.remove("hidden");
    missedList.innerHTML = missed
      .map(
        (m) => `
        <div class="missed-item">
          <div>
            <b>${escapeHtml(m.word)}</b>
            <span class="badge ${levelBadgeClass(m.level)}">${escapeHtml(m.level)}</span>
            ${m.mistakeNote ? `<div class="small muted">${escapeHtml(m.mistakeNote)}</div>` : ""}
          </div>
          <button class="btn btn-ghost btn-sm" onclick="openWordModal(${m.wordId})">Inspect</button>
        </div>`
      )
      .join("");
  } else {
    $("summaryMissedSection").classList.add("hidden");
    $("retestMissedBtn").classList.add("hidden");
  }

  refreshStats();
}

$("playAudioBtn").addEventListener("click", async () => {
  const cur = state.queue[state.idx];
  if (!cur) return;
  const detail = state.wordCache.get(cur.id) || cur;
  playWordAudio(detail, false);
});

$("playSlowBtn").addEventListener("click", async () => {
  const cur = state.queue[state.idx];
  if (!cur) return;
  const detail = state.wordCache.get(cur.id) || cur;
  playWordAudio(detail, true);
});

$("activeStarBtn").addEventListener("click", async () => {
  const cur = state.queue[state.idx];
  if (!cur) return;
  const detail = state.wordCache.get(cur.id) || cur;
  const updated = await api(`/api/words/${cur.id}`, {
    method: "PATCH",
    body: JSON.stringify({ is_starred: !detail.is_starred }),
  });
  cur.is_starred = updated.is_starred;
  if (state.wordCache.has(cur.id)) state.wordCache.get(cur.id).is_starred = updated.is_starred;
  $("activeStarBtn").textContent = updated.is_starred ? "★" : "☆";
  $("activeStarBtn").classList.toggle("starred", updated.is_starred);
});

$("markCorrectBtn").addEventListener("click", () => recordAttempt(true));
$("markMissedBtn").addEventListener("click", () => recordAttempt(false));
$("skipBtn").addEventListener("click", () => skipCurrentWord());
$("undoBtn").addEventListener("click", () => undoLastAttempt());
$("endSessionBtn").addEventListener("click", () => finishSession());

$("retestMissedBtn").addEventListener("click", () => {
  const missedIds = [...new Set(state.historyLog.filter((h) => !h.correct).map((h) => h.wordId))];
  if (!missedIds.length) return;
  startSession({
    level: "Retest Missed",
    strategy: "random",
    count: missedIds.length,
    custom_word_ids: missedIds,
  });
});

$("newSessionBtn").addEventListener("click", () => {
  $("practiceSummary").classList.add("hidden");
  $("practiceSetup").classList.remove("hidden");
  refreshStats();
});

// Keyboard shortcuts while actively quizzing
document.addEventListener("keydown", (e) => {
  const isActive = !$("practiceActive").classList.contains("hidden") && $("tab-practice").classList.contains("active");
  if (!isActive) return;
  const tag = (document.activeElement?.tagName || "").toUpperCase();
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
    if (e.key === "Enter" && document.activeElement === $("mistakeNoteInput")) {
      e.preventDefault();
      $("mistakeNoteInput").blur();
    }
    return;
  }
  if (e.code === "Space") {
    e.preventDefault();
    $("playAudioBtn").click();
  } else if (e.key === "r" || e.key === "R") {
    e.preventDefault();
    $("playSlowBtn").click();
  } else if (e.key === "1") {
    e.preventDefault();
    recordAttempt(true);
  } else if (e.key === "0") {
    e.preventDefault();
    recordAttempt(false);
  } else if (e.key === "s" || e.key === "S") {
    e.preventDefault();
    skipCurrentWord();
  } else if (e.key === "z" || e.key === "Z") {
    e.preventDefault();
    undoLastAttempt();
  }
});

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

  $("wbQuizFilteredBtn").addEventListener("click", () => {
    startSession({
      level: state.wb.level === "All" ? "All 2027" : state.wb.level,
      status_filter: state.wb.status,
      q: state.wb.q || null,
      strategy: "untested_first",
      count: 25,
    });
  });

  $("openImportModalBtn").addEventListener("click", () => $("importModal").classList.remove("hidden"));
  $("closeImportModal").addEventListener("click", () => $("importModal").classList.add("hidden"));
  $("submitImportBtn").addEventListener("click", submitImportWords);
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
  const countText = `Showing ${start}–${end} of ${res.total} words`;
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
  tbody.innerHTML = res.items
    .map((w) => {
      const score27 = w.total_2027 > 0 ? `${w.correct_2027}/${w.total_2027} (${pctText(w.accuracy_2027)})` : "Untested";
      const scorePast = w.total_hist > 0 ? `${w.correct_hist}/${w.total_hist} (${pctText(w.accuracy_hist)})` : "—";
      return `
        <tr>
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
          <td>${score27}</td>
          <td class="${w.total_hist > 0 && w.correct_hist < w.total_hist ? "counter-bad" : ""}">${scorePast}</td>
          <td class="small muted">${escapeHtml(w.notes || "")}</td>
          <td>
            <button class="btn btn-ghost btn-sm" onclick="quickPlayWord(${w.id}, '${escapeHtml(w.word).replace(/'/g, "\\'")}')">🔊</button>
            <button class="btn btn-ghost btn-sm" onclick="openWordModal(${w.id})">View</button>
          </td>
        </tr>`;
    })
    .join("");
}

window.toggleWbStar = async (wordId, val) => {
  await api(`/api/words/${wordId}`, { method: "PATCH", body: JSON.stringify({ is_starred: val }) });
  loadWordBank();
};

window.quickPlayWord = async (wordId, wordText) => {
  try {
    const detail = await fetchWordDetail(wordId);
    playWordAudio(detail, false);
  } catch {
    speakTextTTS(wordText);
  }
};

window.openWordModal = async (wordId) => {
  $("wordModal").classList.remove("hidden");
  $("modalWordTitle").textContent = "Loading...";
  $("modalBody").innerHTML = "";
  const w = await api(`/api/words/${wordId}`);
  state.wordCache.set(wordId, w);

  $("modalWordTitle").textContent = w.word;
  const badges = [`<span class="badge ${levelBadgeClass(w.level)}">${escapeHtml(w.level)}</span>`];
  if (w.is_new_2027) badges.push(`<span class="badge badge-new">New 2027</span>`);
  $("modalWordMeta").innerHTML = badges.join("");

  const mw = w.mw || {};
  const defs = [];
  if (w.pdf_definition) defs.push(`[2027 Bee Guide] ${w.pdf_definition}`);
  (mw.definitions || []).forEach((d) => defs.push(d));

  $("modalBody").innerHTML = `
    <div class="audio-strip" style="margin-bottom:14px">
      <button class="btn btn-primary btn-sm" id="modalPlayBtn">🔊 Play Pronunciation</button>
      <span class="phonetic-text">${mw.phonetic ? "\\" + escapeHtml(mw.phonetic) + "\\" : ""}</span>
      <span class="syllable-text">${mw.syllables ? "(" + escapeHtml(mw.syllables) + ")" : ""}</span>
    </div>
    <div class="stage-card" style="margin-bottom:14px">
      <div class="stage-top-meta">
        <div><span class="stage-label">Part of Speech</span><div>${escapeHtml(mw.part_of_speech || "—")}</div></div>
        <div><span class="stage-label">Language of Origin</span><div>${escapeHtml(mw.etymology || "—")}</div></div>
      </div>
      <div>
        <span class="stage-label">Definitions</span>
        ${defs.length ? `<ol id="modalDefinitions" class="definition-list">${defs.map((d, idx) => `<li>${escapeHtml(d)} <button type="button" class="speak-mini-btn" data-def-idx="${idx}" title="Read definition aloud">🔊</button></li>`).join("")}</ol>` : '<div class="muted small">No definitions cached.</div>'}
      </div>
      ${w.word_story ? `<details class="story-details"><summary>📖 Word Story</summary><div class="story-body">${escapeHtml(w.word_story)}</div></details>` : ""}
    </div>
    <div class="form-field" style="margin-bottom:14px">
      <label>Parent Notes</label>
      <div class="input-with-btn">
        <input type="text" id="modalNoteInput" class="input" value="${escapeHtml(w.notes || "")}" placeholder="Memory cue or mistake reminder..." />
        <button class="btn btn-secondary btn-sm" id="modalSaveNoteBtn">Save Note</button>
      </div>
    </div>
    <div class="two-col">
      <div>
        <h3>2027 Attempts (${w.correct_2027}/${w.total_2027})</h3>
        ${w.attempts?.length ? w.attempts.map((a) => `<div class="small">${a.session_date}: <b class="${a.correct ? "counter-good" : "counter-bad"}">${a.correct ? "✓ Correct" : "✗ Missed"}</b> ${a.mistake_note ? "— " + escapeHtml(a.mistake_note) : ""}</div>`).join("") : '<div class="muted small">None yet</div>'}
      </div>
      <div>
        <h3>2024–25 History (${w.correct_hist}/${w.total_hist})</h3>
        ${w.historical_attempts?.length ? w.historical_attempts.map((h) => `<div class="small">${escapeHtml(h.test_date)} (${escapeHtml(h.sheet_name)}): <b class="${h.correct ? "counter-good" : "counter-bad"}">${h.correct ? "✓" : "✗"}</b></div>`).join("") : '<div class="muted small">Not tested in 2024–25</div>'}
      </div>
    </div>
  `;

  $("modalPlayBtn").addEventListener("click", () => playWordAudio(w, false));
  $("modalBody")
    .querySelectorAll("#modalDefinitions .speak-mini-btn")
    .forEach((btn) => {
      btn.addEventListener("click", () => speakTextTTS(defs[Number(btn.dataset.defIdx)]));
    });
  $("modalSaveNoteBtn").addEventListener("click", async () => {
    const val = $("modalNoteInput").value;
    await api(`/api/words/${w.id}`, { method: "PATCH", body: JSON.stringify({ notes: val }) });
    showToast("Note saved");
    loadWordBank();
  });
};

$("closeWordModal").addEventListener("click", () => $("wordModal").classList.add("hidden"));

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
  const cards = [...(state.stats.levels || []), state.stats.new_2027];
  $("progressLevelCards").innerHTML = cards
    .map((l) => {
      const cov = l.total_words > 0 ? Math.round((l.unique_tested / l.total_words) * 100) : 0;
      return `
        <div class="level-card">
          <div class="level-card-top">
            <span class="badge ${levelBadgeClass(l.level)}">${escapeHtml(l.level)}</span>
            <span class="muted small">${cov}% covered</span>
          </div>
          <div class="progress-track"><div class="progress-fill" style="width:${cov}%"></div></div>
          <div class="level-card-metrics">
            <div><b>${l.unique_tested}/${l.total_words}</b><span class="muted">Tested</span></div>
            <div><b>${pctText(l.accuracy)}</b><span class="muted">Accuracy</span></div>
            <div><b>${l.needs_review || 0}</b><span class="muted">Review</span></div>
          </div>
        </div>`;
    })
    .join("");

  const h = state.stats.history || {};
  $("pastHistorySummary").innerHTML = `
    <p>Imported from <b>Spelling Bee Test.xlsx</b> (2024 & 2025 sheets):</p>
    <ul class="definition-list">
      <li><b>${h.total_attempts || 0}</b> total past attempts logged</li>
      <li><b>${pctText(h.accuracy)}</b> historical accuracy</li>
      <li><b>${h.matched_2027_words || 0}</b> words overlap with the 2027 word list</li>
      <li><b>${h.missed_2027_words || 0}</b> overlapping 2027 words had at least one past miss</li>
    </ul>
  `;
}

async function loadSessionsList() {
  const sessions = await api("/api/sessions");
  const wrap = $("sessionsListWrap");
  if (!sessions.length) {
    wrap.innerHTML = `<p class="muted">No 2027 sessions recorded yet. Start one on the Practice tab!</p>`;
    return;
  }
  wrap.innerHTML = sessions
    .map(
      (s) => `
      <div class="session-row" onclick="toggleSessionDetail(${s.id}, this)">
        <div class="session-row-head">
          <div>
            <b>${escapeHtml(s.title)}</b>
            <div class="muted small">${escapeHtml(s.session_date)} · ${escapeHtml(s.strategy)}</div>
          </div>
          <div class="session-row-right">
            <div>
              <b>${s.correct_count || 0}/${s.tested_count || 0}</b>
              <span class="muted small">(${pctText(s.accuracy)})</span>
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-sm btn-delete-session"
              data-title="${escapeHtml(s.title)}"
              data-count="${s.tested_count || 0}"
              title="Delete this session and its attempts"
              onclick="deleteSession(event, ${s.id}, this)"
            >🗑 Delete</button>
          </div>
        </div>
        <div class="session-row-detail hidden"></div>
      </div>`
    )
    .join("");
}

window.deleteSession = async (ev, sessionId, btnEl) => {
  ev.stopPropagation();
  const title = btnEl?.dataset?.title || "this session";
  const count = Number(btnEl?.dataset?.count || 0);
  if (
    !window.confirm(
      `Delete "${title}" (${count} attempt${count === 1 ? "" : "s"})? This will remove its 2027 progress and cannot be undone.`
    )
  ) {
    return;
  }
  try {
    await api(`/api/sessions/${sessionId}`, { method: "DELETE" });
    state.wordCache.clear();
    await Promise.all([refreshStats(), loadSessionsList()]);
    if (state.wb.items.length > 0) {
      loadWordBank();
    }
    showToast("Session deleted");
  } catch (err) {
    showToast(err.message);
  }
};

window.toggleSessionDetail = async (sessionId, rowEl) => {
  const detailEl = rowEl.querySelector(".session-row-detail");
  if (!detailEl.classList.contains("hidden")) {
    detailEl.classList.add("hidden");
    return;
  }
  detailEl.classList.remove("hidden");
  detailEl.innerHTML = '<span class="muted small">Loading...</span>';
  const data = await api(`/api/sessions/${sessionId}`);
  if (!data.attempts.length) {
    detailEl.innerHTML = '<span class="muted small">No words scored in this session.</span>';
    return;
  }
  detailEl.innerHTML = data.attempts
    .map(
      (a) => `<span class="badge ${a.correct ? "badge-two" : "badge-past-miss"}" title="${escapeHtml(a.mistake_note || "")}">${a.correct ? "✓" : "✗"} ${escapeHtml(a.word)}</span>`
    )
    .join("");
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
}

function updateCacheStatsDisplay() {
  if (!state.stats) return;
  const c = state.stats.cache || {};
  $("cacheStatsText").textContent = `${c.cached_words || 0} dictionary entries and ${c.cached_audio || 0} MP3 audio files cached locally.`;
}

/* ==================== BOOT ==================== */
async function boot() {
  initSetupControls();
  initWordBank();
  initSettingsControls();

  if ("speechSynthesis" in window) {
    window.speechSynthesis.onvoiceschanged = loadVoices;
  }

  await loadSettings();
  await refreshStats();
  updateCacheStatsDisplay();
}

boot().catch((err) => showToast(`Startup error: ${err.message}`, 5000));
