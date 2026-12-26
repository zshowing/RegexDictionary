/**
 * Main UI Controller for English Word Regex Search Workbench.
 * Coordinates Web Worker search, indexed hover/touch linked highlighting,
 * debounced undo history, URL sharing, favorites/history, length filtering,
 * native pronunciation/lookup dialog, theme toggling, and mobile navigation.
 */

import {
  TOKEN_COLORS,
  compileRegexBundle,
  escapeHtml,
} from "./regex-engine.js";

/* ==========================================================================
   1. Constants & DOM References
   ========================================================================== */

const PAGE_SIZE = 120;
const ACTIVE_HIGHLIGHT_MS = 1200;
const SEARCH_TIMEOUT_MS = 2800;
const UNDO_MERGE_DELAY_MS = 450;
const MAX_HISTORY = 40;
const MAX_RECENT_SEARCHES = 15;
const MAX_FAVORITES = 30;
const MAX_COPY_EXPORT_COUNT = 2000;
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB safety guard

const THEME_STORAGE_KEY = "regex-dict-theme";
const VIEW_STORAGE_KEY = "regex-dict-view";
const FAVORITES_STORAGE_KEY = "regex-dict-favorites";
const RECENT_STORAGE_KEY = "regex-dict-recent";
const DEFAULT_PATTERN = "^un.*ed$";
const DEFAULT_HINT_TEXT = "点击下方按键将符号插入光标位置，悬停可预览说明。";

const dom = {
  loadStatus: document.getElementById("loadStatus"),
  mobileDictMeta: document.getElementById("mobileDictMeta"),
  dictFile: document.getElementById("dictFile"),
  resetDictBtn: document.getElementById("resetDictBtn"),
  uploadDictBtn: document.getElementById("uploadDictBtn"),
  themeToggleBtn: document.getElementById("themeToggleBtn"),

  patternInput: document.getElementById("patternInput"),
  favoritePatternBtn: document.getElementById("favoritePatternBtn"),
  savedPanelToggleBtn: document.getElementById("savedPanelToggleBtn"),
  savedDrawer: document.getElementById("savedDrawer"),
  savedTabBtns: Array.from(document.querySelectorAll("[data-saved-tab]")),
  favCountBadge: document.getElementById("favCountBadge"),
  recentCountBadge: document.getElementById("recentCountBadge"),
  clearSavedTabBtn: document.getElementById("clearSavedTabBtn"),
  savedList: document.getElementById("savedList"),
  undoPatternBtn: document.getElementById("undoPatternBtn"),
  copyPatternBtn: document.getElementById("copyPatternBtn"),
  shareLinkBtn: document.getElementById("shareLinkBtn"),
  clearPatternBtn: document.getElementById("clearPatternBtn"),
  matchModeBtns: Array.from(document.querySelectorAll("[data-match-mode]")),
  caseToggleBtn: document.getElementById("caseToggleBtn"),

  regexTrack: document.getElementById("regexTrack"),
  unlockTokenBtn: document.getElementById("unlockTokenBtn"),
  tokenInspector: document.getElementById("tokenInspector"),
  inspectorCode: document.getElementById("inspectorCode"),
  inspectorDesc: document.getElementById("inspectorDesc"),
  regexError: document.getElementById("regexError"),

  hintCard: document.getElementById("hintCard"),
  tokenBtns: Array.from(document.querySelectorAll(".token-btn")),
  quickKeys: Array.from(document.querySelectorAll(".quick-key")),
  exampleTabBtns: Array.from(document.querySelectorAll("[data-example-tab]")),
  exampleBtns: Array.from(document.querySelectorAll(".example-btn")),
  exampleNote: document.getElementById("exampleNote"),

  explainSurface: document.querySelector(".explain-surface"),
  tokenCountMeta: document.getElementById("tokenCountMeta"),
  toggleLegendBtn: document.getElementById("toggleLegendBtn"),
  tokenLegend: document.getElementById("tokenLegend"),

  matchCount: document.getElementById("matchCount"),
  shownCount: document.getElementById("shownCount"),
  timingSep: document.getElementById("timingSep"),
  searchTiming: document.getElementById("searchTiming"),
  sortBtns: Array.from(document.querySelectorAll("[data-sort]")),
  viewBtns: Array.from(document.querySelectorAll("[data-view]")),
  copyMatchesBtn: document.getElementById("copyMatchesBtn"),
  exportMatchesBtn: document.getElementById("exportMatchesBtn"),

  minLenInput: document.getElementById("minLenInput"),
  maxLenInput: document.getElementById("maxLenInput"),
  clearLenBtn: document.getElementById("clearLenBtn"),

  resultList: document.getElementById("resultList"),
  loadMoreWrap: document.getElementById("loadMoreWrap"),
  loadMoreBtn: document.getElementById("loadMoreBtn"),

  wordDialog: document.getElementById("wordDialog"),
  dialogWordTitle: document.getElementById("dialogWordTitle"),
  dialogPhonetic: document.getElementById("dialogPhonetic"),
  dialogSpeakUsBtn: document.getElementById("dialogSpeakUsBtn"),
  dialogSpeakUkBtn: document.getElementById("dialogSpeakUkBtn"),
  dialogCloseBtn: document.getElementById("dialogCloseBtn"),
  dialogLocalDef: document.getElementById("dialogLocalDef"),
  dialogBody: document.getElementById("dialogBody"),
  linkCambridge: document.getElementById("linkCambridge"),
  linkMerriam: document.getElementById("linkMerriam"),
  linkYoudao: document.getElementById("linkYoudao"),

  mobileTabs: Array.from(document.querySelectorAll("[data-target-tab]")),
  mobileResultCount: document.getElementById("mobileResultCount"),
  toast: document.getElementById("toast"),
};

/* ==========================================================================
   2. Application State
   ========================================================================== */

const state = {
  dictReady: false,
  dictCount: 0,
  dictSource: "内置词典",
  dictHasDefinitions: false,
  customDictText: null,
  isCustomDict: false,
  autoSearchOnLoad: true,
  loadRequestId: 0,

  wholeWord: true,
  caseInsensitive: true,
  sort: "alpha",
  viewMode: "list",
  minLen: null,
  maxLen: null,

  tokens: [],
  activeRange: null,
  activeTokenIds: new Set(),

  lockedTokenId: null,
  hoveredTokenId: null,
  linkedElements: [],
  linkedIndex: {
    track: new Map(),
    legend: new Map(),
    result: new Map(),
  },

  totalMatches: 0,
  shownItems: [],
  isLoadingMore: false,
  loadMoreByClick: false,

  history: [],
  lastPatternSnapshot: "",
  pendingUndoBase: null,
  undoMergeTimerId: null,
  isComposing: false,

  savedTab: "favorites",
  favorites: [],
  recentSearches: [],
  lastHintHtml: "",

  dialogWord: "",
  lookupCache: new Map(),
  lookupAbortController: null,

  worker: null,
  searchRequestId: 0,
  sliceRequestId: 0,
  exportRequestId: 0,
  searchTimeoutId: null,
  toastTimerId: null,
};

/* ==========================================================================
   3. Utility Helpers & Persistence
   ========================================================================== */

function debounce(fn, delay = 100) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), delay);
  };
}

function formatCompactCount(count) {
  if (count >= 10000) {
    return `${(count / 10000).toFixed(1)}万`;
  }
  return count.toLocaleString();
}

function showToast(message) {
  dom.toast.textContent = message;
  dom.toast.hidden = false;
  clearTimeout(state.toastTimerId);
  state.toastTimerId = setTimeout(() => {
    dom.toast.hidden = true;
  }, 2200);
}

function readJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota or private browsing errors
  }
}

async function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for iframe clipboard policies
    }
  }

  const helper = document.createElement("textarea");
  helper.value = text;
  helper.setAttribute("readonly", "");
  helper.style.position = "fixed";
  helper.style.opacity = "0";
  helper.style.left = "-9999px";
  document.body.appendChild(helper);
  helper.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  }
  helper.remove();
  return ok;
}

