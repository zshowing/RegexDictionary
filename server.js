const fs = require("fs");
const path = require("path");
const { promisify } = require("util");
const zlib = require("zlib");

const gzipAsync = promisify(zlib.gzip);
const brotliCompressAsync = promisify(zlib.brotliCompress);

const ROOT_DIR = __dirname;
const DICT_PATH = path.join(ROOT_DIR, "words_alpha.txt");

/**
 * Strict static file allowlist so server source, manifests, tests, and docs
 * can never be leaked even on case-insensitive filesystems or encoded paths.
 */
const STATIC_ALLOWLIST = new Map([
  ["/", { file: "index.html", contentType: "text/html; charset=utf-8", cacheControl: "no-cache" }],
  ["/index.html", { file: "index.html", contentType: "text/html; charset=utf-8", cacheControl: "no-cache" }],
  ["/styles.css", { file: "styles.css", contentType: "text/css; charset=utf-8", cacheControl: "no-cache" }],
  ["/favicon.svg", { file: "favicon.svg", contentType: "image/svg+xml", cacheControl: "public, max-age=86400" }],
  ["/js/app.js", { file: "js/app.js", contentType: "text/javascript; charset=utf-8", cacheControl: "no-cache" }],
  ["/js/regex-engine.js", { file: "js/regex-engine.js", contentType: "text/javascript; charset=utf-8", cacheControl: "no-cache" }],
  ["/js/search-worker.js", { file: "js/search-worker.js", contentType: "text/javascript; charset=utf-8", cacheControl: "no-cache" }],
]);

/**
 * Parses an HTTP Accept-Encoding header respecting q-values and q=0 exclusions.
 * @param {string} headerValue
 * @returns {"br" | "gzip" | "identity"}
 */
function negotiateEncoding(headerValue) {
  const raw = String(headerValue || "").trim();
  if (!raw) {
    return "identity";
  }

  const weights = new Map();
  let wildcardWeight = null;

  for (const part of raw.split(",")) {
    const segments = part.trim().split(";").map((s) => s.trim());
    const encoding = (segments[0] || "").toLowerCase();
    if (!encoding) {
      continue;
    }

    let q = 1;
    for (let i = 1; i < segments.length; i += 1) {
      const m = /^q=([0-9.]+)$/i.exec(segments[i]);
      if (m) {
        const parsed = Number(m[1]);
        if (Number.isFinite(parsed)) {
          q = Math.max(0, Math.min(1, parsed));
        }
      }
    }

    if (encoding === "*") {
      wildcardWeight = q;
    } else {
      weights.set(encoding, q);
    }
  }

  const getWeight = (name) => {
    if (weights.has(name)) {
      return weights.get(name);
    }
    return wildcardWeight !== null ? wildcardWeight : 0;
  };

  const brWeight = getWeight("br");
  const gzipWeight = getWeight("gzip");

  if (brWeight > 0 && brWeight >= gzipWeight) {
    return "br";
  }
  if (gzipWeight > 0) {
    return "gzip";
  }
  return "identity";
}

function matchesIfNoneMatch(headerValue, etag) {
  if (!headerValue || !etag) {
    return false;
  }
  const value = String(headerValue).trim();
  if (value === "*") {
    return true;
  }
  return value
    .split(",")
    .map((item) => item.trim())
    .some((candidate) => candidate === etag);
}

/**
 * In-memory compressed cache for the dictionary file (4.0 MB -> ~1 MB gzip/br).
 * Warmed up asynchronously at server startup to avoid blocking the event loop.
 */
const dictCache = {
  raw: null,
  gzip: null,
  br: null,
  etags: {
    identity: null,
    gzip: null,
    br: null,
  },
  warmupPromise: null,
};

async function ensureDictCacheAsync(dictPath = DICT_PATH) {
  if (dictCache.raw) {
    return dictCache;
  }
  if (!dictCache.warmupPromise) {
    dictCache.warmupPromise = (async () => {
      const [raw, stat] = await Promise.all([
        fs.promises.readFile(dictPath),
        fs.promises.stat(dictPath),
      ]);
      const [gzip, br] = await Promise.all([
        gzipAsync(raw, { level: 6 }),
        brotliCompressAsync(raw, {
          params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
          },
        }),
      ]);

      const baseTag = `${stat.size}-${Math.trunc(stat.mtimeMs)}`;
      dictCache.raw = raw;
      dictCache.gzip = gzip;
      dictCache.br = br;
      dictCache.etags = {
        identity: `W/"${baseTag}-raw"`,
        gzip: `W/"${baseTag}-gzip"`,
        br: `W/"${baseTag}-br"`,
      };
      return dictCache;
    })().catch((err) => {
      dictCache.warmupPromise = null;
      throw err;
    });
  }
  return dictCache.warmupPromise;
}

function createApp(options = {}) {
  const express = require("express");
  const rootDir = options.rootDir || ROOT_DIR;
  const dictPath = options.dictPath || path.join(rootDir, "words_alpha.txt");
  const app = express();

  app.disable("x-powered-by");

  // Basic security headers
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer-when-downgrade");
    next();
  });

  app.get("/favicon.ico", (_req, res) => {
    res.status(204).end();
  });

  app.get("/words_alpha.txt", async (req, res) => {
    let cache;
    try {
      cache = await ensureDictCacheAsync(dictPath);
    } catch (error) {
      console.error("Failed to read dictionary file:", error);
      return res.status(500).send("Dictionary unavailable");
    }

    const encoding = negotiateEncoding(req.headers["accept-encoding"]);
    const etag = cache.etags[encoding];

    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.setHeader("Vary", "Accept-Encoding");
    res.setHeader("ETag", etag);

    if (matchesIfNoneMatch(req.headers["if-none-match"], etag)) {
      return res.status(304).end();
    }

    if (encoding === "br" && cache.br) {
      res.setHeader("Content-Encoding", "br");
      return res.send(cache.br);
    }
    if (encoding === "gzip" && cache.gzip) {
      res.setHeader("Content-Encoding", "gzip");
      return res.send(cache.gzip);
    }
    return res.send(cache.raw);
  });

  app.get("*", (req, res) => {
    let normalizedPath = req.path;
    try {
      normalizedPath = decodeURIComponent(req.path);
    } catch {
      return res.status(400).end();
    }

    const entry = STATIC_ALLOWLIST.get(normalizedPath);
    if (!entry) {
      return res.status(404).end();
    }

    const resolved = path.join(rootDir, entry.file);
    res.setHeader("Content-Type", entry.contentType);
    res.setHeader("Cache-Control", entry.cacheControl);
    return res.sendFile(resolved);
  });

  return app;
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const HOST = "0.0.0.0";
  const app = createApp();

  app.listen(PORT, HOST, () => {
    console.log(`Server running at http://${HOST}:${PORT}`);
    ensureDictCacheAsync().catch((err) => {
      console.error("Dictionary cache warmup failed:", err);
    });
  });
}

module.exports = {
  createApp,
  negotiateEncoding,
  matchesIfNoneMatch,
  ensureDictCacheAsync,
  STATIC_ALLOWLIST,
};
