require("./smoke-errors.cjs");
// Electron 안에서 도는 점검 (scripts/smoke.mjs가 띄운다).
// 임시 폴더에 시험 영상(말소리 대신 삐 소리와 무음)을 만들어 앱에서 열고, MCP 서버(AI 연결)로 무음 자르기·자막·캐릭터·음량을
// 편집하고 장표를 얹은 뒤 장면을 보고, 영상을 내보내고, 프로젝트를 저장해 다시 읽어 본다.
// WECUT_SMOKE_SHOT=<폴더>를 주면 화면을 PNG로 찍어 둔다 (눈으로 확인할 때).
// 소리는 끈 채로 돈다 (점검 영상의 삐 소리가 스피커로 나가지 않게). 들어야 하면 npm run smoke -- --sound.
const { app, BrowserWindow, dialog, webContents } = require("electron");
const { spawn, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");

const root = process.env.WECUT_SMOKE_ROOT;
const appDir = process.env.WECUT_SMOKE_APP;
const shots = process.env.WECUT_SMOKE_SHOT || "";
if (!root || !appDir) throw new Error("Run npm run smoke.");
const userData = path.join(root, "user-data");
const videos = path.join(root, "영상");
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(videos, { recursive: true });
fs.writeFileSync(path.join(userData, "settings.json"), JSON.stringify({ aiFolders: [videos] }));
process.env.WECUT_USER_DATA = userData;
process.env.WECUT_SMOKE = "1";
process.env.CODEX_HOME = path.join(root, "codex");
app.setPath("userData", userData);
app.setAppPath(appDir);
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
if (process.env.WECUT_SMOKE_SOUND !== "1") app.commandLine.appendSwitch("mute-audio");

const failures = [];
app.on("web-contents-created", (_event, contents) => {
  contents.on("console-message", (event) => {
    if (event.level === "error" && !/Autofill/.test(event.message)) failures.push(event.message);
  });
  contents.on("render-process-gone", (_event, details) => failures.push(JSON.stringify(details)));
});
dialog.showMessageBox = async (_win, options) => {
  const value = options || _win;
  if (value.type === "error") failures.push(`${value.message} ${value.detail || ""}`);
  return { response: 1 };
};

const waitFor = async (fn, label, ms = 30000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await fn().catch(() => null);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Smoke test timed out: ${label}`);
};

const ffmpeg = () => {
  for (const candidate of [path.join(process.resourcesPath || "", "ffmpeg", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"), path.join(appDir, "node_modules/ffmpeg-static", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg"), path.join(__dirname, "../node_modules/ffmpeg-static", process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg")]) {
    if (fs.existsSync(candidate)) return candidate;
  }
  throw new Error("ffmpeg가 없어요.");
};

/** MCP 서버를 AI 앱처럼 띄운다 (실행 파일을 Node 모드로) */
const startMcp = () => {
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  const child = spawn(process.execPath, [path.join(appDir, "desktop/mcp/server.cjs").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked"), "--user-data", userData], { env, stdio: ["pipe", "pipe", "inherit"] });
  let buffer = "";
  const waiting = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let index = buffer.indexOf("\n");
    while (index >= 0) {
      const message = JSON.parse(buffer.slice(0, index));
      buffer = buffer.slice(index + 1);
      index = buffer.indexOf("\n");
      waiting.get(message.id)?.(message);
    }
  });
  let id = 0;
  const call = (method, params) =>
    new Promise((resolve) => {
      id += 1;
      waiting.set(id, resolve);
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  const tool = async (name, args) => {
    const response = await call("tools/call", { name, arguments: args });
    const text = response.result?.content?.[0]?.text || JSON.stringify(response.error);
    if (response.result?.isError) throw new Error(`${name}: ${text}`);
    return { text, content: response.result.content };
  };
  return { call, tool, stop: () => child.kill() };
};

const shoot = async (name) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  const win = BrowserWindow.getAllWindows()[0];
  const image = await win.webContents.capturePage().catch(() => null);
  const views = win.contentView.children;
  // 편집 화면(WebContentsView)을 찍는다
  for (const view of views) {
    if (!view.getVisible?.() && views.length > 1) continue;
    const shot = await view.webContents.capturePage().catch(() => null);
    if (shot && !shot.isEmpty()) fs.writeFileSync(path.join(shots, `${name}.png`), shot.toPNG());
  }
  if (image && !image.isEmpty()) fs.writeFileSync(path.join(shots, `${name}-tabs.png`), image.toPNG());
};

require(path.join(appDir, "desktop/main/main.cjs"));

(async () => {
  // 시험 영상: 8초, 1.5초 소리 → 2초 무음 → 1.5초 소리 → 1.5초 무음 → 1.5초 소리
  const video = path.join(videos, "시험 영상.mp4");
  const made = spawnSync(ffmpeg(), [
    "-v", "error", "-y",
    "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30",
    "-f", "lavfi", "-i", "aevalsrc='0.4*sin(2*PI*440*t)*(lt(t,1.5)+between(t,3.5,5)+gt(t,6.5))':s=48000",
    "-t", "8", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", video,
  ]);
  assert.equal(made.status, 0, String(made.stderr));
  await app.whenReady();
  const win = await waitFor(async () => BrowserWindow.getAllWindows()[0], "창");
  win.setSize(1400, 900);

  let mcp = null;
  try {
    const start = await waitFor(async () => {
      const contents = webContents.getAllWebContents().find((item) => /index\.html/.test(item.getURL()));
      return contents && (await contents.executeJavaScript("!!document.querySelector('.start')")) ? contents : null;
    }, "시작 화면");
    await shoot("1-start");
    await start.executeJavaScript(`window.wnv.openPaths([${JSON.stringify(video)}])`);
    const view = await waitFor(async () => ((await start.executeJavaScript("!!(window.__wnv && Object.keys(window.__wnv.levels()).length)")) ? start : null), "편집 화면·소리 분석");
    assert.equal(await view.executeJavaScript("window.__wnv.project().clips.length"), 1);
    await new Promise((resolve) => setTimeout(resolve, 800));
    await shoot("2-opened");

    // 재생: 미리보기가 실제로 움직인다
    await view.executeJavaScript("window.__wnv.player().play()");
    await waitFor(async () => (await view.executeJavaScript("window.__wnv.time()")) > 0.5 || null, "재생", 8000);
    await view.executeJavaScript("window.__wnv.player().pause()");

    // AI 연결: MCP 서버 → 앱 통로 → 열린 프로젝트를 그 자리에서 편집
    mcp = startMcp();
    const init = await mcp.call("initialize", { protocolVersion: "2025-06-18" });
    assert.equal(init.result.serverInfo.name, "wecut");
    assert.match((await mcp.tool("get_open_projects", {})).text, /\[지금 보는 탭\] 시험 영상/);
    assert.match((await mcp.tool("find_silences", { min_silence: 1 })).text, /무음 구간 2개/);
    assert.match((await mcp.tool("remove_silence", { min_silence: 1, padding: 0.1 })).text, /무음 2곳/);
    const clips = await view.executeJavaScript("window.__wnv.project().clips.length");
    assert.equal(clips, 3, "화면의 프로젝트가 바뀌었다");
    await waitFor(async () => (await view.executeJavaScript("document.querySelectorAll('.tl-mark').length")) > 0 || null, "AI가 바꾼 곳 표시", 3000);
    assert.match((await mcp.tool("add_subtitles", { items: [{ start: 0.2, end: 1.4, text: "안녕하세요 위니브입니다" }, { start: 1.6, end: 3, text: "두 번째 자막" }] })).text, /자막 2개/);
    assert.match((await mcp.tool("add_character", { character: "라이캣", start: 0, duration: 3 })).text, /라이캣/);
    // 앱에 든 그림은 쓰는 것만 읽는다: 넣은 캐릭터의 그림과, 캐릭터 패널에 보이는 그림이 실제로 떠야 한다
    await view.executeJavaScript("[...document.querySelectorAll('.side-tabs button, .panel-tabs button, [role=tab], button')].find((item) => item.textContent.trim() === '캐릭터').click()");
    await waitFor(async () => (await view.executeJavaScript("[...document.querySelectorAll('.character-grid img')].filter((item) => item.complete && item.naturalWidth > 0).length")) >= 6 || null, "캐릭터 패널의 그림", 8000);
    assert.match((await mcp.tool("add_text", { text: "wecut", start: 0, end: 2, position: "top" })).text, /글자/);
    assert.match((await mcp.tool("set_volume", { start: 0, end: 1, gain_db: 4 })).text, /\+4dB/);
    // 장표: AI가 쓴 HTML을 앱이 그림으로 그려 말에 맞춰 얹는다 (오른쪽에 크게). 그린 PNG와 원본 옆 발표 파일을 본다.
    // 둘째 장표의 바깥 그림 주소는 막혀야 한다 (그래도 그리기는 끝난다)
    const slideResult = await mcp.tool("add_slides", {
      title: "시험",
      layout: "side",
      css: "body { background: #123456; color: #fff; } h1 { margin: 120px; font-size: 120px; }",
      slides: [
        { start: 0, html: "<h1>첫 장표</h1>" },
        { start: 2.5, html: '<div style="position:absolute;inset:0;background:#7a1f5c"><h1>둘째</h1></div><img src="https://example.com/x.png">' },
      ],
    });
    assert.match(slideResult.text, /장표 2장을 오른쪽에 크게/, slideResult.text);
    assert.ok(fs.existsSync(path.join(videos, "시험 장표.html")), "원본 옆 발표 파일");
    const deckDir = path.join(userData, "slides", fs.readdirSync(path.join(userData, "slides"))[0]);
    const { nativeImage } = require("electron");
    for (const [name, bgr] of [
      ["01.png", [0x56, 0x34, 0x12]],
      ["02.png", [0x5c, 0x1f, 0x7a]],
    ]) {
      const image = nativeImage.createFromPath(path.join(deckDir, name));
      assert.deepEqual(image.getSize(), { width: 1920, height: 1080 }, name);
      const offset = (1000 * 1920 + 1800) * 4;
      const pixel = image.toBitmap().subarray(offset, offset + 3);
      assert.ok(bgr.every((value, index) => Math.abs(pixel[index] - value) < 6), `${name} 바탕색 ${[...pixel]}`);
    }
    // 손 편집과 같은 명령: AI가 클립 순서를 바꾸고 원본 구간을 끼워 넣은 뒤 되돌린다 (화면의 프로젝트가 바뀐다)
    const before = await view.executeJavaScript("JSON.stringify(window.__wnv.project().clips)");
    assert.match((await mcp.tool("move_clip", { clip: 1, to: 2 })).text, /2번째 자리로 옮겼어요/);
    assert.match((await mcp.tool("insert_clips", { items: [{ media: "m1", start: 0, end: 0.5 }], at: 0 })).text, /0:00\.00에 넣었어요/);
    assert.equal(await view.executeJavaScript("window.__wnv.project().clips.length"), 5, "옮기고 끼워 넣은 뒤 클립 5개");
    // 화면 돌리기: 단추는 원본을 세우고(미리 보기도 돌아간다), AI가 거꾸로 돌리면 처음 그대로
    const shape = () => view.executeJavaScript("(() => { const o = window.__wnv.project().output; return [o.width > o.height, document.querySelector('.stage-video').style.transform]; })()");
    const overlaysBefore = await view.executeJavaScript("JSON.stringify(window.__wnv.project().overlays)");
    await view.executeJavaScript("document.querySelector('.turn-button').click()");
    await waitFor(async () => { const [wide, transform] = await shape(); return (!wide && transform.includes("rotate(90deg)")) || null; }, "단추로 세로로 세우기", 3000);
    if (shots) await new Promise((resolve) => setTimeout(resolve, 700));
    await shoot("3-turned");
    assert.match((await mcp.tool("undo", { steps: 1 })).text, /1번 되돌렸어요/);
    await waitFor(async () => { const [wide, transform] = await shape(); return (wide && !transform) || null; }, "되돌리면 다시 가로", 3000);
    assert.equal(await view.executeJavaScript("JSON.stringify(window.__wnv.project().overlays)"), overlaysBefore);
    assert.match((await mcp.tool("rotate_video", { degrees: 180 })).text, /180° 돌렸어요/);
    await mcp.tool("undo", { steps: 1 });
    // 사람의 복사·붙여넣기: 클립을 눌러 고르고, 메뉴의 복사·붙여넣기(Electron 역할 = webContents.copy/paste)로 재생 위치에 붙인다
    const clipBox = await view.executeJavaScript("(() => { const r = document.querySelectorAll('.tl-clip')[1].getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + 40) }; })()");
    view.sendInputEvent({ type: "mouseDown", x: clipBox.x, y: clipBox.y, button: "left", clickCount: 1 });
    view.sendInputEvent({ type: "mouseUp", x: clipBox.x, y: clipBox.y, button: "left", clickCount: 1 });
    await waitFor(async () => (await view.executeJavaScript("document.querySelectorAll('.tl-clip.is-selected').length")) === 1 || null, "클립 고르기", 3000);
    view.copy();
    await waitFor(async () => (await view.executeJavaScript("document.querySelector('.notice')?.textContent || ''")).includes("복사했어요") || null, "복사 알림", 3000);
    view.paste();
    await waitFor(async () => (await view.executeJavaScript("window.__wnv.project().clips.length")) > 5 || null, "붙여넣기 (재생 위치에 하나 더)", 3000);
    assert.match((await mcp.tool("undo", { steps: 3 })).text, /3번 되돌렸어요/);
    assert.equal(await view.executeJavaScript("JSON.stringify(window.__wnv.project().clips)"), before, "되돌리면 처음 그대로");
    // 막대 한 번 끌기 = 실행 취소 한 단계, 끈 뒤에는 초점이 풀려 L이 재생(빨리 보기 표시)으로 간다
    const key = (keyCode, modifiers = []) => {
      view.sendInputEvent({ type: "keyDown", keyCode, modifiers });
      if (!modifiers.length) view.sendInputEvent({ type: "char", keyCode, modifiers });
      view.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    };
    await view.executeJavaScript("[...document.querySelectorAll('.panel-tabs button')].find((b) => b.textContent.includes('자막')).click()");
    const slider = await waitFor(async () => view.executeJavaScript("(() => { const el = document.querySelector('.style-card input[type=range]'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y + r.height / 2), w: Math.round(r.width) }; })()"), "자막 크기 막대", 3000);
    const sizeBefore = await view.executeJavaScript("window.__wnv.project().subtitleStyle.size");
    view.sendInputEvent({ type: "mouseDown", x: slider.x + Math.round(slider.w * 0.3), y: slider.y, button: "left", clickCount: 1 });
    for (let step = 1; step <= 10; step += 1) view.sendInputEvent({ type: "mouseMove", x: slider.x + Math.round(slider.w * (0.3 + step * 0.05)), y: slider.y, button: "left", modifiers: ["leftButtonDown"] });
    view.sendInputEvent({ type: "mouseUp", x: slider.x + Math.round(slider.w * 0.8), y: slider.y, button: "left", clickCount: 1 });
    await waitFor(async () => (await view.executeJavaScript("window.__wnv.project().subtitleStyle.size")) > sizeBefore + 0.01 || null, "막대 끌기", 3000);
    assert.equal(await view.executeJavaScript("document.activeElement.tagName"), "BODY", "막대를 놓으면 초점이 풀린다");
    key("Z", ["control"]);
    await waitFor(async () => (await view.executeJavaScript("window.__wnv.project().subtitleStyle.size")) === sizeBefore || null, "실행 취소 한 번에 끌기 전으로", 3000);
    key("L");
    key("L");
    await waitFor(async () => (await view.executeJavaScript("document.querySelector('.rate-select select')?.value")) === "1.5" || null, "L 두 번 = 1.5배 빨리 보기 표시", 3000);
    // 배속 고르기: 3배로 고르면 <video>도 3배, 멈췄다 다시 재생해도 그대로
    await view.executeJavaScript("(() => { const el = document.querySelector('.rate-select select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, '3'); el.dispatchEvent(new Event('change', { bubbles: true })); })()");
    await waitFor(async () => (await view.executeJavaScript("window.__wnv.player().video.playbackRate === 3")) || null, "배속 3배", 3000);
    await view.executeJavaScript("window.__wnv.player().pause(); window.__wnv.player().seek(0); window.__wnv.player().play()");
    await waitFor(async () => (await view.executeJavaScript("window.__wnv.player().playing && window.__wnv.player().video.playbackRate === 3")) || null, "다시 재생해도 3배", 3000);
    key("K");
    await waitFor(async () => (await view.executeJavaScript("!window.__wnv.player().playing && window.__wnv.player().rate === 1")) || null, "K = 멈추고 1배", 3000);

    const frames = await mcp.tool("get_frames", { times: [0.8] });
    assert.equal(frames.content[1]?.type, "image", "장면 그림을 돌려준다");
    if (shots) fs.writeFileSync(path.join(shots, "3-ai-frame.jpg"), Buffer.from(frames.content[1].data, "base64"));
    await view.executeJavaScript("window.__wnv.player().seek(0.8)");
    await new Promise((resolve) => setTimeout(resolve, 900));
    await shoot("4-edited");

    // 내보내기 (사용자가 부탁했을 때처럼)
    const exported = await mcp.tool("export_video", { wait_seconds: 80 });
    assert.match(exported.text, /영상을 내보냈어요/);
    const output = path.join(videos, "시험 영상 (편집).mp4");
    assert.ok(fs.existsSync(output));
    const probe = spawnSync(ffmpeg(), ["-hide_banner", "-i", output], { encoding: "utf8" }).stderr;
    const duration = Number((probe.match(/Duration: 00:00:(\d+\.\d+)/) || [])[1]);
    const expected = await view.executeJavaScript("window.__wnv.project().clips.reduce((s, c) => s + c.out - c.in, 0)");
    assert.ok(Math.abs(duration - expected) < 0.1, `내보낸 길이 ${duration}, 프로젝트 ${expected}`);
    assert.match(probe, /Audio: aac/);
    // 내보낸 영상에 장표가 그 시각에 들어갔다 (장표 오른쪽 위 바탕색, 캐릭터·글자에 가리지 않는 곳)
    const pixelAt = (time) => {
      const out = spawnSync(ffmpeg(), ["-v", "error", "-ss", String(time), "-i", output, "-frames:v", "1", "-vf", "crop=4:4:588:118,scale=1:1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1"]);
      return [...out.stdout.subarray(0, 3)];
    };
    for (const [time, rgb] of [
      [1.2, [0x12, 0x34, 0x56]],
      [3.6, [0x7a, 0x1f, 0x5c]],
    ]) {
      const got = pixelAt(time);
      assert.ok(rgb.every((value, index) => Math.abs(got[index] - value) < 24), `${time}초 장표 색 ${got}`);
    }

    // 저장하지 않은 편집은 복구 파일로 적어 둔다 (앱이 멈춰도 되살리게)
    const recoveryDir = path.join(userData, "recovery");
    const recoveryText = await waitFor(async () => {
      const name = fs.existsSync(recoveryDir) && fs.readdirSync(recoveryDir).find((item) => item.endsWith(".wnv"));
      return name ? fs.readFileSync(path.join(recoveryDir, name), "utf8") : null;
    }, "복구 파일", 40000);
    assert.equal(JSON.parse(recoveryText).subtitles.length, 2, "복구 파일에 편집이 들어 있다");

    // 저장 → 다시 읽기
    assert.match((await mcp.tool("save_project", {})).text, /저장했어요/);
    // 저장하면 복구 파일을 지운다
    await waitFor(async () => !fs.readdirSync(recoveryDir).some((item) => item.endsWith(".wnv")) || null, "복구 파일 지우기", 5000);
    const projectFile = path.join(videos, "시험 영상.wnv");
    const saved = JSON.parse(fs.readFileSync(projectFile, "utf8"));
    assert.equal(saved.format, "wecut");
    assert.equal(saved.clips.length, 4, "무음 자르기로 3개, 음량을 바꾼 0~1초에서 하나 더 나뉜다");
    assert.equal(saved.subtitles.length, 2);
    assert.equal(saved.overlays.length, 4, "캐릭터·글자·장표 2장");
    assert.equal(saved.media[0].relativePath, "시험 영상.mp4");
    assert.match((await mcp.tool("undo", { steps: 1 })).text, /되돌렸어요/);

    // 음성 인식 (모델이 있을 때만: WECUT_SMOKE_MODEL=<ggml 모델 파일>, WECUT_SMOKE_SPEECH=<말소리 WAV/영상>)
    // 그래픽 카드로 인식하고, 단어장·구간 다시 인식·자막 거르기가 앱에서 끝까지 도는지 본다.
    const modelFile = process.env.WECUT_SMOKE_MODEL;
    const speech = process.env.WECUT_SMOKE_SPEECH;
    if (modelFile && speech) {
      const modelsDir = path.join(userData, "models");
      fs.mkdirSync(modelsDir, { recursive: true });
      const linked = path.join(modelsDir, path.basename(modelFile));
      try {
        fs.linkSync(modelFile, linked);
      } catch {
        fs.copyFileSync(modelFile, linked);
      }
      const speechVideo = path.join(videos, "말소리 영상.mp4");
      const madeSpeech = spawnSync(ffmpeg(), ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30", "-i", speech, "-shortest", "-t", "40", "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", speechVideo]);
      assert.equal(madeSpeech.status, 0, String(madeSpeech.stderr));
      const model = /turbo/.test(modelFile) ? "large-v3-turbo" : "small";
      assert.match((await mcp.tool("open_video", { path: speechVideo })).text, /열었어요/);
      const started = Date.now();
      let result = await mcp.tool("transcribe", { model, vocabulary: "한칸, 헐크, 에임", wait_seconds: 300 });
      assert.match(result.text, /대본을 만들었어요.*단어장 사용/, result.text);
      console.log(`음성 인식 40초 → ${((Date.now() - started) / 1000).toFixed(1)}초`);
      const status = await view.executeJavaScript("window.wnv.stt.status()").catch(() => null);
      if (status?.device) console.log(`인식 장치: ${status.device.gpu ? "그래픽 카드" : "CPU"} ${status.device.name}`);
      const transcriptText = (await mcp.tool("read_transcript", {})).text;
      assert.match(transcriptText, /\[1\]/, transcriptText);
      result = await mcp.tool("transcribe", { from: 10, to: 20, wait_seconds: 120 });
      assert.match(result.text, /다시 인식해 대본의 그 부분을 바꿨어요/, result.text);
      result = await mcp.tool("make_subtitles", {});
      assert.match(result.text, /자막 \d+개를 만들었어요/, result.text);
      const saved2 = await mcp.tool("save_project", {});
      const project2 = JSON.parse(fs.readFileSync(path.join(videos, "말소리 영상.wnv"), "utf8"));
      assert.equal(project2.vocabulary, "한칸, 헐크, 에임", saved2.text);
      console.log(`대본 문장 ${Object.values(project2.transcripts)[0].segments.length}개, 자막 ${project2.subtitles.length}개`);
    }

    assert.equal(BrowserWindow.getAllWindows().length, 1);
    if (failures.length) throw new Error(failures.join("\n"));
    await require("./ai-smoke.cjs")({ appDir, root });
    console.log("smoke ok");
    mcp.stop();
    app.exit(0);
  } catch (error) {
    console.error(error);
    if (failures.length) console.error(failures.join("\n"));
    try {
      await shoot("fail");
    } catch {
      // 찍지 못해도 된다
    }
    mcp?.stop();
    app.exit(1);
  }
})();