function downloadFile(filename, content, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function setLoadStatus(statusType, text) {
  dom.loadStatus.className = `dict-meta is-${statusType}`;
  dom.loadStatus.textContent = text;
  if (dom.mobileDictMeta) {
    dom.mobileDictMeta.className = `mobile-dict-meta is-${statusType}`;
    dom.mobileDictMeta.textContent = text;
  }
}

function showRegexError(message) {
  dom.regexError.hidden = false;
  dom.regexError.textContent = message;
}

function clearRegexError() {
  dom.regexError.hidden = true;
  dom.regexError.textContent = "";
}

function parseLengthInput(inputEl) {
  const raw = inputEl.value.trim();
  if (!raw) {
    return null;
  }
  const num = Number(raw);
  if (!Number.isInteger(num) || num <= 0) {
    return null;
  }
  return Math.min(num, 99);
}

/* ==========================================================================
   4. URL Query Sync & Theme Management
   ========================================================================== */

function buildShareUrl() {
  const url = new URL(window.location.href);
  const params = new URLSearchParams();
  const pattern = dom.patternInput.value;

  if (pattern && pattern !== DEFAULT_PATTERN) {
    params.set("q", pattern);
  }
  if (!state.wholeWord) {
    params.set("mode", "partial");
  }
  if (!state.caseInsensitive) {
    params.set("case", "1");
  }
  if (state.sort !== "alpha") {
    params.set("sort", state.sort);
  }
  if (state.minLen !== null) {
    params.set("min", String(state.minLen));
  }
  if (state.maxLen !== null) {
    params.set("max", String(state.maxLen));
  }
  if (state.viewMode !== "list") {
    params.set("view", state.viewMode);
  }

  const query = params.toString();
  url.search = query ? `?${query}` : "";
  return url.toString();
}

function syncUrlFromState() {
  try {
    const nextUrl = buildShareUrl();
    if (nextUrl !== window.location.href) {
      window.history.replaceState(null, "", nextUrl);
    }
  } catch {
    // Ignore history API restrictions on file:// origins
  }
}

function restoreStateFromUrl() {
  try {
    const savedView = localStorage.getItem(VIEW_STORAGE_KEY);
    if (savedView === "grid" || savedView === "list") {
      state.viewMode = savedView;
    }
  } catch {
    // Ignore
  }

  const params = new URLSearchParams(window.location.search);

  if (params.has("q")) {
    dom.patternInput.value = params.get("q") || "";
  }

  if (params.get("mode") === "partial") {
    state.wholeWord = false;
  } else if (params.get("mode") === "whole") {
    state.wholeWord = true;
  }

  if (params.get("case") === "1" || params.get("case") === "true") {
    state.caseInsensitive = false;
  } else if (params.get("case") === "0") {
    state.caseInsensitive = true;
  }

  const sortParam = params.get("sort");
  if (sortParam === "alpha" || sortParam === "shortest" || sortParam === "longest") {
    state.sort = sortParam;
  }

  const viewParam = params.get("view");
  if (viewParam === "list" || viewParam === "grid") {
    state.viewMode = viewParam;
  }

  const minParam = Number(params.get("min"));
  if (Number.isInteger(minParam) && minParam > 0) {
    state.minLen = Math.min(minParam, 99);
    dom.minLenInput.value = String(state.minLen);
  }

  const maxParam = Number(params.get("max"));
  if (Number.isInteger(maxParam) && maxParam > 0) {
    state.maxLen = Math.min(maxParam, 99);
    dom.maxLenInput.value = String(state.maxLen);
  }

  syncControlStates();
}

function syncControlStates() {
  for (const btn of dom.matchModeBtns) {
    const active = (btn.dataset.matchMode === "whole") === state.wholeWord;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  }

  dom.caseToggleBtn.classList.toggle("is-active", state.caseInsensitive);
  dom.caseToggleBtn.setAttribute("aria-pressed", String(state.caseInsensitive));
  dom.caseToggleBtn.textContent = state.caseInsensitive
    ? "忽略大小写 (i)"
    : "区分大小写";

  for (const btn of dom.sortBtns) {
    const active = btn.dataset.sort === state.sort;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  }

  for (const btn of dom.viewBtns) {
    const active = btn.dataset.view === state.viewMode;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  }
  dom.resultList.classList.toggle("is-grid", state.viewMode === "grid");

  dom.clearLenBtn.hidden = state.minLen === null && state.maxLen === null;

  const currentPattern = dom.patternInput.value;
  for (const btn of dom.exampleBtns) {
    btn.classList.toggle("is-active", btn.dataset.pattern === currentPattern);
  }
}

function setTheme(theme) {
  document.documentElement.dataset.theme = theme;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Ignore storage errors in private browsing
  }
}

function bindThemeToggle() {
  dom.themeToggleBtn.addEventListener("click", () => {
    const current = document.documentElement.dataset.theme === "dark" ? "dark" : "light";
    setTheme(current === "dark" ? "light" : "dark");
  });
}

/* ==========================================================================
   5. Undo History (Debounced Typing Merge), Saved Favorites & Recent List
   ========================================================================== */

function flushPendingUndoSnapshot() {
  clearTimeout(state.undoMergeTimerId);
  state.undoMergeTimerId = null;
  if (state.pendingUndoBase !== null) {
    pushHistory(state.pendingUndoBase);
    state.pendingUndoBase = null;
  }
}

function pushHistory(previousValue) {
  if (
    previousValue === undefined ||
    state.history[state.history.length - 1] === previousValue
  ) {
    return;
  }
  state.history.push(previousValue);
  if (state.history.length > MAX_HISTORY) {
    state.history.shift();
  }
  dom.undoPatternBtn.disabled = state.history.length === 0;
}

function recordTypingHistory(beforeValue) {
  if (state.pendingUndoBase === null) {
    state.pendingUndoBase = beforeValue;
  }
  clearTimeout(state.undoMergeTimerId);
  state.undoMergeTimerId = setTimeout(() => {
    flushPendingUndoSnapshot();
  }, UNDO_MERGE_DELAY_MS);
}

function undoPattern() {
  flushPendingUndoSnapshot();
  if (state.history.length === 0) {
    return;
  }
  const previous = state.history.pop();
  dom.undoPatternBtn.disabled = state.history.length === 0;
  dom.patternInput.value = previous;
  state.lastPatternSnapshot = previous;
  state.activeRange = null;
  dom.patternInput.focus();
  updateFavoriteButtonState();
  triggerSearch();
}

function buildHintHtml(snippet, hintText) {
  return `<strong>${escapeHtml(snippet)}</strong> · ${escapeHtml(hintText)}`;
}

function setHintHtml(html, persist = false) {
  dom.hintCard.innerHTML = html;
  if (persist) {
    state.lastHintHtml = html;
  }
}

function loadSavedLists() {
  state.favorites = readJsonStorage(FAVORITES_STORAGE_KEY, []);
  state.recentSearches = readJsonStorage(RECENT_STORAGE_KEY, []);
  updateFavoriteButtonState();
  renderSavedDrawer();
}

function updateFavoriteButtonState() {
  const pattern = dom.patternInput.value.trim();
  const exists = Boolean(pattern) && state.favorites.some((item) => item.pattern === pattern);
  dom.favoritePatternBtn.classList.toggle("is-active", exists);
  dom.favoritePatternBtn.setAttribute("aria-pressed", String(exists));
  dom.favoritePatternBtn.textContent = exists ? "★ 已收藏" : "☆ 收藏";
}

function toggleFavoriteCurrentPattern() {
  const pattern = dom.patternInput.value.trim();
  if (!pattern) {
    showToast("表达式为空，无法收藏");
    return;
  }

  const idx = state.favorites.findIndex((item) => item.pattern === pattern);
  if (idx >= 0) {
    state.favorites.splice(idx, 1);
    showToast("已取消收藏");
  } else {
    state.favorites.unshift({
      pattern,
      wholeWord: state.wholeWord,
      caseInsensitive: state.caseInsensitive,
      savedAt: Date.now(),
    });
    if (state.favorites.length > MAX_FAVORITES) {
      state.favorites.length = MAX_FAVORITES;
    }
    showToast("已收藏当前表达式");
  }

  writeJsonStorage(FAVORITES_STORAGE_KEY, state.favorites);
  updateFavoriteButtonState();
  renderSavedDrawer();
}

