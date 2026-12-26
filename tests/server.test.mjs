import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  negotiateEncoding,
  matchesIfNoneMatch,
  STATIC_ALLOWLIST,
  createApp,
} = require("../server.js");

let hasExpress = false;
try {
  require.resolve("express");
  hasExpress = true;
} catch {
  hasExpress = false;
}

test("negotiateEncoding respects q-values and q=0 exclusions", () => {
  assert.equal(negotiateEncoding("gzip, deflate, br"), "br");
  assert.equal(negotiateEncoding("br;q=0, gzip;q=1"), "gzip");
  assert.equal(negotiateEncoding("br;q=0.5, gzip;q=0.9"), "gzip");
  assert.equal(negotiateEncoding("br;q=0, gzip;q=0"), "identity");
  assert.equal(negotiateEncoding(""), "identity");
});

test("matchesIfNoneMatch validates single, multi, and wildcard ETags", () => {
  assert.equal(matchesIfNoneMatch('W/"123-br"', 'W/"123-br"'), true);
  assert.equal(matchesIfNoneMatch('W/"123-gzip", W/"123-br"', 'W/"123-br"'), true);
  assert.equal(matchesIfNoneMatch('W/"123-gzip"', 'W/"123-br"'), false);
  assert.equal(matchesIfNoneMatch("*", 'W/"123-br"'), true);
});

test("STATIC_ALLOWLIST only exposes intended frontend assets", () => {
  assert.equal(STATIC_ALLOWLIST.has("/"), true);
  assert.equal(STATIC_ALLOWLIST.has("/index.html"), true);
  assert.equal(STATIC_ALLOWLIST.has("/favicon.svg"), true);
  assert.equal(STATIC_ALLOWLIST.has("/js/app.js"), true);
  assert.equal(STATIC_ALLOWLIST.has("/server.js"), false);
  assert.equal(STATIC_ALLOWLIST.has("/Server.js"), false);
  assert.equal(STATIC_ALLOWLIST.has("/package.json"), false);
  assert.equal(STATIC_ALLOWLIST.has("/README.md"), false);
});

test("Express HTTP routes enforce allowlist and compression headers", { skip: !hasExpress }, async () => {
  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const { port } = server.address();
    const base = `http://127.0.0.1:${port}`;

    const rootRes = await fetch(`${base}/`);
    assert.equal(rootRes.status, 200);

    const blocked1 = await fetch(`${base}/server.js`);
    assert.equal(blocked1.status, 404);

    const blocked2 = await fetch(`${base}/Server.js`);
    assert.equal(blocked2.status, 404);

    const blocked3 = await fetch(`${base}/package.json`);
    assert.equal(blocked3.status, 404);

    const blocked4 = await fetch(`${base}/README.md`);
    assert.equal(blocked4.status, 404);

    const dictRes = await fetch(`${base}/words_alpha.txt`, {
      headers: { "Accept-Encoding": "gzip" },
    });
    assert.equal(dictRes.status, 200);
    const etag = dictRes.headers.get("etag");
    assert.ok(etag && etag.endsWith('-gzip"'));

    const cachedRes = await fetch(`${base}/words_alpha.txt`, {
      headers: { "Accept-Encoding": "gzip", "If-None-Match": etag },
    });
    assert.equal(cachedRes.status, 304);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
