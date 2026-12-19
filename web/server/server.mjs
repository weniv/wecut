// wecut 웹 서버 — 정적 파일만 내준다.
//
// 빌드한 화면(dist-web), 글꼴(desktop/fonts → /app-fonts/), 위니브 프렌즈 그림(desktop/characters → /characters/), 고지 글.
// 영상·소리·대본은 받지 않는다: 영상 읽기·분석·음성 인식·내보내기는 모두 사용자의 브라우저 안에서 한다 (web/client/local).
// 그래서 GET·HEAD만 받고, 그 밖의 요청(POST·PUT …)과 /api/는 없다(405·404). 받은 요청의 본문은 읽지 않는다.
//
// 환경 변수: PORT(8080), HOST(0.0.0.0), STATIC_DIR(dist-web)
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const STATIC_DIR = path.resolve(ROOT, process.env.STATIC_DIR || "dist-web");
const FONT_DIR = path.join(ROOT, "desktop/fonts");
const CHARACTER_DIR = path.join(ROOT, "desktop/characters");
const TEXT_FILES = { "LICENSE.txt": path.join(ROOT, "LICENSE"), "THIRD-PARTY-NOTICES.txt": path.join(ROOT, "THIRD-PARTY-NOTICES.txt") };
const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || "0.0.0.0";
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;

/**
 * 화면이 닿을 수 있는 곳 (CSP). connect-src: 이 사이트, 위니브 애널리틱스(페이지뷰: 주소만), 음성 인식 모델을 받는 Hugging Face(GET).
 * script-src의 'wasm-unsafe-eval'은 음성 인식(ONNX Runtime wasm)이 wasm을 쓰기 위한 것이다(eval은 막는다).
 */
export const MODEL_HOSTS = ["https://huggingface.co", "https://*.huggingface.co", "https://*.hf.co"];
export const ANALYTICS_HOST = "https://dev.wenivops.co.kr";
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data: blob:",
  `connect-src 'self' data: blob: ${ANALYTICS_HOST} ${MODEL_HOSTS.join(" ")}`,
  "frame-src 'self'",
  "frame-ancestors 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
};
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".txt", ".svg", ".ttf", ".otf", ".wasm"]);

// 교차 출처 격리(COOP·COEP): 음성 인식이 여러 스레드(SharedArrayBuffer)로 돌게 한다
const baseHeaders = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
};

/** 화면 파일: 빌드 결과·글꼴은 바뀌지 않으므로 압축본을 메모리에 둔다 */
const fileCache = new Map();
const loadFile = async (file) => {
  const stat = await fs.promises.stat(file).catch(() => null);
  if (!stat?.isFile()) return null;
  const cached = fileCache.get(file);
  if (cached && cached.mtime === stat.mtimeMs) return cached;
  const data = await fs.promises.readFile(file);
  const ext = path.extname(file).toLowerCase();
  const entry = {
    mtime: stat.mtimeMs,
    data,
    gzip: COMPRESSIBLE.has(ext) && data.length > 1024 ? zlib.gzipSync(data, { level: 6 }) : null,
    type: MIME_TYPES[ext] || "application/octet-stream",
    etag: `"${stat.size.toString(36)}-${Math.round(stat.mtimeMs).toString(36)}"`,
  };
  fileCache.set(file, entry);
  return entry;
};

const sendFile = async (req, res, file, { immutable = false, maxAge = null } = {}) => {
  const entry = await loadFile(file);
  if (!entry) return false;
  const headers = {
    ...baseHeaders,
    "Content-Type": entry.type,
    ETag: entry.etag,
    // 이름에 해시가 붙은 빌드 파일과 글꼴은 오래 두고, HTML은 늘 새로 묻는다
    "Cache-Control": immutable ? "public, max-age=31536000, immutable" : maxAge ? `public, max-age=${maxAge}` : "no-cache",
    Vary: "Accept-Encoding",
  };
  if (entry.type.startsWith("text/html")) headers["Content-Security-Policy"] = CONTENT_SECURITY_POLICY;
  if (req.headers["if-none-match"] === entry.etag) {
    res.writeHead(304, headers);
    res.end();
    return true;
  }
  const gzip = entry.gzip && /\bgzip\b/.test(req.headers["accept-encoding"] || "");
  const body = gzip ? entry.gzip : entry.data;
  res.writeHead(200, { ...headers, ...(gzip ? { "Content-Encoding": "gzip" } : {}), "Content-Length": body.length });
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
};

/** base 안의 파일만 (../로 밖에 나가지 않게) */
const inside = (base, relative) => {
  const file = path.normalize(path.join(base, relative));
  return file.startsWith(base + path.sep) ? file : null;
};

const sendText = (res, status, text, extra = {}) => {
  res.writeHead(status, { ...baseHeaders, "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", ...extra });
  res.end(text);
};

export const handle = async (req, res) => {
  try {
    // 정적 파일만: 본문이 있는 요청은 읽지 않고 거절한다
    if (req.method !== "GET" && req.method !== "HEAD") {
      req.resume();
      sendText(res, 405, "Method not allowed", { Allow: "GET, HEAD" });
      return;
    }
    const url = new URL(req.url, "http://localhost");
    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      // 깨진 퍼센트 인코딩(%E0%A4%A 등)은 서버 오류가 아니라 잘못된 요청이다
      sendText(res, 400, "Bad request");
      return;
    }
    if (pathname.startsWith("/app-fonts/")) {
      const file = inside(FONT_DIR, pathname.slice("/app-fonts/".length));
      if (file && (await sendFile(req, res, file, { immutable: true }))) return;
    } else if (pathname.startsWith("/characters/")) {
      const file = inside(CHARACTER_DIR, pathname.slice("/characters/".length));
      if (file && file.endsWith(".png") && (await sendFile(req, res, file, { maxAge: 86400 }))) return;
    } else if (Object.hasOwn(TEXT_FILES, pathname.slice(1))) {
      if (await sendFile(req, res, TEXT_FILES[pathname.slice(1)])) return;
    } else if (!pathname.startsWith("/api/")) {
      const relative = pathname === "/" ? "index.html" : pathname.slice(1);
      const file = inside(STATIC_DIR, relative);
      if (file && (await sendFile(req, res, file, { immutable: relative.startsWith("assets/") }))) return;
    }
    sendText(res, 404, "Not found");
  } catch (error) {
    console.error("[wecut web]", error);
    if (!res.headersSent) sendText(res, 500, "Server error");
    else res.destroy();
  }
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const server = http.createServer(handle);
  server.headersTimeout = 60 * 1000;
  server.requestTimeout = 60 * 1000;
  if (!fs.existsSync(path.join(STATIC_DIR, "index.html"))) console.warn(`[wecut web] ${path.relative(ROOT, STATIC_DIR)}/index.html이 없어요. 화면을 먼저 빌드하세요 (npm run web:build).`);
  server.listen(PORT, HOST, () => console.log(`[wecut web] ${VERSION} http://${HOST === "0.0.0.0" ? "localhost" : HOST}:${PORT} (정적 파일만, 영상 처리는 브라우저 안에서)`));
  const shutdown = () => server.close(() => process.exit(0));
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