function recordRecentSearch(pattern, totalMatches) {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return;
  }
  const filtered = state.recentSearches.filter((item) => item.pattern !== trimmed);
  filtered.unshift({
    pattern: trimmed,
    wholeWord: state.wholeWord,
    caseInsensitive: state.caseInsensitive,
    total: totalMatches,
    savedAt: Date.now(),
  });
  if (filtered.length > MAX_RECENT_SEARCHES) {
    filtered.length = MAX_RECENT_SEARCHES;
  }
  state.recentSearches = filtered;
  writeJsonStorage(RECENT_STORAGE_KEY, state.recentSearches);
  renderSavedDrawer();
}

const recordRecentSearchDebounced = debounce(recordRecentSearch, 700);

function renderSavedDrawer() {
  dom.favCountBadge.textContent = String(state.favorites.length);
  dom.recentCountBadge.textContent = String(state.recentSearches.length);

  const items =
    state.savedTab === "favorites" ? state.favorites : state.recentSearches;
  dom.clearSavedTabBtn.hidden = items.length === 0;

  if (!items.length) {
    const emptyText =
      state.savedTab === "favorites"
        ? "暂无收藏表达式，点击上方「☆ 收藏」即可保存常用检索规则。"
        : "暂无最近搜索记录。";
    dom.savedList.innerHTML = `<p class="saved-empty">${emptyText}</p>`;
    return;
  }

  dom.savedList.innerHTML = items
    .map((item, idx) => {
      const modeBadge = item.wholeWord === false ? "包含" : "整词";
      const totalBadge =
        typeof item.total === "number" ? ` · ${item.total.toLocaleString()} 词` : "";
      return `<div class="saved-row">
        <button type="button" class="saved-apply-btn" data-saved-index="${idx}">
          <code>${escapeHtml(item.pattern)}</code>
          <span class="saved-meta">${modeBadge}${totalBadge}</span>
        </button>
        <button type="button" class="saved-del-btn" data-saved-delete="${idx}" aria-label="删除此条记录" title="删除">×</button>
      </div>`;
    })
    .join("");
}

/* ==========================================================================
   6. Web Worker Lifecycle & Catastrophic Backtracking Guard
   ========================================================================== */

function createSearchWorker() {
  if (state.worker) {
    state.worker.terminate();
  }

  const worker = new Worker(new URL("./search-worker.js", import.meta.url), {
    type: "module",
  });

  worker.addEventListener("message", handleWorkerMessage);
  worker.addEventListener("error", (err) => {
    setLoadStatus("error", "检索引擎异常，请刷新重试");
    showRegexError(`检索线程出错：${err.message || "未知错误"}`);
  });

  state.worker = worker;
  return worker;
}

function loadActiveDictionaryInWorker({ autoSearch = true } = {}) {
  state.dictReady = false;
  state.autoSearchOnLoad = autoSearch;
  state.loadRequestId += 1;
  const loadRequestId = state.loadRequestId;

  if (state.isCustomDict && state.customDictText !== null) {
    setLoadStatus("loading", `正在解析 ${state.dictSource}…`);
    state.worker.postMessage({
      type: "load-text",
      loadRequestId,
      text: state.customDictText,
      source: state.dictSource,
    });
  } else {
    setLoadStatus("loading", "正在加载内置词典…");
    state.worker.postMessage({
      type: "load-url",
      loadRequestId,
      url: new URL("../words_alpha.txt", import.meta.url).href,
      source: "内置词典",
    });
  }
}

function handleWorkerMessage(event) {
  const data = event.data;
  if (!data || typeof data !== "object") {
    return;
  }

  if (data.type === "loaded") {
    if (data.loadRequestId && data.loadRequestId !== state.loadRequestId) {
      return;
    }
    state.dictReady = true;
    state.dictCount = data.count;
    state.dictSource = data.source || "内置词典";
    state.dictHasDefinitions = Boolean(data.hasDefinitions);
    dom.resetDictBtn.hidden = !state.isCustomDict;

    const extras = [];
    if (data.hasDefinitions) {
      extras.push("含释义");
    }
    if (data.duplicateCount > 0) {
      extras.push(`已去重 ${data.duplicateCount.toLocaleString()}`);
    }
    const extraSuffix = extras.length ? `（${extras.join(" · ")}）` : "";
    setLoadStatus(
      "ready",
      `${state.dictSource} · ${data.count.toLocaleString()} 词条${extraSuffix}`
    );

    if (state.autoSearchOnLoad) {
      triggerSearch();
    }
    return;
  }

  if (data.type === "load-error") {
    if (data.loadRequestId && data.loadRequestId !== state.loadRequestId) {
      return;
    }
    if (data.keepPrevious && state.dictCount > 0) {
      state.dictReady = true;
      setLoadStatus(
        "ready",
        `${state.dictSource} · ${state.dictCount.toLocaleString()} 词条`
      );
      showToast(data.message || "词典文件无效，已保留原词典");
      return;
    }
    state.dictReady = false;
    setLoadStatus("error", "词典加载失败 · 可点击右上角导入 .txt");
    dom.resultList.innerHTML = `<li class="empty-result">词典加载失败（${escapeHtml(
      data.message
    )}）。请检查网络连接，或点击右上角「导入词典」加载本地 txt/tsv/csv 文件。</li>`;
    return;
  }

  if (data.type === "search-error") {
    if (data.requestId !== state.searchRequestId) {
      return;
    }
    clearTimeout(state.searchTimeoutId);
    showRegexError(`表达式语法错误：${data.message}`);
    renderEmptyResults("当前表达式无法编译，请根据上方提示修正语法。");
    return;
  }

  if (data.type === "search-result") {
    if (data.requestId !== state.searchRequestId) {
      return;
    }
    clearTimeout(state.searchTimeoutId);

    if (data.segmentError) {
      showRegexError(
        `表达式可正常匹配，但无法拆分为细粒度颜色（常见于复杂反向引用）：${data.segmentError}`
      );
    }

    state.totalMatches = data.total;
    state.shownItems = data.items;
    state.isLoadingMore = false;
    updateMatchStats(data.total, data.items.length, data.durationMs);
    renderResultItems(data.items, false);
    dom.resultList.scrollTop = 0;
    updateLoadMoreButton();
    applyLinkedHighlights();
    recordRecentSearchDebounced(dom.patternInput.value, data.total);
    return;
  }

  if (data.type === "slice-result") {
    if (data.requestId !== state.sliceRequestId) {
      return;
    }
    state.isLoadingMore = false;
    state.totalMatches = data.total;
    if (data.offset === 0) {
      state.shownItems = data.items;
      renderResultItems(data.items, false);
      dom.resultList.scrollTop = 0;
    } else {
      const prevLength = state.shownItems.length;
      state.shownItems = state.shownItems.concat(data.items);
      renderResultItems(data.items, true, prevLength);
      if (state.loadMoreByClick) {
        const firstNewEl = dom.resultList.children[prevLength];
        if (firstNewEl) {
          firstNewEl.scrollIntoView({ behavior: "smooth", block: "nearest" });
        }
      }
      state.loadMoreByClick = false;
    }
    updateMatchStats(state.totalMatches, state.shownItems.length, null);
    updateLoadMoreButton();
    applyLinkedHighlights();
    return;
  }

  if (data.type === "export-result") {
    if (data.requestId !== state.exportRequestId) {
      return;
    }
    if (!data.count) {
      showToast("当前没有可导出的匹配词");
      return;
    }

    if (data.mode === "download") {
      const ext = data.format === "csv" ? "csv" : data.format === "tsv" ? "tsv" : "txt";
      const mime =
        ext === "csv"
          ? "text/csv;charset=utf-8"
          : ext === "tsv"
            ? "text/tab-separated-values;charset=utf-8"
            : "text/plain;charset=utf-8";
      const stamp = new Date().toISOString().slice(0, 10);
      downloadFile(`matched-words-${stamp}.${ext}`, data.content, mime);
      showToast(`已导出 ${data.count.toLocaleString()} 个单词 (.${ext})`);
      return;
    }

    copyText(data.content).then((ok) => {
      if (!ok) {
        showToast("复制失败，请手动选择复制");
        return;
      }
      const suffix =
        data.total > data.count
          ? `（前 ${data.count.toLocaleString()} 条，完整结果请点击「导出」）`
          : "";
      showToast(`已复制 ${data.count.toLocaleString()} 个单词${suffix}`);
    });
  }
}

/* ==========================================================================
   7. Indexed Linked Highlighting (O(k) Lookup, Hover + Tap-to-Lock)
   ========================================================================== */

