/**
 * Modular Regex Tokenizer, Explainer, and Match-Span Extractor
 * Shared cleanly between the main UI thread and the Search Web Worker.
 */

export const TOKEN_COLORS = 8;

const ESCAPE_DESCRIPTIONS = {
  "\\d": "数字字符（0-9）",
  "\\D": "非数字字符",
  "\\w": "字母、数字或下划线",
  "\\W": "非字母/数字/下划线",
  "\\s": "空白字符",
  "\\S": "非空白字符",
  "\\b": "单词边界（零宽定位）",
  "\\B": "非单词边界（零宽定位）",
};

/**
 * Escapes HTML special characters for safe template rendering.
 * @param {string} value
 * @returns {string}
 */
export function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/**
 * Splits raw dictionary text into deduplicated entries with optional definitions.
 * Supports plain one-word-per-line files as well as TSV (`word\tdefinition`)
 * or simple CSV (`word,definition`) vocab lists.
 * @param {string} text
 * @returns {{ words: string[], definitions: Map<string, string>, duplicateCount: number, hasDefinitions: boolean }}
 */
export function parseWordEntries(text) {
  const lines = String(text || "").split(/\r?\n/);
  const words = [];
  const definitions = new Map();
  const seen = new Map(); // word -> index
  let duplicateCount = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i].trim();
    if (!rawLine) {
      continue;
    }

    let word = rawLine;
    let def = "";

    const tabIdx = rawLine.indexOf("\t");
    if (tabIdx > 0) {
      word = rawLine.slice(0, tabIdx).trim();
      def = rawLine.slice(tabIdx + 1).trim();
    } else {
      const commaIdx = rawLine.indexOf(",");
      if (commaIdx > 0 && !/\s/.test(rawLine.slice(0, commaIdx))) {
        const candidateWord = rawLine.slice(0, commaIdx).trim();
        const candidateDef = rawLine.slice(commaIdx + 1).trim();
        if (candidateWord && candidateDef) {
          word = candidateWord;
          def = candidateDef;
        }
      }
    }

    if (!word) {
      continue;
    }

    if (seen.has(word)) {
      duplicateCount += 1;
      if (def && !definitions.has(word)) {
        definitions.set(word, def);
      }
      continue;
    }

    seen.set(word, words.length);
    words.push(word);
    if (def) {
      definitions.set(word, def);
    }
  }

  return {
    words,
    definitions,
    duplicateCount,
    hasDefinitions: definitions.size > 0,
  };
}

/**
 * Splits raw dictionary text into trimmed, deduplicated, non-empty words.
 * @param {string} text
 * @returns {string[]}
 */
export function parseWordList(text) {
  return parseWordEntries(text).words;
}

function consumeEscape(source, startIndex) {
  const next = source[startIndex + 1];
  if (!next) {
    return source.length;
  }

  // Handle \k<name> named backreference
  if (next === "k" && source[startIndex + 2] === "<") {
    const closeIdx = source.indexOf(">", startIndex + 3);
    if (closeIdx !== -1) {
      return closeIdx + 1;
    }
  }

  // Handle \cA - \cZ control escape
  if (next === "c" && /^[a-zA-Z]$/.test(source[startIndex + 2] || "")) {
    return startIndex + 3;
  }

  // Handle multi-digit numeric backreference \1, \10, ...
  if (/^[1-9]$/.test(next)) {
    let i = startIndex + 2;
    while (i < source.length && /[0-9]/.test(source[i])) {
      i += 1;
    }
    return i;
  }

  // Handle \xHH
  if (next === "x" && /^[0-9a-fA-F]{2}/.test(source.slice(startIndex + 2, startIndex + 4))) {
    return startIndex + 4;
  }

  // Handle \u{...} or \uHHHH
  if (next === "u") {
    if (source[startIndex + 2] === "{") {
      const closeIdx = source.indexOf("}", startIndex + 3);
      if (closeIdx !== -1) {
        return closeIdx + 1;
      }
    } else if (/^[0-9a-fA-F]{4}/.test(source.slice(startIndex + 2, startIndex + 6))) {
      return startIndex + 6;
    }
  }

  // Handle \p{...} / \P{...}
  if ((next === "p" || next === "P") && source[startIndex + 2] === "{") {
    const closeIdx = source.indexOf("}", startIndex + 3);
    if (closeIdx !== -1) {
      return closeIdx + 1;
    }
  }

  return Math.min(startIndex + 2, source.length);
}

