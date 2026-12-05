/* Spelling Bee 2027 Study Companion SPA */

const state = {
  stats: null,
  settings: null,
  voices: [],
  // Practice setup
  setup: {
    level: "Two Bee",
    strategy: "smart_mix",
    count: 25,
    startLetter: "A",
  },
  // Active quiz session
  session: null,
  queue: [],
  idx: 0,
  correctCount: 0,
  missedCount: 0,
  streak: 0,
  historyLog: [], // {attemptId, wordId, word, level, correct, mistakeNote, idx}
  wordState: {
    attemptRecorded: false,
    attemptId: null,
    firstTryCorrect: null,
    revealed: false,
    solved: false,
    wrongGuesses: [],
  },
  wordCache: new Map(), // wordId -> full word detail from /api/words/{id}
  audioEl: new Audio(),
  activeModalWordId: null,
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

function escapeRegExp(str) {
  return String(str || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function normalizeForCheck(str) {
  return String(str || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/’/g, "'")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function getAcceptedSpellings(wordObj) {
  const accepted = new Set();
  const addCandidate = (raw) => {
    const cleaned = String(raw || "").replace(/\*+$/g, "").trim();
    const norm = normalizeForCheck(cleaned);
    if (norm) accepted.add(norm);
    if (cleaned.includes("/")) {
      cleaned.split("/").forEach((part) => {
        const pn = normalizeForCheck(part);
        if (pn) accepted.add(pn);
      });
    }
  };
  addCandidate(wordObj?.word);
  (wordObj?.alt_spellings || []).forEach((alt) => {
    if (typeof alt === "string") addCandidate(alt);
    else if (alt && typeof alt === "object") {
      addCandidate(alt.word);
      addCandidate(alt.display);
    }
  });
  return accepted;
}

function maskWordInText(text, wordObj) {
  if (!text || !wordObj) return text || "";
  const rawTerms = new Set();
  const collectTerm = (raw) => {
    const cleaned = String(raw || "").replace(/\*+$/g, "").trim();
    if (!cleaned) return;
    rawTerms.add(cleaned);
    const ascii = cleaned.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    if (ascii) rawTerms.add(ascii);
    if (cleaned.includes("/")) {
      cleaned.split("/").forEach((p) => {
        const pt = p.trim();
        if (pt) {
          rawTerms.add(pt);
          const pa = pt.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
          if (pa) rawTerms.add(pa);
        }
      });
    }
  };
  collectTerm(wordObj.word);
  (wordObj.alt_spellings || []).forEach((alt) => {
    if (typeof alt === "string") collectTerm(alt);
    else if (alt && typeof alt === "object") {
      collectTerm(alt.word);
      collectTerm(alt.display);
    }
  });

  const sorted = [...rawTerms].filter((t) => t.length >= 2).sort((a, b) => b.length - a.length);
  if (!sorted.length) return text;
  const pattern = sorted.map((t) => `${escapeRegExp(t)}(?:s|es|ed|ing)?`).join("|");
  const re = new RegExp(`(^|[^\\p{L}\\p{N}])(?:${pattern})(?=$|[^\\p{L}\\p{N}])`, "giu");
  return text.replace(re, "$1_____");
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
  }

  $("setupQuickStats").innerHTML = `
    <div class="quick-stat-chip"><b>${stats.overall.reviewed_count} / ${stats.overall.total_words}</b><span>Words Reviewed</span></div>
    <div class="quick-stat-chip"><b>${stats.overall.unique_tested} / ${stats.overall.total_words}</b><span>2027 Practiced</span></div>
    <div class="quick-stat-chip"><b>${pctText(stats.overall.accuracy)}</b><span>2027 Accuracy</span></div>
    <div class="quick-stat-chip"><b>${stats.overall.needs_review || 0}</b><span>Need Review</span></div>
  `;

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

/* ==================== PRACTICE SETUP & LISTEN-AND-TYPE QUIZ ==================== */
function initSetupControls() {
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

function resetWordState() {
  state.wordState = {
    attemptRecorded: false,
    attemptId: null,
    firstTryCorrect: null,
    revealed: false,
    solved: false,
    wrongGuesses: [],
  };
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
    resetWordState();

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

function updateSessionCountersUI() {
  $("sessionProgressText").textContent = `Word ${Math.min(state.idx + 1, state.queue.length)} / ${state.queue.length}`;
  $("sessionProgressBar").style.width = `${Math.round((state.idx / state.queue.length) * 100)}%`;
  $("sessionCorrectCount").textContent = state.correctCount;
  $("sessionMissedCount").textContent = state.missedCount;
  $("sessionStreak").textContent = state.streak;
  $("undoBtn").disabled = state.historyLog.length === 0;
}

async function renderActiveWord() {
  if (state.idx >= state.queue.length) {
    await finishSession();
    return;
  }

  resetWordState();
  const baseWord = state.queue[state.idx];
  $("sessionTitleLabel").textContent = state.session.title;
  updateSessionCountersUI();

  const inp = $("spellingInput");
  inp.value = "";
  inp.disabled = false;
  $("checkSpellingBtn").disabled = false;
  $("showAnswerBtn").disabled = false;
  $("nextWordBtn").classList.add("hidden");
  $("spellingFeedback").className = "feedback-banner hidden";
  $("spellingFeedback").textContent = "";

  renderWordCardUI(baseWord, null);
  inp.focus();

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
  const revealed = state.wordState.revealed;

  // Badges
  const badges = [`<span class="badge ${levelBadgeClass(wordObj.level)}">${escapeHtml(wordObj.level)}</span>`];
  if (wordObj.is_new_2027) badges.push(`<span class="badge badge-new">New 2027</span>`);
  $("activeBadges").innerHTML = badges.join("");

  const starBtn = $("activeStarBtn");
  starBtn.textContent = wordObj.is_starred ? "★" : "☆";
  starBtn.classList.toggle("starred", !!wordObj.is_starred);

  // Word visibility (anti-spoiler)
  $("activeWordHiddenBanner").classList.toggle("hidden", revealed);
  $("activeWordRevealWrap").classList.toggle("hidden", !revealed);
  $("activeWordText").textContent = wordObj.word;

  const alts = wordObj.alt_spellings || [];
  $("activeAltSpellings").textContent =
    revealed && alts.length ? `Also accepted: ${alts.map((a) => a.display || a.word).join(" / ")}` : "";

  // History pills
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

  // Phonetics & Syllables stay hidden until revealed
  $("activePhonetic").textContent = mw?.phonetic ? `\\${mw.phonetic}\\` : "";
  $("activeSyllables").textContent = mw?.syllables ? `(${mw.syllables})` : "";
  $("activePhonetic").classList.toggle("hidden", !revealed || !mw?.phonetic);
  $("activeSyllables").classList.toggle("hidden", !revealed || !mw?.syllables);
  $("activeAudioSource").textContent = mw?.audio_url ? `Merriam-Webster (${mw.source})` : "Speech Synthesis";

  // Stage Clues Card
  $("activePos").textContent = mw?.part_of_speech || "—";
  $("activeEtymology").textContent = mw?.etymology || "—";

  const rawDefs = [];
  if (wordObj.pdf_definition) rawDefs.push(`[2027 Bee Guide] ${wordObj.pdf_definition}`);
  (mw?.definitions || []).forEach((d) => rawDefs.push(d));

  const defList = $("activeDefinitions");
  defList.innerHTML = "";
  if (rawDefs.length) {
    rawDefs.forEach((rawDef) => {
      const displayDef = revealed ? rawDef : maskWordInText(rawDef, wordObj);
      const li = document.createElement("li");
      li.innerHTML = `${escapeHtml(displayDef)} <button type="button" class="speak-mini-btn" title="Read definition aloud">🔊</button>`;
      li.querySelector("button").addEventListener("click", () => speakTextTTS(displayDef));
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
  $("activeExamples").innerHTML = examples
    .map((ex) => {
      const shown = revealed ? ex : maskWordInText(ex, wordObj);
      return `<li>${escapeHtml(shown)}</li>`;
    })
    .join("");

  const altProns = mw?.alt_phonetics || [];
  $("activeAltPronsWrap").classList.toggle("hidden", !revealed || altProns.length === 0);
  $("activeAltProns").textContent = altProns.map((p) => `\\${p}\\`).join("  ·  ");

  if (revealed && wordObj.word_story) {
    $("activeStoryWrap").classList.remove("hidden");
    $("activeStoryWrap").open = false;
    $("activeStoryText").textContent = wordObj.word_story;
  } else {
    $("activeStoryWrap").classList.add("hidden");
  }

  if (revealed && wordObj.notes) {
    $("activeNotesBanner").classList.remove("hidden");
    $("activeNotesBanner").textContent = `Study note: ${wordObj.notes}`;
  } else {
    $("activeNotesBanner").classList.add("hidden");
  }
}

async function recordAttempt(wordObj, correct, mistakeNote) {
  const saved = await api("/api/attempts", {
    method: "POST",
    body: JSON.stringify({
      session_id: state.session.id,
      word_id: wordObj.id,
      correct,
      mistake_note: mistakeNote,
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
    mistakeNote,
    idx: state.idx,
  });

  // Backend automatically marks word as reviewed; sync local caches
  wordObj.is_reviewed = true;
  if (state.wordCache.has(wordObj.id)) {
    state.wordCache.get(wordObj.id).is_reviewed = true;
  }
  const wbItem = state.wb.items.find((w) => w.id === wordObj.id);
  if (wbItem) wbItem.is_reviewed = true;

  updateSessionCountersUI();
  return saved;
}

function showFeedback(kindClass, text) {
  const fb = $("spellingFeedback");
  fb.className = `feedback-banner ${kindClass}`;
  fb.textContent = text;
}

async function handleCheckSpelling() {
  if (!state.session || state.idx >= state.queue.length) return;
  const ws = state.wordState;
  if (ws.revealed) {
    await advanceToNextWord();
    return;
  }

  const inp = $("spellingInput");
  const raw = inp.value.trim();
  if (!raw) {
    inp.focus();
    return;
  }

  const baseWord = state.queue[state.idx];
  const detail = state.wordCache.get(baseWord.id) || baseWord;
  const accepted = getAcceptedSpellings(detail);
  const isMatch = accepted.has(normalizeForCheck(raw));

  if (isMatch) {
    if (!ws.attemptRecorded) {
      const saved = await recordAttempt(detail, true, "");
      ws.attemptRecorded = true;
      ws.attemptId = saved.id;
      ws.firstTryCorrect = true;
    }
    ws.revealed = true;
    ws.solved = true;
    renderWordCardUI(detail, detail.mw);

    inp.disabled = true;
    $("checkSpellingBtn").disabled = true;
    $("showAnswerBtn").disabled = true;
    const nextBtn = $("nextWordBtn");
    nextBtn.classList.remove("hidden");

    if (ws.firstTryCorrect) {
      showFeedback("feedback-good", `✓ Correct! "${detail.word}"`);
    } else {
      showFeedback(
        "feedback-info",
        `✓ You spelled "${detail.word}" correctly on retry (first attempt was marked Missed).`
      );
    }
    nextBtn.focus();
  } else {
    ws.wrongGuesses.push(raw);
    if (!ws.attemptRecorded) {
      const saved = await recordAttempt(detail, false, `Typed: ${raw}`);
      ws.attemptRecorded = true;
      ws.attemptId = saved.id;
      ws.firstTryCorrect = false;
    }
    showFeedback(
      "feedback-bad",
      `✗ Not quite — you typed "${raw}". Try again or click Show Answer.`
    );
    inp.focus();
    inp.select();
  }
}

async function handleShowAnswer() {
  if (!state.session || state.idx >= state.queue.length) return;
  const ws = state.wordState;
  if (ws.revealed) return;

  const baseWord = state.queue[state.idx];
  const detail = state.wordCache.get(baseWord.id) || baseWord;

  if (!ws.attemptRecorded) {
    const saved = await recordAttempt(detail, false, "Revealed without spelling");
    ws.attemptRecorded = true;
    ws.attemptId = saved.id;
    ws.firstTryCorrect = false;
  }

  ws.revealed = true;
  ws.solved = false;
  renderWordCardUI(detail, detail.mw);

  $("spellingInput").disabled = true;
  $("checkSpellingBtn").disabled = true;
  $("showAnswerBtn").disabled = true;

  const priorText = ws.wrongGuesses.length
    ? ` (Your guesses: ${ws.wrongGuesses.map((g) => `"${g}"`).join(", ")})`
    : "";
  showFeedback("feedback-info", `Correct spelling: ${detail.word}${priorText}`);

  const nextBtn = $("nextWordBtn");
  nextBtn.classList.remove("hidden");
  nextBtn.focus();
}

async function advanceToNextWord() {
  if (!state.session || state.idx >= state.queue.length) return;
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

function initPracticeActionControls() {
  $("playAudioBtn").addEventListener("click", () => {
    const cur = state.queue[state.idx];
    if (!cur) return;
    const detail = state.wordCache.get(cur.id) || cur;
    playWordAudio(detail, false);
  });

  $("playSlowBtn").addEventListener("click", () => {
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

  $("checkSpellingBtn").addEventListener("click", () => handleCheckSpelling());
  $("showAnswerBtn").addEventListener("click", () => handleShowAnswer());
  $("nextWordBtn").addEventListener("click", () => advanceToNextWord());
  $("skipBtn").addEventListener("click", () => skipCurrentWord());
  $("undoBtn").addEventListener("click", () => undoLastAttempt());
  $("endSessionBtn").addEventListener("click", () => finishSession());

  $("spellingInput").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleCheckSpelling();
    }
  });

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

  $("summaryExportExcelBtn").addEventListener("click", () => triggerFileExport("excel"));

  // Global keyboard shortcuts during active quiz
  document.addEventListener("keydown", (e) => {
    const isActive =
      !$("practiceActive").classList.contains("hidden") &&
      $("tab-practice").classList.contains("active");
    if (!isActive) return;

    if (e.altKey && (e.key === "p" || e.key === "P")) {
      e.preventDefault();
      $("playAudioBtn").click();
      return;
    }
    if (e.altKey && (e.key === "r" || e.key === "R")) {
      e.preventDefault();
      $("playSlowBtn").click();
      return;
    }
    if (e.altKey && (e.key === "h" || e.key === "H")) {
      e.preventDefault();
      handleShowAnswer();
      return;
    }

    const tag = (document.activeElement?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
      return;
    }

    if (e.code === "Space") {
      e.preventDefault();
      $("playAudioBtn").click();
    } else if (e.key === "r" || e.key === "R") {
      e.preventDefault();
      $("playSlowBtn").click();
    } else if (e.key === "Enter" && state.wordState.revealed) {
      e.preventDefault();
      advanceToNextWord();
    }
  });
}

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

async function fetchWordDetailCached(wordId) {
  return fetchWordDetail(wordId);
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
    tbody.innerHTML = `<tr><td colspan="8" class="muted" style="text-align:center; padding: 24px;">No words match the selected filters.</td></tr>`;
    return;
  }

  tbody.innerHTML = res.items
    .map((w) => {
      const score27 = w.total_2027 > 0 ? `${w.correct_2027}/${w.total_2027} (${pctText(w.accuracy_2027)})` : "Untested";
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
          <td>${score27}</td>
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
    const detail = await fetchWordDetailCached(wordId);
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
    <div class="two-col">
      <div>
        <h3>2027 Practice (${w.correct_2027}/${w.total_2027})</h3>
        ${
          w.attempts?.length
            ? w.attempts
                .map(
                  (a) =>
                    `<div class="small">${escapeHtml(a.session_date)}: <b class="${
                      a.correct ? "counter-good" : "counter-bad"
                    }">${a.correct ? "✓ Correct" : "✗ Missed"}</b> ${
                      a.mistake_note ? "— " + escapeHtml(a.mistake_note) : ""
                    }</div>`
                )
                .join("")
            : '<div class="muted small">None yet</div>'
        }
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
  const ov = state.stats.overall || {
    total_words: 0,
    reviewed_count: 0,
    unreviewed_count: 0,
    reviewed_pct: 0,
    unique_tested: 0,
    accuracy: null,
  };
  const ovPct = Math.round((ov.reviewed_pct || 0) * 100);
  $("overallProgressCard").innerHTML = `
    <div class="overall-top">
      <div>
        <h2>Overall 2027 Coverage</h2>
        <div class="muted small">
          <b>${ov.reviewed_count.toLocaleString()}</b> of <b>${ov.total_words.toLocaleString()}</b> words reviewed
          · <b>${ov.unreviewed_count.toLocaleString()}</b> remaining
          · <b>${(ov.unique_tested || 0).toLocaleString()}</b> quizzed (${pctText(ov.accuracy)} accuracy)
        </div>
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
            <div><b>${(l.unique_tested || 0).toLocaleString()}</b><span class="muted">Practiced</span></div>
            <div><b>${pctText(l.accuracy)}</b><span class="muted">Accuracy</span></div>
          </div>
        </div>`;
    })
    .join("");

  const h = state.stats.history || {};
  $("pastHistorySummary").innerHTML = `
    <p>Imported from <b>Spelling Bee Test.xlsx</b> (2024 &amp; 2025 sheets):</p>
    <ul class="definition-list">
      <li><b>${(h.total_attempts || 0).toLocaleString()}</b> total past attempts logged</li>
      <li><b>${pctText(h.accuracy)}</b> historical accuracy</li>
      <li><b>${(h.matched_2027_words || 0).toLocaleString()}</b> words overlap with the 2027 word list</li>
      <li><b>${(h.missed_2027_words || 0).toLocaleString()}</b> overlapping 2027 words had at least one past miss</li>
    </ul>
  `;
}

async function loadSessionsList() {
  const sessions = await api("/api/sessions");
  const wrap = $("sessionsListWrap");
  if (!sessions.length) {
    wrap.innerHTML = `<p class="muted">No 2027 practice sessions recorded yet. Start one on the Practice tab!</p>`;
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
      `Delete "${title}" (${count} attempt${count === 1 ? "" : "s"})? This will remove its 2027 practice scores and cannot be undone.`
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
      (a) =>
        `<span class="badge ${a.correct ? "badge-two" : "badge-past-miss"}" title="${escapeHtml(
          a.mistake_note || ""
        )}">${a.correct ? "✓" : "✗"} ${escapeHtml(a.word)}</span>`
    )
    .join("");
};

window.jumpToLevel = (level) => {
  state.wb.level = level;
  state.wb.offset = 0;
  $("wbLevelFilter").value = level;
  switchTab("wordbank");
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
  initSetupControls();
  initPracticeActionControls();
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