function rebuildIndexForContainer(targetMap, container, selector) {
  targetMap.clear();
  const nodes = container.querySelectorAll(selector);
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    const id = Number(el.dataset.tokenId);
    if (!Number.isInteger(id)) {
      continue;
    }
    let list = targetMap.get(id);
    if (!list) {
      list = [];
      targetMap.set(id, list);
    }
    list.push(el);
  }
}

function appendResultIndexFromNodes(startIdx) {
  const map = state.linkedIndex.result;
  const children = dom.resultList.children;
  for (let i = startIdx; i < children.length; i += 1) {
    const chips = children[i].querySelectorAll(".match-chip[data-token-id]");
    for (let j = 0; j < chips.length; j += 1) {
      const el = chips[j];
      const id = Number(el.dataset.tokenId);
      if (!Number.isInteger(id)) {
        continue;
      }
      let list = map.get(id);
      if (!list) {
        list = [];
        map.set(id, list);
      }
      list.push(el);
    }
  }
}

function getEffectiveLinkedTokenId() {
  if (Number.isInteger(state.lockedTokenId)) {
    return state.lockedTokenId;
  }
  if (Number.isInteger(state.hoveredTokenId)) {
    return state.hoveredTokenId;
  }
  return null;
}

function updateTokenInspector(tokenId) {
  dom.unlockTokenBtn.hidden = !Number.isInteger(state.lockedTokenId);

  if (!Number.isInteger(tokenId)) {
    dom.tokenInspector.hidden = true;
    return;
  }

  const token = state.tokens.find((item) => item.id === tokenId);
  if (!token) {
    dom.tokenInspector.hidden = true;
    return;
  }

  dom.tokenInspector.hidden = false;
  dom.inspectorCode.textContent = token.raw;
  dom.inspectorCode.className =
    token.colorIndex !== null
      ? `inspector-code color-${token.colorIndex}`
      : "inspector-code";
  const prefix = Number.isInteger(state.lockedTokenId) ? "已锁定 · " : "";
  dom.inspectorDesc.textContent = `${prefix}${token.description}`;
}

function clearLinkedElements() {
  for (let i = 0; i < state.linkedElements.length; i += 1) {
    state.linkedElements[i].classList.remove("is-linked");
  }
  state.linkedElements = [];
}

function applyLinkedHighlights() {
  clearLinkedElements();
  const id = getEffectiveLinkedTokenId();

  if (!Number.isInteger(id)) {
    document.body.classList.remove("has-linked-token");
    updateTokenInspector(null);
    return;
  }

  document.body.classList.add("has-linked-token");
  const buckets = [
    state.linkedIndex.track.get(id),
    state.linkedIndex.legend.get(id),
    state.linkedIndex.result.get(id),
  ];

  for (const bucket of buckets) {
    if (!bucket) {
      continue;
    }
    for (let i = 0; i < bucket.length; i += 1) {
      const el = bucket[i];
      el.classList.add("is-linked");
      state.linkedElements.push(el);
    }
  }
  updateTokenInspector(id);
}

function setHoveredToken(tokenId) {
  const normalized = Number.isInteger(tokenId) ? tokenId : null;
  if (state.hoveredTokenId === normalized) {
    return;
  }
  state.hoveredTokenId = normalized;
  applyLinkedHighlights();
}

function toggleLockedToken(tokenId, { focusSource = false } = {}) {
  if (!Number.isInteger(tokenId)) {
    return;
  }
  const willLock = state.lockedTokenId !== tokenId;
  state.lockedTokenId = willLock ? tokenId : null;
  applyLinkedHighlights();

  if (willLock && focusSource && window.matchMedia("(pointer: fine)").matches) {
    const token = state.tokens.find((item) => item.id === tokenId);
    if (token && token.end <= dom.patternInput.value.length) {
      dom.patternInput.focus();
      dom.patternInput.setSelectionRange(token.start, token.end);
    }
  }
}

function clearLockedToken() {
  if (state.lockedTokenId === null && state.hoveredTokenId === null) {
    return;
  }
  state.lockedTokenId = null;
  state.hoveredTokenId = null;
  applyLinkedHighlights();
}

function bindLinkedZone(container, selector, { focusSourceOnClick = false } = {}) {
  // Smooth hover for mouse pointers only; clears hover cleanly when over whitespace
  container.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse") {
      return;
    }
    const node =
      event.target instanceof Element ? event.target.closest(selector) : null;
    if (!node || !container.contains(node)) {
      setHoveredToken(null);
      return;
    }
    const id = Number(node.dataset.tokenId);
    if (Number.isInteger(id)) {
      setHoveredToken(id);
    } else {
      setHoveredToken(null);
    }
  });

  container.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "mouse") {
      return;
    }
    setHoveredToken(null);
  });

  // Tap/Click to lock highlight across Track, Legend, and Results
  container.addEventListener("click", (event) => {
    const node =
      event.target instanceof Element ? event.target.closest(selector) : null;
    if (!node || !container.contains(node)) {
      return;
    }
    const id = Number(node.dataset.tokenId);
    if (Number.isInteger(id)) {
      toggleLockedToken(id, { focusSource: focusSourceOnClick });
    }
  });
}

/* ==========================================================================
   8. Rendering Functions
   ========================================================================== */

function detectActiveTokens(tokens) {
  if (!state.activeRange || Date.now() > state.activeRange.expiresAt) {
    state.activeRange = null;
    state.activeTokenIds = new Set();
    return;
  }

  const active = tokens
    .filter(
      (token) =>
        token.end > state.activeRange.start && token.start < state.activeRange.end
    )
    .map((token) => token.id);
  state.activeTokenIds = new Set(active);
}

function renderRegexTrack(tokens) {
  if (!tokens.length) {
    dom.regexTrack.className = "regex-track is-empty";
    dom.regexTrack.textContent = "输入表达式后，这里会拆解为可联动的彩色片段。";
    state.linkedIndex.track.clear();
    return;
  }

  dom.regexTrack.className = "regex-track";
  dom.regexTrack.innerHTML = tokens
    .map((token) => {
      const colorClass =
        token.colorIndex !== null ? `color-${token.colorIndex}` : "";
      const nonConsuming = token.consumes ? "" : "is-non-consuming";
      const active = state.activeTokenIds.has(token.id) ? "is-active" : "";
      return `<button type="button" class="regex-chip ${colorClass} ${nonConsuming} ${active}" data-token-id="${
        token.id
      }" title="${escapeHtml(token.description)}">${escapeHtml(token.raw)}</button>`;
    })
    .join("");

  rebuildIndexForContainer(
    state.linkedIndex.track,
    dom.regexTrack,
    ".regex-chip[data-token-id]"
  );
}

function renderTokenLegend(tokens) {
  dom.tokenCountMeta.textContent = `${tokens.length} 段`;

  if (!tokens.length) {
    dom.tokenLegend.className = "token-legend is-empty";
    dom.tokenLegend.textContent =
      "输入表达式后，这里会逐段解释每个符号的含义，并与匹配结果颜色一一对应。";
    state.linkedIndex.legend.clear();
    return;
  }

  dom.tokenLegend.className = "token-legend";
  dom.tokenLegend.innerHTML = tokens
    .map((token) => {
      const colorClass =
        token.colorIndex !== null ? `color-${token.colorIndex}` : "";
      const nonConsuming = token.consumes ? "" : "is-non-consuming";
      const active = state.activeTokenIds.has(token.id) ? "is-active" : "";
      const roleLabel = token.consumes ? "匹配字符" : "定位/逻辑";
      return `<button type="button" class="token-card ${colorClass} ${nonConsuming} ${active}" data-token-id="${
        token.id
      }">
        <div class="token-head">
          <code>${escapeHtml(token.raw)}</code>
          <span>${roleLabel}</span>
        </div>
        <p>${escapeHtml(token.description)}</p>
      </button>`;
    })
    .join("");

  rebuildIndexForContainer(
    state.linkedIndex.legend,
    dom.tokenLegend,
    ".token-card[data-token-id]"
  );
}

