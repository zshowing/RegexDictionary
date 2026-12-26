import test from "node:test";
import assert from "node:assert/strict";
import {
  compileRegexBundle,
  computeWordSpans,
  parseWordEntries,
  parseWordList,
  tokenizePattern,
} from "../js/regex-engine.js";

test("tokenizePattern handles multi-char escapes without splitting", () => {
  const tokens = tokenizePattern("\\k<foo>\\u0061\\x62\\cA\\10");
  assert.deepEqual(
    tokens.map((t) => t.raw),
    ["\\k<foo>", "\\u0061", "\\x62", "\\cA", "\\10"]
  );
  assert.match(tokens[0].description, /命名反向引用.*foo/);
  assert.match(tokens[4].description, /反向引用第 10 个捕获分组/);
});

test("tokenizePattern distinguishes named groups, non-capturing groups, and lookarounds", () => {
  const tokens = tokenizePattern("(?<root>spect)(?:ion)(?=s)(?<=a)");
  assert.equal(tokens.length, 4);
  assert.match(tokens[0].description, /命名捕获分组.*root/);
  assert.equal(tokens[0].consumes, true);

  assert.match(tokens[1].description, /非捕获分组/);
  assert.equal(tokens[1].consumes, true);

  assert.match(tokens[2].description, /正向先行断言/);
  assert.equal(tokens[2].consumes, false);

  assert.match(tokens[3].description, /正向后行断言/);
  assert.equal(tokens[3].consumes, false);
});

test("tokenizePattern treats anchors consistently even next to \\b", () => {
  const tokens = tokenizePattern("^\\bsub.*tion$\\b");
  const endAnchor = tokens.find((t) => t.raw === "$");
  assert.ok(endAnchor);
  assert.equal(endAnchor.type, "anchor-end");
  assert.equal(endAnchor.consumes, false);
});

test("compileRegexBundle avoids capture group name collision when user writes (?<seg0>...)", () => {
  const bundle = compileRegexBundle("^(?<seg0>[a-z]{3})\\k<seg0>$");
  assert.equal(bundle.segmentError, "");
  assert.equal(bundle.baseRegex.test("bonbon"), true);
  assert.equal(bundle.baseRegex.test("foobar"), false);

  const spans = computeWordSpans("bonbon", bundle);
  assert.equal(spans.length, 2);
  assert.deepEqual(
    spans.map((s) => "bonbon".slice(s.start, s.end)),
    ["bon", "bon"]
  );
});

test("compileRegexBundle remaps numeric backreferences accurately", () => {
  const bundle = compileRegexBundle("^([a-z])([a-z])[a-z]\\2\\1$");
  assert.equal(bundle.segmentError, "");
  assert.equal(bundle.baseRegex.test("radar"), true);
  assert.equal(bundle.baseRegex.test("hello"), false);

  const spans = computeWordSpans("radar", bundle);
  assert.deepEqual(
    spans.map((s) => "radar".slice(s.start, s.end)),
    ["r", "a", "d", "a", "r"]
  );
});

test("compileRegexBundle supports partial mode and case sensitivity", () => {
  const partialBundle = compileRegexBundle("spect", { wholeWord: false });
  assert.equal(partialBundle.baseRegex.test("inspect"), true);
  const spans = computeWordSpans("inspect", partialBundle);
  assert.deepEqual(spans.map((s) => [s.start, s.end]), [[2, 7]]);

  const caseSensitiveBundle = compileRegexBundle("^Hello$", {
    wholeWord: true,
    caseInsensitive: false,
  });
  assert.equal(caseSensitiveBundle.baseRegex.test("Hello"), true);
  assert.equal(caseSensitiveBundle.baseRegex.test("hello"), false);
});

test("parseWordEntries deduplicates words and parses TSV/CSV definitions", () => {
  const sample = [
    "abandon\tv. 放弃；抛弃",
    "abate,v. 减轻；减弱",
    "abandon\tv. 重复词条应被去重",
    "   ",
    "acumen",
    "acumen\tn. 敏锐；精明",
  ].join("\n");

  const parsed = parseWordEntries(sample);
  assert.deepEqual(parsed.words, ["abandon", "abate", "acumen"]);
  assert.equal(parsed.duplicateCount, 2);
  assert.equal(parsed.hasDefinitions, true);
  assert.equal(parsed.definitions.get("abandon"), "v. 放弃；抛弃");
  assert.equal(parsed.definitions.get("abate"), "v. 减轻；减弱");
  assert.equal(parsed.definitions.get("acumen"), "n. 敏锐；精明");

  assert.deepEqual(parseWordList(sample), ["abandon", "abate", "acumen"]);
});
