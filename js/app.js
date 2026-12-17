/**
 * Main UI Controller for English Word Regex Search Workbench.
 * Coordinates Web Worker search, dual hover/touch linked highlighting,
 * undo history, theme toggling, pagination, and mobile thumb navigation.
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
const MAX_HISTORY = 40;
const MAX_EXPORT_COUNT = 2000;
const THEME_STORAGE_KEY = "regex-dict-theme";
const DEFAULT_HINT_TEXT = "点击下方按键将符号插入光标位置，悬停可预览说明。";

const dom = {
  loadStatus: document.getElementById("loadStatus"),
  dictFile: document.getElementById("dictFile"),
  uploadDictBtn: document.getElementById("uploadDictBtn"),
  themeToggleBtn: document.getElementById("themeToggleBtn"),

  patternInput: document.getElementById("patternInput"),
  undoPatternBtn: document.getElementById("undoPatternBtn"),
  copyPatternBtn: document.getElementById("copyPatternBtn"),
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
  copyMatchesBtn: document.getElementById("copyMatchesBtn"),

  resultList: document.getElementById("resultList"),
  loadMoreWrap: document.getElementById("loadMoreWrap"),
  loadMoreBtn: document.getElementById("loadMoreBtn"),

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
  customDictText: null,

  wholeWord: true,
  caseInsensitive: true,
  sort: "alpha",

  tokens: [],
  activeRange: null,
  activeTokenIds: new Set(),

  lockedTokenId: null,
  hoveredTokenId: null,
  linkedElements: [],

  totalMatches: 0,
  shownItems: [],
  isLoadingMore: false,
  loadMoreByClick: false,

  history: [],
  lastPatternSnapshot: "",
  lastHintHtml: "",

  worker: null,
  searchRequestId: 0,
  sliceRequestId: 0,
  exportRequestId: 0,
  searchTimeoutId: null,
  toastTimerId: null,
};

/* ==========================================================================
   3. Utility Helpers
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

function setLoadStatus(statusType, text) {
  dom.loadStatus.className = `dict-meta is-${statusType}`;
  dom.loadStatus.textContent = text;
}

function showRegexError(message) {
  dom.regexError.hidden = false;
  dom.regexError.textContent = message;
}

function clearRegexError() {
  dom.regexError.hidden = true;
  dom.regexError.textContent = "";
}

/* ==========================================================================
   4. Theme Management
   ========================================================================== */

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
   5. History (Undo) & Hint Bar
   ========================================================================== */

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