function renderWordHtml(word, spans) {
  if (!spans || !spans.length) {
    return escapeHtml(word);
  }

  let html = "";
  let cursor = 0;

  for (const span of spans) {
    if (span.start > cursor) {
      html += escapeHtml(word.slice(cursor, span.start));
    }
    const chunk = escapeHtml(word.slice(span.start, span.end));
    const hasId = Number.isInteger(span.tokenId);
    const colorClass =
      Number.isInteger(span.colorIndex)
        ? `color-${span.colorIndex}`
        : hasId
          ? `color-${span.tokenId % TOKEN_COLORS}`
          : "color-3";
    const activeClass =
      hasId && state.activeTokenIds.has(span.tokenId) ? "is-active" : "";
    const tokenAttr = hasId ? ` data-token-id="${span.tokenId}"` : "";

    html += `<span class="match-chip ${colorClass} ${activeClass}"${tokenAttr}>${chunk}</span>`;
    cursor = span.end;
  }

  if (cursor < word.length) {
    html += escapeHtml(word.slice(cursor));
  }
  return html;
}

const SPEAK_ICON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`;
const LOOKUP_ICON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H19a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H6.5a1 1 0 0 1 0-5H20"/></svg>`;
const COPY_ICON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;

function renderResultItems(items, append = false, startIndex = 0) {
  if (!append && !items.length) {
    renderEmptyResults(
      '没有匹配结果。可以尝试放宽条件（例如改用 <code>.</code>、调整词长范围或切换为「包含子串」模式）。'
    );
    return;
  }

  const markup = items
    .map((item, idx) => {
      const number = startIndex + idx + 1;
      const wordHtml = renderWordHtml(item.word, item.spans);
      const safeWord = escapeHtml(item.word);
      const defHtml = item.definition
        ? `<span class="result-def" title="${escapeHtml(item.definition)}">${escapeHtml(
            item.definition
          )}</span>`
        : "";
      const defAttr = item.definition
        ? ` data-word-def="${escapeHtml(item.definition)}"`
        : "";

      return `<li class="result-item">
        <span class="result-index">${number}</span>
        <div class="result-main">
          <span class="result-word">${wordHtml}</span>
          ${defHtml}
        </div>
        <div class="result-actions">
          <button type="button" class="result-action-btn" data-speak-word="${safeWord}" aria-label="朗读单词 ${safeWord}" title="朗读发音">
            ${SPEAK_ICON_SVG}
          </button>
          <button type="button" class="result-action-btn" data-lookup-word="${safeWord}"${defAttr} aria-label="查看 ${safeWord} 释义" title="查看释义">
            ${LOOKUP_ICON_SVG}
          </button>
          <button type="button" class="result-action-btn" data-copy-word="${safeWord}" aria-label="复制单词 ${safeWord}" title="复制单词">
            ${COPY_ICON_SVG}
          </button>
        </div>
      </li>`;
    })
    .join("");

  if (append) {
    const prevChildCount = dom.resultList.children.length;
    dom.resultList.insertAdjacentHTML("beforeend", markup);
    appendResultIndexFromNodes(prevChildCount);
  } else {
    dom.resultList.innerHTML = markup;
    rebuildIndexForContainer(
      state.linkedIndex.result,
      dom.resultList,
      ".match-chip[data-token-id]"
    );
  }
}

function renderEmptyResults(htmlMessage) {
  state.totalMatches = 0;
  state.shownItems = [];
  state.isLoadingMore = false;
  state.linkedIndex.result.clear();
  updateMatchStats(0, 0, null);
  dom.resultList.innerHTML = `<li class="empty-result">${htmlMessage}</li>`;
  dom.loadMoreWrap.hidden = true;
}

function updateMatchStats(total, shown, durationMs) {
  dom.matchCount.textContent = total.toLocaleString();
  dom.shownCount.textContent = shown.toLocaleString();
  dom.mobileResultCount.textContent = formatCompactCount(total);
  dom.copyMatchesBtn.disabled = total === 0;
  dom.exportMatchesBtn.disabled = total === 0;

  if (typeof durationMs === "number") {
    dom.timingSep.hidden = false;
    dom.searchTiming.hidden = false;
    dom.searchTiming.textContent = `${durationMs} ms`;
  } else if (total === 0) {
    dom.timingSep.hidden = true;
    dom.searchTiming.hidden = true;
  }
}

function updateLoadMoreButton() {
  const remaining = state.totalMatches - state.shownItems.length;
  if (remaining > 0) {
    dom.loadMoreWrap.hidden = false;
    dom.loadMoreBtn.disabled = state.isLoadingMore;
    const nextBatch = Math.min(remaining, PAGE_SIZE);
    dom.loadMoreBtn.textContent = state.isLoadingMore
      ? "正在加载更多…"
      : `下滑自动加载，或点此加载 +${nextBatch}（剩余 ${remaining.toLocaleString()} 条）`;
  } else {
    dom.loadMoreWrap.hidden = true;
    dom.loadMoreBtn.disabled = false;
  }
}

function requestLoadMore({ triggeredByClick = false } = {}) {
  if (
    state.isLoadingMore ||
    !state.worker ||
    !state.dictReady ||
    state.shownItems.length >= state.totalMatches
  ) {
    updateLoadMoreButton();
    return;
  }
  state.isLoadingMore = true;
  state.loadMoreByClick = triggeredByClick;
  updateLoadMoreButton();
  state.sliceRequestId += 1;
  state.worker.postMessage({
    type: "slice",
    requestId: state.sliceRequestId,
    sort: state.sort,
    offset: state.shownItems.length,
    limit: PAGE_SIZE,
  });
}

/* ==========================================================================
   9. Pronunciation & Native Word Lookup Dialog
   ========================================================================== */

function speakWord(word, lang = "en-US") {
  if (!word) {
    return;
  }
  if (!("speechSynthesis" in window)) {
    showToast("当前浏览器不支持语音朗读");
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(word);
    utterance.lang = lang;
    utterance.rate = 0.95;

    const voices = window.speechSynthesis.getVoices();
    const preferred =
      voices.find((v) => v.lang.toLowerCase() === lang.toLowerCase()) ||
      voices.find((v) => v.lang.toLowerCase().startsWith("en"));
    if (preferred) {
      utterance.voice = preferred;
    }
    window.speechSynthesis.speak(utterance);
  } catch {
    showToast("语音朗读失败");
  }
}

function renderDictionaryEntry(entries) {
  if (!Array.isArray(entries) || !entries.length) {
    dom.dialogBody.innerHTML =
      '<p class="dialog-note">在线词典暂未收录该词条，可通过下方外链进一步查询。</p>';
    return;
  }

  const first = entries[0];
  const phoneticText =
    first.phonetic ||
    (Array.isArray(first.phonetics) &&
      first.phonetics.find((p) => p && p.text)?.text) ||
    "";
  dom.dialogPhonetic.textContent = phoneticText;

  const meanings = [];
  for (const entry of entries) {
    if (Array.isArray(entry.meanings)) {
      meanings.push(...entry.meanings);
    }
  }

  if (!meanings.length) {
    dom.dialogBody.innerHTML =
      '<p class="dialog-note">暂无详细英文释义，可点击下方外链查看。</p>';
    return;
  }

  dom.dialogBody.innerHTML = meanings
    .slice(0, 4)
    .map((m) => {
      const defs = (m.definitions || [])
        .slice(0, 3)
        .map((d) => {
          const ex = d.example
            ? `<span class="meaning-example">“${escapeHtml(d.example)}”</span>`
            : "";
          return `<li>${escapeHtml(d.definition || "")}${ex}</li>`;
        })
        .join("");
      return `<section class="meaning-block">
        <span class="meaning-pos">${escapeHtml(m.partOfSpeech || "other")}</span>
        <ol class="meaning-list">${defs}</ol>
      </section>`;
    })
    .join("");
}