function consumeCharClass(source, startIndex) {
  let i = startIndex + 1;
  if (source[i] === "^") {
    i += 1;
  }
  if (source[i] === "]") {
    i += 1;
  }
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === "]") {
      return i + 1;
    }
    i += 1;
  }
  return source.length;
}

function consumeGroup(source, startIndex) {
  let depth = 0;
  let i = startIndex;

  while (i < source.length) {
    const ch = source[i];

    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      i = consumeCharClass(source, i);
      continue;
    }
    if (ch === "(") {
      depth += 1;
      i += 1;
      continue;
    }
    if (ch === ")") {
      depth -= 1;
      i += 1;
      if (depth === 0) {
        return i;
      }
      continue;
    }

    i += 1;
  }

  return source.length;
}

function readQuantifier(source, startIndex) {
  const ch = source[startIndex];
  if (!ch) {
    return null;
  }

  if (ch === "*" || ch === "+" || ch === "?") {
    let value = ch;
    let nextIndex = startIndex + 1;
    if (source[nextIndex] === "?") {
      value += "?";
      nextIndex += 1;
    }
    return { value, nextIndex };
  }

  if (ch !== "{") {
    return null;
  }

  let i = startIndex + 1;
  while (i < source.length && /[0-9,\s]/.test(source[i])) {
    i += 1;
  }

  if (source[i] !== "}" || i <= startIndex + 1) {
    return null;
  }

  const inner = source.slice(startIndex + 1, i).replace(/\s+/g, "");
  if (!/^\d+(?:,\d*)?$/.test(inner)) {
    return null;
  }

  let value = source.slice(startIndex, i + 1);
  let nextIndex = i + 1;
  if (source[nextIndex] === "?") {
    value += "?";
    nextIndex += 1;
  }
  return { value, nextIndex };
}

function isQuantifiable(type, atom) {
  if (type === "alternation" || type.startsWith("anchor")) {
    return false;
  }
  if (type === "escape" && (atom === "\\b" || atom === "\\B")) {
    return false;
  }
  return true;
}