function undoPattern() {
  if (state.history.length === 0) {
    return;
  }
  const previous = state.history.pop();
  dom.undoPatternBtn.disabled = state.history.length === 0;
  dom.patternInput.value = previous;
  state.lastPatternSnapshot = previous;
  state.activeRange = null;
  dom.patternInput.focus();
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

function loadActiveDictionaryInWorker() {
  state.dictReady = false;
  if (state.customDictText !== null) {
    setLoadStatus("loading", `正在解析 ${state.dictSource}…`);
    state.worker.postMessage({
      type: "load-text",
      text: state.customDictText,
      source: state.dictSource,
    });
  } else {
    setLoadStatus("loading", "正在加载内置词典…");
    state.worker.postMessage({
      type: "load-url",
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
    state.dictReady = true;
    state.dictCount = data.count;
    state.dictSource = data.source || "内置词典";
    setLoadStatus(
      "ready",
      `${state.dictSource} · ${data.count.toLocaleString()} 词条`
    );
    triggerSearch();
    return;
  }

  if (data.type === "load-error") {
    state.dictReady = false;
    setLoadStatus("error", "词典加载失败 · 可点击右上角导入 .txt");
    dom.resultList.innerHTML = `<li class="empty-result">词典加载失败（${escapeHtml(
      data.message
    )}）。请检查网络连接，或点击右上角「导入词典」加载本地 txt 文件。</li>`;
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
    if (!data.words.length) {
      showToast("当前没有可复制的匹配词");
      return;
    }
    const text = data.words.join("\n");
    copyText(text).then((ok) => {
      if (!ok) {
        showToast("复制失败，请手动选择复制");
        return;
      }
      const suffix =
        data.total > data.words.length
          ? `（前 ${data.words.length.toLocaleString()} 条）`
          : "";
      showToast(`已复制 ${data.words.length.toLocaleString()} 个单词${suffix}`);
    });
  }
}

/* ==========================================================================
   7. Linked Highlighting (Mouse Hover + Touch Tap-to-Lock)
   ========================================================================== */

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
  for (const el of state.linkedElements) {
    el.classList.remove("is-linked");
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
  const selector = [
    `.regex-chip[data-token-id="${id}"]`,
    `.token-card[data-token-id="${id}"]`,
    `.match-chip[data-token-id="${id}"]`,
  ].join(", ");

  const matched = document.querySelectorAll(selector);
  for (const el of matched) {
    el.classList.add("is-linked");
    state.linkedElements.push(el);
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

function toggleLockedToken(tokenId) {
  if (!Number.isInteger(tokenId)) {
    return;
  }
  state.lockedTokenId = state.lockedTokenId === tokenId ? null : tokenId;
  applyLinkedHighlights();
}

function clearLockedToken() {
  if (state.lockedTokenId === null && state.hoveredTokenId === null) {
    return;
  }
  state.lockedTokenId = null;
  state.hoveredTokenId = null;
  applyLinkedHighlights();
}

function bindLinkedZone(container, selector) {
  // Smooth hover for mouse pointers only (prevents sticky pseudo-hover on touchscreens)
  container.addEventListener("pointerover", (event) => {
    if (event.pointerType !== "mouse") {
      return;
    }
    const node =
      event.target instanceof Element ? event.target.closest(selector) : null;
    if (!node || !container.contains(node)) {
      return;
    }
    const id = Number(node.dataset.tokenId);
    if (Number.isInteger(id)) {
      setHoveredToken(id);
    }
  });

  container.addEventListener("pointerleave", (event) => {
    if (event.pointerType !== "mouse") {
      return;
    }
    setHoveredToken(null);
  });

  // Tap/Click to lock highlight across Track, Legend, and Results (works on all devices)
  container.addEventListener("click", (event) => {
    const node =
      event.target instanceof Element ? event.target.closest(selector) : null;
    if (!node || !container.contains(node)) {
      return;
    }
    const id = Number(node.dataset.tokenId);
    if (Number.isInteger(id)) {
      toggleLockedToken(id);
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
}

function renderTokenLegend(tokens) {
  dom.tokenCountMeta.textContent = `${tokens.length} 段`;

  if (!tokens.length) {
    dom.tokenLegend.className = "token-legend is-empty";
    dom.tokenLegend.textContent =
      "输入表达式后，这里会逐段解释每个符号的含义，并与匹配结果颜色一一对应。";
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

const COPY_ICON_SVG = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>`;

function renderResultItems(items, append = false, startIndex = 0) {
  if (!append && !items.length) {
    renderEmptyResults(
      '没有匹配结果。可以尝试放宽条件（例如改用 <code>.</code> 或切换为「包含子串」模式）。'
    );
    return;
  }

  const markup = items
    .map((item, idx) => {
      const number = startIndex + idx + 1;
      const wordHtml = renderWordHtml(item.word, item.spans);
      return `<li class="result-item">
        <span class="result-index">${number}</span>
        <span class="result-word">${wordHtml}</span>
        <button type="button" class="result-copy-btn" data-copy-word="${escapeHtml(
          item.word
        )}" aria-label="复制单词 ${escapeHtml(item.word)}" title="复制单词">
          ${COPY_ICON_SVG}
        </button>
      </li>`;
    })
    .join("");

  if (append) {
    dom.resultList.insertAdjacentHTML("beforeend", markup);
  } else {
    dom.resultList.innerHTML = markup;
  }
}

function renderEmptyResults(htmlMessage) {
  state.totalMatches = 0;
  state.shownItems = [];
  state.isLoadingMore = false;
  updateMatchStats(0, 0, null);
  dom.resultList.innerHTML = `<li class="empty-result">${htmlMessage}</li>`;
  dom.loadMoreWrap.hidden = true;
}

function updateMatchStats(total, shown, durationMs) {
  dom.matchCount.textContent = total.toLocaleString();
  dom.shownCount.textContent = shown.toLocaleString();
  dom.mobileResultCount.textContent = formatCompactCount(total);
  dom.copyMatchesBtn.disabled = total === 0;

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
   9. Search Orchestration
   ========================================================================== */

function triggerSearch() {
  const pattern = dom.patternInput.value;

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
      "该表达式回溯耗时过长，已自动中止以保证页面流畅。建议减少嵌套通配符（如 .*.*）。"
    );
    createSearchWorker();
    loadActiveDictionaryInWorker();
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
  });
}

const triggerSearchDebounced = debounce(triggerSearch, 90);

/* ==========================================================================
   10. User Interactions & Mobile Controls
   ========================================================================== */

function insertSnippet(snippet, cursorOffset, buttonEl, hintText) {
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

  // Only auto-focus textarea on fine pointers so touchscreens don't pop up the soft keyboard unexpectedly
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

  dom.patternInput.addEventListener("input", () => {
    pushHistory(state.lastPatternSnapshot);
    state.lastPatternSnapshot = dom.patternInput.value;
    state.activeRange = null;
    triggerSearchDebounced();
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

  dom.clearPatternBtn.addEventListener("click", () => {
    if (!dom.patternInput.value) {
      return;
    }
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
    if (event.key === "Escape" && state.lockedTokenId !== null) {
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
      for (const b of dom.matchModeBtns) {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      }
      triggerSearch();
    });
  }

  // Case sensitivity toggle
  dom.caseToggleBtn.addEventListener("click", () => {
    state.caseInsensitive = !state.caseInsensitive;
    dom.caseToggleBtn.classList.toggle("is-active", state.caseInsensitive);
    dom.caseToggleBtn.setAttribute("aria-pressed", String(state.caseInsensitive));
    dom.caseToggleBtn.textContent = state.caseInsensitive
      ? "忽略大小写 (i)"
      : "区分大小写";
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

      // On mobile screens, switch smoothly to results after choosing an example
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

  // Sort Controls (zero re-regex cost: slices cached matches in Worker!)
  for (const btn of dom.sortBtns) {
    btn.addEventListener("click", () => {
      const nextSort = btn.dataset.sort || "alpha";
      if (state.sort === nextSort) {
        return;
      }
      state.sort = nextSort;
      for (const b of dom.sortBtns) {
        const active = b === btn;
        b.classList.toggle("is-active", active);
        b.setAttribute("aria-pressed", String(active));
      }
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

  // Copy Single Word via delegated click
  dom.resultList.addEventListener("click", async (event) => {
    const copyBtn =
      event.target instanceof Element
        ? event.target.closest(".result-copy-btn")
        : null;
    if (!copyBtn) {
      return;
    }
    const word = copyBtn.dataset.copyWord || "";
    if (!word) {
      return;
    }
    const ok = await copyText(word);
    showToast(ok ? `已复制单词：${word}` : "复制失败");
  });

  // Export / Copy Match List
  dom.copyMatchesBtn.addEventListener("click", () => {
    if (state.totalMatches === 0) {
      return;
    }
    state.exportRequestId += 1;
    state.worker.postMessage({
      type: "export",
      requestId: state.exportRequestId,
      sort: state.sort,
      maxCount: MAX_EXPORT_COUNT,
    });
  });
}

function bindFileUpload() {
  dom.uploadDictBtn.addEventListener("click", () => {
    dom.dictFile.click();
  });

  dom.dictFile.addEventListener("change", async () => {
    const file = dom.dictFile.files && dom.dictFile.files[0];
    if (!file) {
      return;
    }
    setLoadStatus("loading", `正在读取 ${file.name}…`);
    try {
      const text = await file.text();
      state.customDictText = text;
      state.dictSource = file.name;
      loadActiveDictionaryInWorker();
      showToast(`已导入词典：${file.name}`);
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
   11. Bootstrap
   ========================================================================== */

function init() {
  bindThemeToggle();
  bindEditorEvents();
  bindSymbolPalette();
  bindResultControls();
  bindFileUpload();
  bindMobileNavigation();

  bindLinkedZone(dom.regexTrack, ".regex-chip[data-token-id]");
  bindLinkedZone(dom.tokenLegend, ".token-card[data-token-id]");
  bindLinkedZone(dom.resultList, ".match-chip[data-token-id]");

  setHintHtml(escapeHtml(DEFAULT_HINT_TEXT), true);

  createSearchWorker();
  triggerSearch();
  loadActiveDictionaryInWorker();
}

init();