async function openWordDialog(word, localDef = "") {
  if (!word) {
    return;
  }
  state.dialogWord = word;
  dom.dialogWordTitle.textContent = word;
  dom.dialogPhonetic.textContent = "";

  const encoded = encodeURIComponent(word);
  dom.linkCambridge.href = `https://dictionary.cambridge.org/dictionary/english/${encoded}`;
  dom.linkMerriam.href = `https://www.merriam-webster.com/dictionary/${encoded}`;
  dom.linkYoudao.href = `https://dict.youdao.com/result?word=${encoded}&lang=en`;

  if (localDef) {
    dom.dialogLocalDef.hidden = false;
    dom.dialogLocalDef.innerHTML = `<strong>词表释义：</strong>${escapeHtml(localDef)}`;
  } else {
    dom.dialogLocalDef.hidden = true;
    dom.dialogLocalDef.textContent = "";
  }

  if (typeof dom.wordDialog.showModal === "function") {
    if (!dom.wordDialog.open) {
      dom.wordDialog.showModal();
    }
  } else {
    dom.wordDialog.setAttribute("open", "");
  }

  const key = word.toLowerCase();
  if (state.lookupCache.has(key)) {
    const cached = state.lookupCache.get(key);
    renderDictionaryEntry(cached);
    return;
  }

  if (state.lookupAbortController) {
    state.lookupAbortController.abort();
  }
  const controller = new AbortController();
  state.lookupAbortController = controller;

  dom.dialogBody.innerHTML = '<p class="dialog-loading">正在查询英文释义…</p>';

  try {
    const response = await fetch(
      `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(key)}`,
      { signal: controller.signal }
    );
    if (!response.ok) {
      state.lookupCache.set(key, []);
      if (state.dialogWord === word) {
        renderDictionaryEntry([]);
      }
      return;
    }
    const data = await response.json();
    state.lookupCache.set(key, data);
    if (state.dialogWord === word) {
      renderDictionaryEntry(data);
    }
  } catch (err) {
    if (err && err.name === "AbortError") {
      return;
    }
    if (state.dialogWord === word) {
      dom.dialogBody.innerHTML =
        '<p class="dialog-note">在线释义暂不可用（可能处于离线状态），可直接点击上方朗读或下方外链查询。</p>';
    }
  }
}

function bindWordDialog() {
  dom.dialogCloseBtn.addEventListener("click", () => {
    dom.wordDialog.close();
  });

  // Light-dismiss when clicking backdrop outside dialog content
  dom.wordDialog.addEventListener("click", (event) => {
    if (event.target === dom.wordDialog) {
      dom.wordDialog.close();
    }
  });

  dom.dialogSpeakUsBtn.addEventListener("click", () => {
    speakWord(state.dialogWord, "en-US");
  });

  dom.dialogSpeakUkBtn.addEventListener("click", () => {
    speakWord(state.dialogWord, "en-GB");
  });
}

/* ==========================================================================
   10. Search Orchestration
   ========================================================================== */

function triggerSearch() {
  const pattern = dom.patternInput.value;
  syncUrlFromState();
  updateFavoriteButtonState();

  if (!pattern.trim()) {
    clearTimeout(state.searchTimeoutId);
    clearRegexError();
    state.tokens = [];
    state.activeTokenIds = new Set();
    clearLockedToken();
    renderRegexTrack([]);
    renderTokenLegend([]);
    renderEmptyResults(
      '请输入正则表达式开始搜索，或点击下方示例体验，例如 <code>^un.*ed$</code>。'
    );
    return;
  }

  // Instant syntax validation & token visualization on main thread (< 1ms)
  let previewBundle;
  try {
    previewBundle = compileRegexBundle(pattern, {
      wholeWord: state.wholeWord,
      caseInsensitive: state.caseInsensitive,
    });
  } catch (error) {
    clearTimeout(state.searchTimeoutId);
    const msg = error instanceof Error ? error.message : String(error);
    showRegexError(`表达式语法错误：${msg}`);
    state.tokens = [];
    clearLockedToken();
    renderRegexTrack([]);
    renderTokenLegend([]);
    renderEmptyResults("当前表达式存在语法错误，请修改后查看匹配结果。");
    return;
  }

  clearRegexError();
  state.tokens = previewBundle.tokens;

  if (
    state.lockedTokenId !== null &&
    !state.tokens.some((token) => token.id === state.lockedTokenId)
  ) {
    state.lockedTokenId = null;
  }

  detectActiveTokens(state.tokens);
  renderRegexTrack(state.tokens);
  renderTokenLegend(state.tokens);
  applyLinkedHighlights();

  if (state.minLen !== null && state.maxLen !== null && state.minLen > state.maxLen) {
    showRegexError("词长范围无效：最短字母数不能大于最长字母数。");
    renderEmptyResults("请调整词长范围（最短 ≤ 最长）后查看匹配结果。");
    return;
  }

  if (!state.dictReady) {
    dom.resultList.innerHTML =
      '<li class="empty-result">词典正在后台加载，完成后将自动展示匹配结果…</li>';
    return;
  }

  state.searchRequestId += 1;
  const reqId = state.searchRequestId;

  clearTimeout(state.searchTimeoutId);
  state.searchTimeoutId = setTimeout(() => {
    if (reqId !== state.searchRequestId) {
      return;
    }
    showRegexError(
      "该表达式回溯耗时过长，已自动中止以保证页面流畅。请修改表达式（如减少嵌套通配符 .*.*）后重试。"
    );
    renderEmptyResults("检索已因回溯超时自动中止，请简化表达式后再试。");
    // Restart worker cleanly WITHOUT auto-re-running the same slow pattern!
    createSearchWorker();
    loadActiveDictionaryInWorker({ autoSearch: false });
  }, SEARCH_TIMEOUT_MS);

  state.worker.postMessage({
    type: "search",
    requestId: reqId,
    pattern,
    options: {
      wholeWord: state.wholeWord,
      caseInsensitive: state.caseInsensitive,
    },
    sort: state.sort,
    limit: PAGE_SIZE,
    minLen: state.minLen,
    maxLen: state.maxLen,
  });
}

const triggerSearchDebounced = debounce(triggerSearch, 90);

/* ==========================================================================
   11. User Interactions & Mobile Controls
   ========================================================================== */

function insertSnippet(snippet, cursorOffset, buttonEl, hintText) {
  flushPendingUndoSnapshot();
  pushHistory(dom.patternInput.value);

  const start = dom.patternInput.selectionStart ?? dom.patternInput.value.length;
  const end = dom.patternInput.selectionEnd ?? dom.patternInput.value.length;

  dom.patternInput.setRangeText(snippet, start, end, "end");
  const nextPos = Math.max(0, dom.patternInput.selectionStart + cursorOffset);
  dom.patternInput.setSelectionRange(nextPos, nextPos);
  state.lastPatternSnapshot = dom.patternInput.value;

  state.activeRange = {
    start,
    end: start + snippet.length,
    expiresAt: Date.now() + ACTIVE_HIGHLIGHT_MS,
  };

  if (hintText) {
    setHintHtml(buildHintHtml(snippet, hintText), true);
  }

  if (buttonEl) {
    buttonEl.classList.add("is-clicked");
    setTimeout(() => buttonEl.classList.remove("is-clicked"), 240);
  }

  if (window.matchMedia("(pointer: fine)").matches) {
    dom.patternInput.focus();
  }

  triggerSearch();
}

function setMobileTab(tabName) {
  document.body.dataset.mobileTab = tabName;
  for (const tabBtn of dom.mobileTabs) {
    const active = tabBtn.dataset.targetTab === tabName;
    tabBtn.classList.toggle("is-active", active);
    if (active) {
      tabBtn.setAttribute("aria-current", "page");
    } else {
      tabBtn.removeAttribute("aria-current");
    }
  }
}

