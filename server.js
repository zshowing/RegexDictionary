const express = require("express");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = "0.0.0.0";
const ROOT_DIR = __dirname;
const DICT_PATH = path.join(ROOT_DIR, "words_alpha.txt");

const BLOCKED_PATHS = new Set([
  "/server.js",
  "/package.json",
  "/package-lock.json",
]);

/**
 * In-memory compressed cache for the dictionary file (4.2 MB -> ~1 MB gzip/br).
 * Lazily initialized once and reused across requests for near-zero CPU overhead.
 */
const dictCache = {
  raw: null,
  gzip: null,
  br: null,
  etag: null,
};

function ensureDictCache() {
  if (dictCache.raw) {
    return;
  }
  const raw = fs.readFileSync(DICT_PATH);
  const stat = fs.statSync(DICT_PATH);
  dictCache.raw = raw;
  dictCache.gzip = zlib.gzipSync(raw, { level: 6 });
  dictCache.br = zlib.brotliCompressSync(raw, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 5,
    },
  });
  dictCache.etag = `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
}

app.disable("x-powered-by");

app.use((req, res, next) => {
  if (
    BLOCKED_PATHS.has(req.path) ||
    req.path.startsWith("/node_modules")
  ) {
    return res.status(404).end();
  }
  next();
});

app.get("/words_alpha.txt", (req, res) => {
  try {
    ensureDictCache();
  } catch (error) {
    console.error("Failed to read dictionary file:", error);
    return res.status(500).send("Dictionary unavailable");
  }

  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.setHeader("Vary", "Accept-Encoding");
  res.setHeader("ETag", dictCache.etag);

  if (req.headers["if-none-match"] === dictCache.etag) {
    return res.status(304).end();
  }

  const acceptEncoding = String(req.headers["accept-encoding"] || "");
  if (acceptEncoding.includes("br") && dictCache.br) {
    res.setHeader("Content-Encoding", "br");
    return res.send(dictCache.br);
  }
  if (acceptEncoding.includes("gzip") && dictCache.gzip) {
    res.setHeader("Content-Encoding", "gzip");
    return res.send(dictCache.gzip);
  }
  return res.send(dictCache.raw);
});

app.use(
  express.static(ROOT_DIR, {
    dotfiles: "ignore",
    setHeaders(res, filePath) {
      if (filePath.endsWith(".html") || filePath.endsWith(".js") || filePath.endsWith(".css")) {
        res.setHeader("Cache-Control", "no-cache");
      }
    },
  })
);

app.get("/", (_req, res) => {
  res.sendFile(path.join(ROOT_DIR, "index.html"));
});

app.listen(PORT, HOST, () => {
  console.log(`Server running at http://${HOST}:${PORT}`);
});
