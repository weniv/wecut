// 웹판 서버(web/server): 정적 파일만 내준다. 영상을 받는 길(/api, PUT·POST)이 없고, 화면이 닿을 수 있는 곳(CSP)이 좁다.
// 서버를 실제로 띄워 HTTP로 묻는다 (화면 빌드가 없으면 화면 파일 확인은 건너뛴다).
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { CONTENT_SECURITY_POLICY } from "../web/server/server.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

const freePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

test("웹 서버: 정적 파일만, /api와 올리기(PUT·POST)는 없다, 교차 출처 격리와 좁은 CSP", { timeout: 60_000 }, async (t) => {
  const port = await freePort();
  const child = spawn(process.execPath, [path.join(root, "web/server/server.mjs")], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
  t.after(() => child.kill());
  const base = `http://127.0.0.1:${port}/`;
  for (let i = 0; i < 100; i += 1) {
    if (await fetch(`${base}characters/licat.png`).then((response) => response.ok, () => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const character = await fetch(`${base}characters/licat.png`);
  assert.equal(character.status, 200);
  assert.equal(character.headers.get("content-type"), "image/png");
  assert.equal(character.headers.get("cross-origin-embedder-policy"), "require-corp");
  assert.equal(character.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.equal((await fetch(`${base}app-fonts/PretendardVariable.ttf`)).status, 200);
  assert.equal((await fetch(`${base}THIRD-PARTY-NOTICES.txt`)).status, 200);
  // 깨진 퍼센트 인코딩은 500이 아니라 400
  assert.equal((await fetch(`${base}%E0%A4%A`)).status, 400);
  assert.equal((await fetch(`${base}characters/%E0%A4%A`)).status, 400);
  // 영상을 받던 길은 없다
  for (const pathname of ["api/health", "api/media/0123456789abcdef0123456789abcdef", "api/stt/status", "api/export"]) assert.equal((await fetch(`${base}${pathname}`)).status, 404, pathname);
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const response = await fetch(`${base}api/media/0123456789abcdef0123456789abcdef/upload`, { method, body: method === "DELETE" ? undefined : new Uint8Array(1024) });
    assert.equal(response.status, 405, method);
    assert.equal(response.headers.get("allow"), "GET, HEAD");
  }
  // 밖으로 나가는 길(CSP connect-src): 이 사이트, 애널리틱스, 모델 받는 곳(Hugging Face)만
  const connect = CONTENT_SECURITY_POLICY.split("; ").find((part) => part.startsWith("connect-src")).split(" ").slice(1);
  assert.deepEqual(connect, ["'self'", "data:", "blob:", "https://dev.wenivops.co.kr", "https://huggingface.co", "https://*.huggingface.co", "https://*.hf.co"]);
  assert.match(CONTENT_SECURITY_POLICY, /script-src 'self' 'wasm-unsafe-eval';/);
  assert.match(CONTENT_SECURITY_POLICY, /form-action 'none'/);
  if (fs.existsSync(path.join(root, "dist-web/index.html"))) {
    const index = await fetch(base);
    assert.equal(index.status, 200);
    assert.equal(index.headers.get("content-security-policy"), CONTENT_SECURITY_POLICY);
    // 음성 인식의 ONNX Runtime wasm은 이 사이트에서 (CDN이 아니다)
    const assets = fs.readdirSync(path.join(root, "dist-web/assets"));
    const wasm = assets.find((name) => name.endsWith(".wasm"));
    assert.ok(wasm, "wasm이 빌드에 들어 있다");
    const response = await fetch(`${base}assets/${wasm}`, { method: "HEAD" });
    assert.equal(response.headers.get("content-type"), "application/wasm");
    const bundle = assets.filter((name) => name.endsWith(".js")).map((name) => fs.readFileSync(path.join(root, "dist-web/assets", name), "utf8")).join("\n");
    assert.doesNotMatch(bundle, /api\/media|\/api\/export|api\/jobs/, "화면 코드에 서버로 영상을 보내는 길이 없다");
  }
});