function bindEditorEvents() {
  state.lastPatternSnapshot = dom.patternInput.value;

  dom.patternInput.addEventListener("compositionstart", () => {
    state.isComposing = true;
  });

  dom.patternInput.addEventListener("compositionend", () => {
    state.isComposing = false;
    recordTypingHistory(state.lastPatternSnapshot);
    state.lastPatternSnapshot = dom.patternInput.value;
    state.activeRange = null;
    triggerSearchDebounced();
  });

  dom.patternInput.addEventListener("input", (event) => {
    if (event.isComposing || state.isComposing) {
      return;
    }
    recordTypingHistory(state.lastPatternSnapshot);
    state.lastPatternSnapshot = dom.patternInput.value;
    state.activeRange = null;
    triggerSearchDebounced();
  });

  dom.favoritePatternBtn.addEventListener("click", toggleFavoriteCurrentPattern);

  dom.savedPanelToggleBtn.addEventListener("click", () => {
    const willOpen = dom.savedDrawer.hidden;
    dom.savedDrawer.hidden = !willOpen;
    dom.savedPanelToggleBtn.classList.toggle("is-active", willOpen);
    dom.savedPanelToggleBtn.setAttribute("aria-expanded", String(willOpen));
    if (willOpen) {
      renderSavedDrawer();
    }
  });

  for (const tabBtn of dom.savedTabBtns) {
    tabBtn.addEventListener("click", () => {
      const next = tabBtn.dataset.savedTab || "favorites";
      if (state.savedTab === next) {
        return;
      }
      state.savedTab = next;
      for (const b of dom.savedTabBtns) {
        const active = b === tabBtn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      }
      renderSavedDrawer();
    });
  }

  dom.clearSavedTabBtn.addEventListener("click", () => {
    if (state.savedTab === "favorites") {
      state.favorites = [];
      writeJsonStorage(FAVORITES_STORAGE_KEY, []);
      updateFavoriteButtonState();
      showToast("已清空收藏列表");
    } else {
      state.recentSearches = [];
      writeJsonStorage(RECENT_STORAGE_KEY, []);
      showToast("已清空最近记录");
    }
    renderSavedDrawer();
  });

  dom.savedList.addEventListener("click", (event) => {
    const delBtn =
      event.target instanceof Element
        ? event.target.closest("[data-saved-delete]")
        : null;
    if (delBtn) {
      const idx = Number(delBtn.dataset.savedDelete);
      const list =
        state.savedTab === "favorites" ? state.favorites : state.recentSearches;
      if (Number.isInteger(idx) && idx >= 0 && idx < list.length) {
        list.splice(idx, 1);
        writeJsonStorage(
          state.savedTab === "favorites" ? FAVORITES_STORAGE_KEY : RECENT_STORAGE_KEY,
          list
        );
        updateFavoriteButtonState();
        renderSavedDrawer();
      }
      return;
    }

    const applyBtn =
      event.target instanceof Element
        ? event.target.closest("[data-saved-index]")
        : null;
    if (applyBtn) {
      const idx = Number(applyBtn.dataset.savedIndex);
      const list =
        state.savedTab === "favorites" ? state.favorites : state.recentSearches;
      const item = list[idx];
      if (!item) {
        return;
      }
      flushPendingUndoSnapshot();
      pushHistory(dom.patternInput.value);
      dom.patternInput.value = item.pattern;
      state.lastPatternSnapshot = item.pattern;
      if (typeof item.wholeWord === "boolean") {
        state.wholeWord = item.wholeWord;
      }
      if (typeof item.caseInsensitive === "boolean") {
        state.caseInsensitive = item.caseInsensitive;
      }
      syncControlStates();
      dom.savedDrawer.hidden = true;
      dom.savedPanelToggleBtn.classList.remove("is-active");
      dom.savedPanelToggleBtn.setAttribute("aria-expanded", "false");
      triggerSearch();
    }
  });

  dom.undoPatternBtn.addEventListener("click", undoPattern);

  dom.copyPatternBtn.addEventListener("click", async () => {
    const val = dom.patternInput.value;
    if (!val) {
      showToast("表达式为空");
      return;
    }
    const ok = await copyText(val);
    showToast(ok ? "已复制正则表达式" : "复制失败");
  });

  dom.shareLinkBtn.addEventListener("click", async () => {
    syncUrlFromState();
    const ok = await copyText(buildShareUrl());
    showToast(ok ? "已复制分享链接" : "复制链接失败");
  });

  dom.clearPatternBtn.addEventListener("click", () => {
    if (!dom.patternInput.value) {
      return;
    }
    flushPendingUndoSnapshot();
    pushHistory(dom.patternInput.value);
    dom.patternInput.value = "";
    state.lastPatternSnapshot = "";
    state.activeRange = null;
    clearLockedToken();
    dom.patternInput.focus();
    triggerSearch();
  });

  dom.unlockTokenBtn.addEventListener("click", clearLockedToken);

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !dom.wordDialog.open && state.lockedTokenId !== null) {
      clearLockedToken();
    }
  });

  // Match mode toggle (Whole Word vs Partial)
  for (const btn of dom.matchModeBtns) {
    btn.addEventListener("click", () => {
      const nextWhole = btn.dataset.matchMode === "whole";
      if (state.wholeWord === nextWhole) {
        return;
      }
      state.wholeWord = nextWhole;
      syncControlStates();
      triggerSearch();
    });
  }

  // Case sensitivity toggle
  dom.caseToggleBtn.addEventListener("click", () => {
    state.caseInsensitive = !state.caseInsensitive;
    syncControlStates();
    triggerSearch();
  });
}

function bindSymbolPalette() {
  const allSnippetBtns = [...dom.tokenBtns, ...dom.quickKeys];

  for (const button of allSnippetBtns) {
    const snippet = button.dataset.snippet || "";
    const cursorOffset = Number(button.dataset.cursor || 0);
    const hint = button.dataset.hint || "插入符号";

    button.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse") {
        setHintHtml(buildHintHtml(snippet, hint));
      }
    });

    button.addEventListener("pointerleave", (event) => {
      if (event.pointerType === "mouse") {
        setHintHtml(state.lastHintHtml);
      }
    });

    button.addEventListener("click", () => {
      insertSnippet(snippet, cursorOffset, button, hint);
    });
  }

  // Categorized Example Tabs
  function setExampleCategory(category) {
    for (const tabBtn of dom.exampleTabBtns) {
      const active = tabBtn.dataset.exampleTab === category;
      tabBtn.classList.toggle("is-active", active);
      tabBtn.setAttribute("aria-pressed", String(active));
    }
    for (const btn of dom.exampleBtns) {
      btn.hidden = btn.dataset.category !== category;
    }
  }

  for (const tabBtn of dom.exampleTabBtns) {
    tabBtn.addEventListener("click", () => {
      setExampleCategory(tabBtn.dataset.exampleTab || "classic");
    });
  }

  let persistedExampleNote = dom.exampleNote ? dom.exampleNote.textContent : "";

  function markActiveExample(activeButton) {
    for (const btn of dom.exampleBtns) {
      btn.classList.toggle("is-active", btn === activeButton);
    }
  }

  dom.patternInput.addEventListener("input", () => {
    markActiveExample(null);
  });

  for (const button of dom.exampleBtns) {
    const pattern = button.dataset.pattern || "";
    const hint = button.dataset.hint || "已套用示例";

    button.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "mouse") {
        setHintHtml(buildHintHtml(pattern, hint));
        if (dom.exampleNote) {
          dom.exampleNote.textContent = hint;
        }
      }
    });

    button.addEventListener("pointerleave", (event) => {
      if (event.pointerType === "mouse") {
        setHintHtml(state.lastHintHtml);
        if (dom.exampleNote) {
          dom.exampleNote.textContent = persistedExampleNote;
        }
      }
    });

    button.addEventListener("click", () => {
      flushPendingUndoSnapshot();
      pushHistory(dom.patternInput.value);
      dom.patternInput.value = pattern;
      state.lastPatternSnapshot = pattern;
      state.activeRange = {
        start: 0,
        end: pattern.length,
        expiresAt: Date.now() + ACTIVE_HIGHLIGHT_MS,
      };
      markActiveExample(button);
      setHintHtml(buildHintHtml(pattern, hint), true);
      persistedExampleNote = hint;
      if (dom.exampleNote) {
        dom.exampleNote.textContent = hint;
      }
      triggerSearch();

      if (window.matchMedia("(max-width: 960px)").matches) {
        setMobileTab("results");
        showToast(`已套用：${button.textContent.trim()}`);
      }
    });
  }
}