function atomConsumesCharacters(type, atom) {
  if (type === "alternation" || type.startsWith("anchor")) {
    return false;
  }
  if (type === "escape" && (atom === "\\b" || atom === "\\B")) {
    return false;
  }
  if (type === "group" && /^\(\?(?:=|!|<=|<!)/.test(atom)) {
    return false;
  }
  return true;
}

function describeQuantifier(quantifier) {
  if (!quantifier) {
    return "";
  }

  let core = quantifier;
  let lazyText = "";

  if (quantifier.endsWith("?") && quantifier.length > 1) {
    core = quantifier.slice(0, -1);
    lazyText = "（惰性：尽量少匹配）";
  }

  if (core === "*") {
    return `重复 0 次或多次${lazyText}`;
  }
  if (core === "+") {
    return `重复 1 次或多次${lazyText}`;
  }
  if (core === "?") {
    return `出现 0 或 1 次${lazyText}`;
  }

  const inner = core.slice(1, -1).replace(/\s+/g, "");
  if (/^\d+$/.test(inner)) {
    return `恰好重复 ${inner} 次${lazyText}`;
  }
  if (/^\d+,$/.test(inner)) {
    return `至少重复 ${inner.slice(0, -1)} 次${lazyText}`;
  }
  if (/^\d+,\d+$/.test(inner)) {
    const [from, to] = inner.split(",");
    return `重复 ${from} 到 ${to} 次${lazyText}`;
  }
  return `重复限制 ${core}${lazyText}`;
}

function describeCharClass(atom) {
  const negated = atom.startsWith("[^");
  const body = atom.slice(negated ? 2 : 1, atom.endsWith("]") ? -1 : atom.length);

  if (body.toLowerCase() === "aeiou") {
    return negated ? "非元音字母" : "元音字母（a/e/i/o/u）";
  }
  if (body === "a-z") {
    return negated ? "非小写英文字母" : "任意小写字母（a-z）";
  }
  if (body === "A-Z") {
    return negated ? "非大写英文字母" : "任意大写字母（A-Z）";
  }
  if (body === "0-9") {
    return negated ? "非数字字符" : "任意数字（0-9）";
  }

  return negated ? `排除集合 [${body}] 中的字符` : `集合 [${body}] 中的任意字符`;
}

function describeToken(atom, quantifier, type) {
  let base = "";

  switch (type) {
    case "alternation":
      base = "“或”分支：匹配左侧或右侧表达式";
      break;
    case "anchor-start":
      base = "开头位置锚点（不消耗字符）";
      break;
    case "anchor-end":
      base = "结尾位置锚点（不消耗字符）";
      break;
    case "dot":
      base = "任意单个字符（不含换行）";
      break;
    case "class":
      base = describeCharClass(atom);
      break;
    case "group":
      if (/^\(\?=/.test(atom)) {
        base = "正向先行断言（仅判断，不消耗字符）";
      } else if (/^\(\?!/.test(atom)) {
        base = "负向先行断言（仅判断，不消耗字符）";
      } else if (/^\(\?<=/.test(atom)) {
        base = "正向后行断言（仅判断，不消耗字符）";
      } else if (/^\(\?<!/.test(atom)) {
        base = "负向后行断言（仅判断，不消耗字符）";
      } else if (/^\(\?<([^>]+)>/.test(atom)) {
        const name = /^\(\?<([^>]+)>/.exec(atom)[1];
        base = `命名捕获分组 “${name}”（整体匹配并可按名引用）`;
      } else if (/^\(\?([ims-]+):/.test(atom)) {
        const mods = /^\(\?([ims-]+):/.exec(atom)[1];
        base = `修饰符非捕获分组（${mods}，仅局部生效）`;
      } else if (/^\(\?:/.test(atom)) {
        base = "非捕获分组（整体匹配，不保存分组）";
      } else {
        base = "捕获分组（整体匹配并可反向引用）";
      }
      break;
    case "escape":
      if (ESCAPE_DESCRIPTIONS[atom]) {
        base = ESCAPE_DESCRIPTIONS[atom];
      } else if (/^\\([1-9]\d*)$/.test(atom)) {
        base = `反向引用第 ${atom.slice(1)} 个捕获分组`;
      } else if (/^\\k<([^>]+)>$/.test(atom)) {
        const name = /^\\k<([^>]+)>$/.exec(atom)[1];
        base = `命名反向引用分组 “${name}”`;
      } else if (/^\\([pP])\{([^}]+)\}$/.test(atom)) {
        const [, kind, prop] = /^\\([pP])\{([^}]+)\}$/.exec(atom);
        base =
          kind === "P"
            ? `排除 Unicode 属性 “${prop}” 的字符`
            : `Unicode 属性 “${prop}” 字符`;
      } else if (/^\\(?:x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|u\{[^}]+\})$/.test(atom)) {
        base = `字符编码转义 ${atom}`;
      } else if (/^\\c[a-zA-Z]$/.test(atom)) {
        base = `控制字符转义 ${atom}`;
      } else {
        base = `转义字面字符 “${atom.slice(1)}”`;
      }
      break;
    default:
      base = atom.length > 1 ? `连续字面文本 “${atom}”` : `字面字符 “${atom}”`;
  }

  const quantifierText = describeQuantifier(quantifier);
  return quantifierText ? `${base}，${quantifierText}` : base;
}

function canMergeLiteralTokens(prev, next) {
  return (
    prev.type === "literal" &&
    next.type === "literal" &&
    prev.quantifier === "" &&
    next.quantifier === "" &&
    prev.end === next.start
  );
}

function mergeAdjacentLiteralTokens(tokens) {
  if (tokens.length < 2) {
    return tokens;
  }

  const merged = [];
  for (const token of tokens) {
    const last = merged[merged.length - 1];
    if (last && canMergeLiteralTokens(last, token)) {
      last.atom += token.atom;
      last.raw = last.atom;
      last.end = token.end;
      last.description = describeToken(last.atom, last.quantifier, last.type);
      continue;
    }
    merged.push({ ...token });
  }

  return merged.map((token, index) => ({ ...token, id: index }));
}

/**
 * Splits a regex source string into top-level visual tokens with Chinese explanations.
 * @param {string} source
 */
export function tokenizePattern(source) {
  const tokens = [];
  let i = 0;
  let id = 0;

  while (i < source.length) {
    const start = i;
    let atom = "";
    let type = "literal";
    const ch = source[i];

    if (ch === "\\") {
      const end = consumeEscape(source, i);
      atom = source.slice(i, end);
      i = end;
      type = "escape";
    } else if (ch === "[") {
      const end = consumeCharClass(source, i);
      atom = source.slice(i, end);
      i = end;
      type = "class";
    } else if (ch === "(") {
      const end = consumeGroup(source, i);
      atom = source.slice(i, end);
      i = end;
      type = "group";
    } else if (ch === "|") {
      atom = "|";
      i += 1;
      type = "alternation";
    } else if (ch === "^") {
      atom = "^";
      i += 1;
      type = "anchor-start";
    } else if (ch === "$") {
      atom = "$";
      i += 1;
      type = "anchor-end";
    } else {
      atom = ch;
      i += 1;
      type = atom === "." ? "dot" : "literal";
    }

    let quantifier = "";
    if (i < source.length && isQuantifiable(type, atom)) {
      const q = readQuantifier(source, i);
      if (q) {
        quantifier = q.value;
        i = q.nextIndex;
      }
    }

    const consumes = atomConsumesCharacters(type, atom);
    const raw = `${atom}${quantifier}`;

    tokens.push({
      id,
      raw,
      atom,
      quantifier,
      start,
      end: i,
      type,
      consumes,
      colorIndex: consumes ? id % TOKEN_COLORS : null,
      description: describeToken(atom, quantifier, type),
    });

    id += 1;
  }

  const normalized = mergeAdjacentLiteralTokens(tokens);
  let colorCursor = 0;
  return normalized.map((token) => {
    if (!token.consumes) {
      return { ...token, colorIndex: null };
    }
    const colorIndex = colorCursor % TOKEN_COLORS;
    colorCursor += 1;
    return { ...token, colorIndex };
  });
}

function countCapturingGroups(source) {
  let count = 0;
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "\\") {
      i += 2;
      continue;
    }
    if (ch === "[") {
      i = consumeCharClass(source, i);
      continue;
    }
    if (ch === "(") {
      if (source[i + 1] !== "?" || /^\(\?<(?![=!])/.test(source.slice(i))) {
        count += 1;
      }
    }
    i += 1;
  }
  return count;
}

function remapBackreferences(fragment, groupIndexMap) {
  let result = "";
  let i = 0;
  while (i < fragment.length) {
    const ch = fragment[i];
    if (ch === "[") {
      const end = consumeCharClass(fragment, i);
      result += fragment.slice(i, end);
      i = end;
      continue;
    }
    if (ch === "\\") {
      const match = /^\\([1-9]\d*)/.exec(fragment.slice(i));
      if (match) {
        const origIndex = Number(match[1]);
        const mapped = groupIndexMap.get(origIndex);
        result += mapped ? `\\${mapped}` : match[0];
        i += match[0].length;
        continue;
      }
      result += fragment.slice(i, i + 2);
      i += 2;
      continue;
    }
    result += ch;
    i += 1;
  }
  return result;
}

function collectExistingGroupNames(tokens) {
  const names = new Set();
  for (const token of tokens) {
    const src = token.raw;
    let i = 0;
    while (i < src.length) {
      const ch = src[i];
      if (ch === "\\") {
        i = consumeEscape(src, i);
        continue;
      }
      if (ch === "[") {
        i = consumeCharClass(src, i);
        continue;
      }
      if (ch === "(" && src[i + 1] === "?" && src[i + 2] === "<") {
        const m = /^\(\?<([^=!>][^>]*)>/.exec(src.slice(i));
        if (m) {
          names.add(m[1]);
          i += m[0].length;
          continue;
        }
      }
      i += 1;
    }
  }
  return names;
}

function chooseSafeGroupPrefix(existingNames) {
  let prefix = "__wm_seg_";
  while (Array.from(existingNames).some((name) => name.startsWith(prefix))) {
    prefix += "x_";
  }
  return prefix;
}

function buildSegmentedPattern(tokens) {
  const existingNames = collectExistingGroupNames(tokens);
  const groupPrefix = chooseSafeGroupPrefix(existingNames);

  // Pass 1: Build original -> shifted capturing group index map
  const groupIndexMap = new Map();
  let origGroupNum = 0;
  let newGroupNum = 0;

  for (const token of tokens) {
    if (token.consumes) {
      newGroupNum += 1; // Outer (?<__wm_seg_N>...) wrapper
    }
    const innerGroups = countCapturingGroups(token.raw);
    for (let g = 0; g < innerGroups; g += 1) {
      origGroupNum += 1;
      newGroupNum += 1;
      groupIndexMap.set(origGroupNum, newGroupNum);
    }
  }

  // Pass 2: Assemble segmented source with remapped numeric backreferences
  let source = "";
  const map = [];
  let groupIndex = 0;

  for (const token of tokens) {
    const rewritten =
      groupIndexMap.size > 0
        ? remapBackreferences(token.raw, groupIndexMap)
        : token.raw;

    if (token.consumes) {
      const groupName = `${groupPrefix}${groupIndex}`;
      source += `(?<${groupName}>${rewritten})`;
      map.push({ tokenId: token.id, colorIndex: token.colorIndex, groupName });
      groupIndex += 1;
    } else {
      source += rewritten;
    }
  }

  return { source, map };
}

function tryBuildRegexWithIndices(source, baseFlags) {
  try {
    return new RegExp(source, `${baseFlags}d`);
  } catch {
    return new RegExp(source, baseFlags);
  }
}

/**
 * Compiles both the fast base RegExp and the segmented highlight RegExp.
 * @param {string} pattern
 * @param {{ wholeWord?: boolean, caseInsensitive?: boolean }} [options]
 */
export function compileRegexBundle(pattern, options = {}) {
  const wholeWord = options.wholeWord !== false;
  const caseInsensitive = options.caseInsensitive !== false;
  const flags = caseInsensitive ? "i" : "";
  const baseSource = wholeWord ? `^(?:${pattern})$` : pattern;

  const baseRegex = new RegExp(baseSource, flags);
  const tokens = tokenizePattern(pattern);
  const segmented = buildSegmentedPattern(tokens);

  let segmentedRegex = null;
  let segmentError = "";

  if (segmented.map.length > 0) {
    const segmentedSource = wholeWord ? `^(?:${segmented.source})$` : segmented.source;
    try {
      segmentedRegex = tryBuildRegexWithIndices(segmentedSource, flags);
    } catch (error) {
      segmentError = error instanceof Error ? error.message : String(error);
    }
  }

  return {
    tokens,
    baseRegex,
    segmentedRegex,
    segmentMap: segmented.map,
    segmentError,
  };
}

/**
 * Extracts accurate character highlight spans from a segmented match result.
 * Uses native RegExp match indices (`d` flag) when available, with cursor fallback.
 */
export function buildSpansFromMatch(word, match, segmentMap) {
  if (!match || !match.groups) {
    return [];
  }

  const indicesGroups = match.indices && match.indices.groups ? match.indices.groups : null;
  const spans = [];
  let cursor = match.index;
  const matchEnd = match.index + match[0].length;

  for (const segment of segmentMap) {
    if (indicesGroups) {
      const range = indicesGroups[segment.groupName];
      if (!range || range[1] <= range[0]) {
        continue;
      }
      spans.push({
        tokenId: segment.tokenId,
        colorIndex: segment.colorIndex,
        start: range[0],
        end: range[1],
      });
      continue;
    }

    const part = match.groups[segment.groupName];
    if (typeof part !== "string" || part.length === 0) {
      continue;
    }

    let partStart = word.indexOf(part, cursor);
    if (partStart < 0 || partStart > matchEnd) {
      partStart = cursor;
    }

    const partEnd = Math.min(partStart + part.length, word.length);
    if (partEnd <= partStart) {
      continue;
    }

    spans.push({
      tokenId: segment.tokenId,
      colorIndex: segment.colorIndex,
      start: partStart,
      end: partEnd,
    });

    cursor = Math.max(cursor, partEnd);
  }

  spans.sort((a, b) => a.start - b.start || a.end - b.end);

  const normalized = [];
  let pointer = -1;
  for (const span of spans) {
    if (span.start < pointer) {
      continue;
    }
    normalized.push(span);
    pointer = span.end;
  }

  return normalized;
}

/**
 * Computes highlight spans for a single matched word.
 */
export function computeWordSpans(word, bundle) {
  if (bundle.segmentedRegex && bundle.segmentMap.length > 0) {
    const match = bundle.segmentedRegex.exec(word);
    if (match) {
      return buildSpansFromMatch(word, match, bundle.segmentMap);
    }
  }

  const match = bundle.baseRegex.exec(word);
  if (match && match[0].length > 0) {
    return [
      {
        tokenId: null,
        colorIndex: null,
        start: match.index,
        end: match.index + match[0].length,
      },
    ];
  }
  return [];
}
