/**
 * Dedicated Web Worker for Off-Main-Thread Dictionary Parsing & Regex Search.
 * Keeps UI input, scrolling, and touch animations completely lag-free across 370k+ words.
 */

import {
  compileRegexBundle,
  computeWordSpans,
  parseWordList,
} from "./regex-engine.js";

let dictionaryWords = [];
let lastMatches = [];
let lastBundle = null;
let lastSortCache = { key: "", list: null };

function getSortedMatches(sort) {
  if (sort === "alpha") {
    return lastMatches;
  }
  if (lastSortCache.key === sort && lastSortCache.list) {
    return lastSortCache.list;
  }

  const copy = lastMatches.slice();
  if (sort === "shortest") {
    copy.sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0));
  } else if (sort === "longest") {
    copy.sort((a, b) => b.length - a.length || (a < b ? -1 : a > b ? 1 : 0));
  }

  lastSortCache = { key: sort, list: copy };
  return copy;
}

function buildPageItems(wordsSlice, bundle) {
  const items = new Array(wordsSlice.length);
  for (let i = 0; i < wordsSlice.length; i += 1) {
    const word = wordsSlice[i];
    items[i] = {
      word,
      spans: computeWordSpans(word, bundle),
    };
  }
  return items;
}

self.addEventListener("message", async (event) => {
  const payload = event.data;
  if (!payload || typeof payload !== "object") {
    return;
  }

  if (payload.type === "load-url") {
    const start = performance.now();
    try {
      const response = await fetch(payload.url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const text = await response.text();
      dictionaryWords = parseWordList(text);
      lastMatches = [];
      lastSortCache = { key: "", list: null };
      self.postMessage({
        type: "loaded",
        count: dictionaryWords.length,
        source: payload.source || "内置词典",
        durationMs: Math.round(performance.now() - start),
      });
    } catch (error) {
      self.postMessage({
        type: "load-error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (payload.type === "load-text") {
    const start = performance.now();
    try {
      dictionaryWords = parseWordList(payload.text || "");
      lastMatches = [];
      lastSortCache = { key: "", list: null };
      self.postMessage({
        type: "loaded",
        count: dictionaryWords.length,
        source: payload.source || "自定义词典",
        durationMs: Math.round(performance.now() - start),
      });
    } catch (error) {
      self.postMessage({
        type: "load-error",
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (payload.type === "search") {
    const { requestId, pattern, options, sort = "alpha", limit = 120 } = payload;
    const start = performance.now();

    let bundle;
    try {
      bundle = compileRegexBundle(pattern, options);
    } catch (error) {
      self.postMessage({
        type: "search-error",
        requestId,
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }

    lastBundle = bundle;
    lastSortCache = { key: "", list: null };

    const matches = [];
    const baseRegex = bundle.baseRegex;
    for (let i = 0; i < dictionaryWords.length; i += 1) {
      const word = dictionaryWords[i];
      if (baseRegex.test(word)) {
        matches.push(word);
      }
    }

    lastMatches = matches;
    const ordered = getSortedMatches(sort);
    const slice = ordered.slice(0, limit);
    const items = buildPageItems(slice, bundle);

    self.postMessage({
      type: "search-result",
      requestId,
      total: matches.length,
      items,
      durationMs: Math.max(1, Math.round(performance.now() - start)),
      segmentError: bundle.segmentError,
    });
    return;
  }

  if (payload.type === "slice") {
    const { requestId, sort = "alpha", offset = 0, limit = 120 } = payload;
    if (!lastBundle) {
      self.postMessage({
        type: "slice-result",
        requestId,
        offset,
        items: [],
        total: 0,
      });
      return;
    }

    const ordered = getSortedMatches(sort);
    const slice = ordered.slice(offset, offset + limit);
    const items = buildPageItems(slice, lastBundle);

    self.postMessage({
      type: "slice-result",
      requestId,
      offset,
      items,
      total: ordered.length,
    });
    return;
  }

  if (payload.type === "export") {
    const { requestId, sort = "alpha", maxCount = 2000 } = payload;
    const ordered = getSortedMatches(sort);
    const words = ordered.slice(0, maxCount);
    self.postMessage({
      type: "export-result",
      requestId,
      words,
      total: ordered.length,
    });
  }
});