function bindResultControls() {
  // Collapse/Expand Token Legend on Desktop
  dom.toggleLegendBtn.addEventListener("click", () => {
    const collapsed = dom.explainSurface.classList.toggle("is-collapsed");
    dom.toggleLegendBtn.textContent = collapsed ? "展开" : "收起";
    dom.toggleLegendBtn.setAttribute("aria-expanded", String(!collapsed));
  });

  // Sort Controls (slices cached matches in Worker)
  for (const btn of dom.sortBtns) {
    btn.addEventListener("click", () => {
      const nextSort = btn.dataset.sort || "alpha";
      if (state.sort === nextSort) {
        return;
      }
      state.sort = nextSort;
      syncControlStates();
      syncUrlFromState();
      if (state.totalMatches > 0) {
        state.sliceRequestId += 1;
        state.worker.postMessage({
          type: "slice",
          requestId: state.sliceRequestId,
          sort: state.sort,
          offset: 0,
          limit: PAGE_SIZE,
        });
      }
    });
  }

  // View Mode Controls (List vs Multi-Column Grid)
  for (const btn of dom.viewBtns) {
    btn.addEventListener("click", () => {
      const nextView = btn.dataset.view === "grid" ? "grid" : "list";
      if (state.viewMode === nextView) {
        return;
      }
      state.viewMode = nextView;
      try {
        localStorage.setItem(VIEW_STORAGE_KEY, nextView);
      } catch {
        // Ignore
      }
      syncControlStates();
      syncUrlFromState();
    });
  }

  // Word Length Range Filter
  const handleLengthChange = debounce(() => {
    state.minLen = parseLengthInput(dom.minLenInput);
    state.maxLen = parseLengthInput(dom.maxLenInput);
    dom.clearLenBtn.hidden = state.minLen === null && state.maxLen === null;
    triggerSearch();
  }, 140);

  dom.minLenInput.addEventListener("input", handleLengthChange);
  dom.maxLenInput.addEventListener("input", handleLengthChange);

  dom.clearLenBtn.addEventListener("click", () => {
    dom.minLenInput.value = "";
    dom.maxLenInput.value = "";
    state.minLen = null;
    state.maxLen = null;
    dom.clearLenBtn.hidden = true;
    triggerSearch();
  });

  // Load More Pagination (Manual click + Scroll-to-Bottom Auto-Load)
  dom.loadMoreBtn.addEventListener("click", () => {
    requestLoadMore({ triggeredByClick: true });
  });

  const AUTO_LOAD_THRESHOLD_PX = 200;
  let scrollCheckScheduled = false;

  function checkDesktopListAutoLoad() {
    if (
      state.isLoadingMore ||
      state.shownItems.length >= state.totalMatches ||
      dom.resultList.scrollHeight <= dom.resultList.clientHeight + 4
    ) {
      return;
    }
    const distanceToBottom =
      dom.resultList.scrollHeight -
      dom.resultList.scrollTop -
      dom.resultList.clientHeight;
    if (distanceToBottom <= AUTO_LOAD_THRESHOLD_PX) {
      requestLoadMore();
    }
  }

  function checkMobileWindowAutoLoad() {
    if (
      state.isLoadingMore ||
      state.shownItems.length >= state.totalMatches ||
      !window.matchMedia("(max-width: 960px)").matches ||
      document.body.dataset.mobileTab !== "results"
    ) {
      return;
    }
    const rect = dom.loadMoreWrap.getBoundingClientRect();
    if (rect.top <= window.innerHeight + AUTO_LOAD_THRESHOLD_PX) {
      requestLoadMore();
    }
  }

  dom.resultList.addEventListener(
    "scroll",
    () => {
      if (scrollCheckScheduled) {
        return;
      }
      scrollCheckScheduled = true;
      requestAnimationFrame(() => {
        scrollCheckScheduled = false;
        checkDesktopListAutoLoad();
      });
    },
    { passive: true }
  );

  if ("IntersectionObserver" in window) {
    const mobileBottomObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            checkMobileWindowAutoLoad();
          }
        }
      },
      { root: null, rootMargin: `0px 0px ${AUTO_LOAD_THRESHOLD_PX}px 0px` }
    );
    mobileBottomObserver.observe(dom.loadMoreWrap);
  }

  let windowScrollScheduled = false;
  window.addEventListener(
    "scroll",
    () => {
      if (windowScrollScheduled) {
        return;
      }
      windowScrollScheduled = true;
      requestAnimationFrame(() => {
        windowScrollScheduled = false;
        checkMobileWindowAutoLoad();
      });
    },
    { passive: true }
  );

  // Delegated Row Actions: Speak, Lookup Dialog, Copy Single Word
  dom.resultList.addEventListener("click", async (event) => {
    if (!(event.target instanceof Element)) {
      return;
    }

    const speakBtn = event.target.closest("[data-speak-word]");
    if (speakBtn) {
      speakWord(speakBtn.dataset.speakWord || "", "en-US");
      return;
    }

    const lookupBtn = event.target.closest("[data-lookup-word]");
    if (lookupBtn) {
      openWordDialog(
        lookupBtn.dataset.lookupWord || "",
        lookupBtn.dataset.wordDef || ""
      );
      return;
    }

    const copyBtn = event.target.closest("[data-copy-word]");
    if (copyBtn) {
      const word = copyBtn.dataset.copyWord || "";
      if (!word) {
        return;
      }
      const ok = await copyText(word);
      showToast(ok ? `已复制单词：${word}` : "复制失败");
    }
  });

  // Copy Match List (capped to avoid clipboard freezes)
  dom.copyMatchesBtn.addEventListener("click", () => {
    if (state.totalMatches === 0) {
      return;
    }
    state.exportRequestId += 1;
    state.worker.postMessage({
      type: "export",
      requestId: state.exportRequestId,
      sort: state.sort,
      maxCount: MAX_COPY_EXPORT_COUNT,
      mode: "copy",
      format: state.dictHasDefinitions ? "tsv" : "txt",
    });
  });

  // Full Download Export (no row cap; TSV if definitions present, else TXT)
  dom.exportMatchesBtn.addEventListener("click", () => {
    if (state.totalMatches === 0) {
      return;
    }
    state.exportRequestId += 1;
    state.worker.postMessage({
      type: "export",
      requestId: state.exportRequestId,
      sort: state.sort,
      maxCount: Infinity,
      mode: "download",
      format: state.dictHasDefinitions ? "tsv" : "txt",
    });
  });
}

function bindFileUpload() {
  dom.uploadDictBtn.addEventListener("click", () => {
    dom.dictFile.click();
  });

  dom.resetDictBtn.addEventListener("click", () => {
    if (!state.isCustomDict) {
      return;
    }
    state.isCustomDict = false;
    state.customDictText = null;
    state.dictSource = "内置词典";
    state.dictHasDefinitions = false;
    dom.resetDictBtn.hidden = true;
    loadActiveDictionaryInWorker({ autoSearch: true });
    showToast("已切回内置 37 万词典");
  });

  dom.dictFile.addEventListener("change", async () => {
    const file = dom.dictFile.files && dom.dictFile.files[0];
    if (!file) {
      return;
    }

    if (file.size === 0) {
      showToast("所选文件为空，已保留当前词典");
      dom.dictFile.value = "";
      return;
    }

    if (file.size > MAX_UPLOAD_BYTES) {
      showToast("词典文件过大（上限 25 MB），请拆分后导入");
      dom.dictFile.value = "";
      return;
    }

    setLoadStatus("loading", `正在读取 ${file.name}…`);
    try {
      const text = await file.text();
      if (!text.trim()) {
        setLoadStatus(
          state.dictReady ? "ready" : "error",
          state.dictReady
            ? `${state.dictSource} · ${state.dictCount.toLocaleString()} 词条`
            : "文件内容为空"
        );
        showToast("文件内容为空，已保留当前词典");
        return;
      }
      state.isCustomDict = true;
      state.customDictText = text;
      state.dictSource = file.name;
      loadActiveDictionaryInWorker({ autoSearch: true });
      showToast(`正在导入词典：${file.name}`);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      setLoadStatus("error", `读取失败：${msg}`);
      showToast("词典文件读取失败");
    } finally {
      dom.dictFile.value = "";
    }
  });
}

function bindMobileNavigation() {
  for (const tabBtn of dom.mobileTabs) {
    tabBtn.addEventListener("click", () => {
      const target = tabBtn.dataset.targetTab || "results";
      setMobileTab(target);
    });
  }
}

/* ==========================================================================
   12. Bootstrap
   ========================================================================== */

function init() {
  restoreStateFromUrl();
  loadSavedLists();
  bindThemeToggle();
  bindEditorEvents();
  bindSymbolPalette();
  bindResultControls();
  bindWordDialog();
  bindFileUpload();
  bindMobileNavigation();

  bindLinkedZone(dom.regexTrack, ".regex-chip[data-token-id]", {
    focusSourceOnClick: true,
  });
  bindLinkedZone(dom.tokenLegend, ".token-card[data-token-id]");
  bindLinkedZone(dom.resultList, ".match-chip[data-token-id]");

  setHintHtml(escapeHtml(DEFAULT_HINT_TEXT), true);

  createSearchWorker();
  triggerSearch();
  loadActiveDictionaryInWorker({ autoSearch: true });
}

init();
