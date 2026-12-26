/**
 * Dedicated Web Worker for Off-Main-Thread Dictionary Parsing & Regex Search.
 * Supports deduplication, TSV/CSV definitions, length-range pre-filtering,
 * cached sorting, pagination, and full-result export.
 */

import {
  compileRegexBundle,
  computeWordSpans,
  parseWordEntries,
} from "./regex-engine.js";

let dictionaryWords = [];
let dictionaryDefinitions = new Map();
let dictionaryHasDefinitions = false;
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
      definition: dictionaryDefinitions.get(word) || "",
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
    const { loadRequestId = 0 } = payload;
    try {
      const response = await fetch(payload.url);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const text = await response.text();
      const parsed = parseWordEntries(text);
      if (parsed.words.length === 0) {
        throw new Error("词典内容为空");
      }
      dictionaryWords = parsed.words;
      dictionaryDefinitions = parsed.definitions;
      dictionaryHasDefinitions = parsed.hasDefinitions;
      lastMatches = [];
      lastSortCache = { key: "", list: null };
      self.postMessage({
        type: "loaded",
        loadRequestId,
        count: dictionaryWords.length,
        duplicateCount: parsed.duplicateCount,
        hasDefinitions: dictionaryHasDefinitions,
        source: payload.source || "内置词典",
        durationMs: Math.round(performance.now() - start),
      });
    } catch (error) {
      self.postMessage({
        type: "load-error",
        loadRequestId,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (payload.type === "load-text") {
    const start = performance.now();
    const { loadRequestId = 0 } = payload;
    try {
      const parsed = parseWordEntries(payload.text || "");
      if (parsed.words.length === 0) {
        self.postMessage({
          type: "load-error",
          loadRequestId,
          keepPrevious: true,
          message: "文件不包含有效词条，已保留当前词典",
        });
        return;
      }
      dictionaryWords = parsed.words;
      dictionaryDefinitions = parsed.definitions;
      dictionaryHasDefinitions = parsed.hasDefinitions;
      lastMatches = [];
      lastSortCache = { key: "", list: null };
      self.postMessage({
        type: "loaded",
        loadRequestId,
        count: dictionaryWords.length,
        duplicateCount: parsed.duplicateCount,
        hasDefinitions: dictionaryHasDefinitions,
        source: payload.source || "自定义词典",
        durationMs: Math.round(performance.now() - start),
      });
    } catch (error) {
      self.postMessage({
        type: "load-error",
        loadRequestId,
        keepPrevious: true,
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return;
  }

  if (payload.type === "search") {
    const {
      requestId,
      pattern,
      options,
      sort = "alpha",
      limit = 120,
      minLen = null,
      maxLen = null,
    } = payload;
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

    const hasMin = Number.isInteger(minLen) && minLen > 0;
    const hasMax = Number.isInteger(maxLen) && maxLen > 0;

    const matches = [];
    const baseRegex = bundle.baseRegex;
    for (let i = 0; i < dictionaryWords.length; i += 1) {
      const word = dictionaryWords[i];
      if (hasMin && word.length < minLen) {
        continue;
      }
      if (hasMax && word.length > maxLen) {
        continue;
      }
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
    const {
      requestId,
      sort = "alpha",
      maxCount = 2000,
      mode = "copy",
      format = "txt",
    } = payload;
    const ordered = getSortedMatches(sort);
    const limit = Number.isFinite(maxCount) && maxCount > 0 ? maxCount : ordered.length;
    const words = ordered.slice(0, limit);
    const includeDefs = dictionaryHasDefinitions && (format === "tsv" || format === "csv");

    let content = "";
    if (format === "csv") {
      const header = includeDefs ? "word,definition\n" : "word\n";
      const rows = words.map((w) => {
        if (!includeDefs) {
          return `"${w.replaceAll('"', '""')}"`;
        }
        const def = dictionaryDefinitions.get(w) || "";
        return `"${w.replaceAll('"', '""')}","${def.replaceAll('"', '""')}"`;
      });
      content = header + rows.join("\n");
    } else if (includeDefs) {
      content = words
        .map((w) => {
          const def = dictionaryDefinitions.get(w) || "";
          return def ? `${w}\t${def}` : w;
        })
        .join("\n");
    } else {
      content = words.join("\n");
    }

    self.postMessage({
      type: "export-result",
      requestId,
      mode,
      format,
      count: words.length,
      total: ordered.length,
      content,
    });
  }
});
