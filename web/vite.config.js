import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 웹 화면 빌드 (npm run web:dev, npm run web:build)
// 편집 화면은 데스크톱 화면(desktop/renderer)을 그대로 쓰고, 통로(window.wnv)만 web/client/doc/bridge.js로 바꾼다.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const STATIC_PORT = Number(process.env.WECUT_WEB_API_PORT) || 5199;

// 개발 서버도 글꼴을 app-fonts/ 주소로 내준다 (빌드한 화면은 web/server가 내준다)
const FONT_DIR = path.join(root, "desktop/fonts");
const appFonts = {
  name: "wecut-web-app-fonts",
  configureServer(server) {
    server.middlewares.use("/app-fonts", (req, res, next) => {
      const name = decodeURIComponent((req.url || "").split("?")[0]).replace(/^\/+/, "");
      const file = path.join(FONT_DIR, name);
      if (!name || !file.startsWith(FONT_DIR + path.sep) || !fs.existsSync(file)) return next();
      res.setHeader("Content-Type", "font/ttf");
      fs.createReadStream(file).pipe(res);
    });
  },
};

export default defineConfig({
  root: path.join(root, "web/client"),
  base: "./",
  publicDir: false,
  plugins: [appFonts, react()],
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  // 음성 인식 일꾼(transformers.js)이 쓰는 ONNX Runtime wasm은 이 사이트에서 내준다 (CDN에서 받지 않는다)
  resolve: { alias: { "ort-dist": path.join(root, "node_modules/onnxruntime-web/dist") } },
  worker: { format: "es" },
  optimizeDeps: { exclude: ["@huggingface/transformers", "onnxruntime-web"] },
  server: {
    port: 5198,
    strictPort: false,
    fs: { allow: [root] },
    // 여러 스레드 wasm(SharedArrayBuffer)을 쓰려면 교차 출처 격리가 필요하다 (web/server와 같은 머리)
    headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp" },
    // 캐릭터 그림·고지 글은 정적 서버(web/server)가 내준다. 영상 처리는 모두 브라우저 안에서 하므로 /api는 없다
    proxy: Object.fromEntries(["/characters", "/LICENSE.txt", "/THIRD-PARTY-NOTICES.txt"].map((prefix) => [prefix, `http://127.0.0.1:${STATIC_PORT}`])),
  },
  build: {
    outDir: path.join(root, "dist-web"),
    emptyOutDir: true,
    target: "es2022",
    chunkSizeWarningLimit: 4000,
    assetsInlineLimit: 0,
    rollupOptions: {
      input: {
        index: path.join(root, "web/client/index.html"),
        doc: path.join(root, "web/client/doc.html"),
      },
    },
  },
});
