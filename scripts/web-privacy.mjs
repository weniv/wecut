// 웹판 개인 정보 점검 (npm run web:privacy, 먼저 npm run web:build): 영상·소리·대본·파일 이름이 어떤 서버로도 가지 않는지,
// 그러면서도 브라우저 안에서 편집·내보내기가 제대로 되는지 Chromium·Firefox·WebKit에서 끝까지 해 본다.
//
// 1. 정적 서버(web/server)를 띄우고, 브라우저에는 실제 배포처럼 https://wecut.test 로 보이게 한다(Playwright route로 이어 줌).
//    그래야 애널리틱스 페이지뷰도 실제처럼 나간다 (localhost에서는 보내지 않는다). 애널리틱스는 가짜로 답한다.
// 2. 모든 네트워크 요청(페이지·iframe·일꾼)을 적는다.
// 3. 시험 영상(번쩍임과 삐 소리가 같은 순간, B 장면, 44.1kHz AAC + 회전 정보와 편집 목록이 있는 세로 MOV)을 Ctrl+O로 열고
//    컷 여러 군데 → 무음 자르기 → 자막 → 캐릭터 → 글자 → 소리 고르게 → Ctrl+E 내보내기 → 내려받기 → 프로젝트 저장(내려받기).
// 4. 단언: 우리 사이트로 가는 요청은 정적 GET뿐(/api 없음), 바깥은 애널리틱스 POST(본문 {url: origin+pathname}뿐)와
//    (음성 인식을 하면) 모델 받는 GET뿐. 어떤 요청에도 본문(애널리틱스 빼고)·파일 이름·자막 글이 없다.
//    내려받은 MP4: 길이·장면 수가 프로젝트와 같고, 번쩍임과 삐 소리가 한 장면 안, 자막·캐릭터가 보이고, 소리 크기가 -14 LUFS 근처.
// 5. WebKit(Windows의 Playwright 판)은 WebCodecs·WebAudio가 없다: 열기·편집·프로젝트 저장이 되고, 내보내기는 "PC 설치형" 안내가 나오며
//    그때도 아무것도 올라가지 않는지 본다. (실제 Safari 26 이상은 WebCodecs가 있다)
//
// 환경 변수: WEB_PRIVACY_PORT(기본 5536), WEB_PRIVACY_BROWSERS=chromium,firefox,webkit(,msedge: 설치된 Edge),
//   기본은 chromium,firefox,webkit,msedge? (?는 없으면 건너뜀). WEB_PRIVACY_STT=1(음성 인식까지, 모델을 받는다), WEB_PRIVACY_KEEP=1(시험 영상·결과를 남긴다)
//   WEB_PRIVACY_BASE=https://wecut.weniv.co.kr: 로컬 정적 서버 대신 배포한 사이트로 같은 점검을 한다 (애널리틱스는 그때도 가짜로 답해 통계에 남지 않는다)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium, firefox, webkit } from "playwright";
import { groupRuns, snapToFrames } from "../desktop/video/exportPlan.js";

const require = createRequire(import.meta.url);
const media = require("../desktop/main/media.cjs");
const root = fileURLToPath(new URL("..", import.meta.url));
const port = Number(process.env.WEB_PRIVACY_PORT) || 5536;
// 설치된 Edge가 있으면 함께 (Windows의 그래픽 카드 디코더는 Playwright Chromium과 달라, 소리 시간 문제를 여기서만 볼 수 있었다)
const browsers = (process.env.WEB_PRIVACY_BROWSERS || "chromium,firefox,webkit,msedge?").split(",");
const withStt = process.env.WEB_PRIVACY_STT === "1";
const BASE = (process.env.WEB_PRIVACY_BASE || "").replace(/\/+$/, "");
const ORIGIN = BASE || "https://wecut.test";
const ANALYTICS = "https://dev.wenivops.co.kr/api/weniv_analytics/collect/pageview";
const MODEL_HOST = /^https:\/\/([a-z0-9-]+\.)*(huggingface\.co|hf\.co)\//;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

if (!BASE && !fs.existsSync(path.join(root, "dist-web/index.html"))) throw new Error("먼저 npm run web:build 하세요.");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "wecut-privacy-"));

// ── 시험 영상 ──
const PERIOD = 0.7;
const OFFSET = 0.1;
const SECRET_NAME = "비밀 강의 녹화 7Q2.mp4";
const SECRET_PORTRAIT = "비밀 세로 영상 7Q2.mov";
const SECRET_SUBTITLE = "비밀자막문장XYZ";
const SECRET_TEXT = "비밀제목QWE";
const makeFlashSource = async (file, { rate = 30, duration = 12, size = "320x180", rotate = null } = {}) => {
  const video = `color=c=black:s=${size}:r=${rate},format=gray,geq=lum='if(lt(mod(T-${OFFSET}\\,${PERIOD})\\,${1 / rate - 1e-4})\\,235\\,16)',drawbox=x=iw*3/4:y=0:w=iw/4:h=ih/3:color=white:t=fill`;
  const audio = `aevalsrc='if(lt(mod(t-${OFFSET}\\,${PERIOD})\\,0.15)\\,0.8*sin(2*PI*1000*t)\\,0)':s=44100`;
  const plain = rotate ? `${file}.plain.mp4` : file;
  const made = await media.run(["-v", "error", "-y", "-f", "lavfi", "-i", video, "-f", "lavfi", "-i", audio, "-t", String(duration), "-c:v", "libx264", "-preset", "fast", "-bf", "2", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k", plain]);
  assert.equal(made.code, 0, made.stderr);
  if (rotate) {
    // 앞 1.3초를 편집 목록(elst)으로 건너뛰게 묶는다 (맥 화면 기록처럼 앞 표본의 보이는 시간이 음수: Chromium AudioDecoder가 늦어지던 경우)
    const rotated = await media.run(["-v", "error", "-y", "-ss", "1.3", "-display_rotation", String(rotate), "-i", plain, "-c", "copy", file]);
    assert.equal(rotated.code, 0, rotated.stderr);
    fs.rmSync(plain);
  }
};
const source = path.join(work, SECRET_NAME);
const portrait = path.join(work, SECRET_PORTRAIT);
await makeFlashSource(source);
await makeFlashSource(portrait, { duration: 6, rotate: 90 });

// ── 결과 확인 (ffmpeg) ──
const grayFrames = async (file, w, h, crop = null) => {
  const vf = `${crop ? `crop=${crop},` : ""}scale=${w}:${h},format=gray`;
  const { stdout } = await media.run(["-v", "error", "-i", file, "-an", "-vf", vf, "-f", "rawvideo", "-"]);
  const size = w * h;
  const frames = [];
  for (let i = 0; i + size <= stdout.length; i += size) frames.push(stdout.subarray(i, i + size));
  return frames;
};
const flashTimes = async (file, fps) => {
  const frames = await grayFrames(file, 8, 8);
  const times = [];
  let bright = false;
  frames.forEach((frame, index) => {
    const mean = frame.reduce((sum, value) => sum + value, 0) / frame.length;
    const now = mean > 120;
    if (now && !bright) times.push(index / fps);
    bright = now;
  });
  return { times, count: frames.length };
};
const beepTimes = async (file) => {
  const { stdout } = await media.run(["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"]);
  const samples = new Float32Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 4));
  const times = [];
  let last = -Infinity; // -1이면 0.1초 안에 시작하는 첫 삐를 놓친다
  for (let i = 0; i < samples.length; i += 1) {
    if (Math.abs(samples[i]) > 0.05) {
      if (i - last > 48000 * 0.1) times.push(i / 48000);
      last = i;
    }
  }
  return times;
};
const audioLength = async (file) => {
  const { stdout } = await media.run(["-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", "-"]);
  return stdout.length / 4 / 48000;
};
const loudnessOf = async (file) => {
  const { stderr } = await media.run(["-hide_banner", "-i", file, "-vn", "-af", "ebur128=peak=sample", "-f", "null", "-"]);
  const integrated = Number((stderr.match(/I:\s+(-?[\d.]+) LUFS/g) || []).pop()?.match(/-?[\d.]+/)[0]);
  const peak = Number((stderr.match(/Peak:\s+(-?[\d.]+) dBFS/g) || []).pop()?.match(/-?[\d.]+/)[0]);
  return { integrated, peak };
};
const framesOf = (project) => {
  const snapped = snapToFrames(project);
  const fps = snapped.output.fps;
  let frames = 0;
  for (const run of groupRuns(snapped.clips)) {
    const S = run[0].in;
    for (const clip of run) frames += Math.max(0, Math.round((clip.out - S) * fps) - Math.round((clip.in - S) * fps));
  }
  return frames;
};

/** 내려받은 영상이 프로젝트와 맞는지 */
const checkExport = async (label, file, project, { subtitleAt = null, characterAt = null, normalize = false, reference = null } = {}) => {
  const info = await media.probe(file);
  const { fps, width, height } = project.output;
  const frames = framesOf(project);
  const { times: flashes, count } = await flashTimes(file, fps);
  assert.equal(count, frames, `${label}: 장면 수 ${count} = 프로젝트 ${frames}`);
  const beeps = await beepTimes(file);
  const audioSeconds = await audioLength(file);
  assert.ok(Math.abs(info.duration - frames / fps) < 0.06, `${label}: 길이 ${info.duration} = ${frames / fps} (소리 ${audioSeconds.toFixed(3)}초, 첫 삐 ${beeps[0]?.toFixed(3)}초, 첫 번쩍임 ${flashes[0]?.toFixed(3)}초)`);
  assert.deepEqual([info.width, info.height], [width, height], `${label}: 크기`);
  assert.ok(info.hasAudio, `${label}: 소리`);
  assert.ok(flashes.length >= 4, `${label}: 번쩍임 ${flashes.length}개`);
  let worst = 0;
  for (const flash of flashes) worst = Math.max(worst, Math.min(...beeps.map((beep) => Math.abs(beep - flash))));
  assert.ok(worst <= 0.5 / fps + 0.012, `${label}: 소리와 화면 차이 최대 ${(worst * 1000).toFixed(1)}ms (반 장면 + 12ms까지, 한 장면 ${(1000 / fps).toFixed(1)}ms; 삐 ${beeps.length}개 첫 ${beeps[0]?.toFixed(3)}초, 번쩍임 첫 ${flashes[0]?.toFixed(3)}초, 소리 ${audioSeconds.toFixed(3)}초, ${info.audioCodec})`);
  const result = { frames, duration: info.duration, videoCodec: info.videoCodec, audioCodec: info.audioCodec, syncMs: Math.round(worst * 1000), flashes: flashes.length };
  if (subtitleAt !== null) {
    // 자막 자리(아래 가운데)에 흰 글자
    const band = await grayFrames(file, 160, 30, `iw*0.8:ih*0.2:iw*0.1:ih*0.75`);
    const at = band[Math.min(band.length - 1, Math.round(subtitleAt * fps))];
    const white = at.filter((value) => value > 150).length;
    assert.ok(white > 60, `${label}: 자막 글자 점 ${white}`);
    const after = band[Math.min(band.length - 1, Math.round((subtitleAt + 2.2) * fps))];
    assert.ok(after.filter((value) => value > 150).length < white / 4, `${label}: 자막이 끝난 뒤에는 없다`);
    result.subtitlePixels = white;
  }
  if (characterAt !== null) {
    const corner = await grayFrames(file, 16, 16, `iw*0.3:ih*0.4:iw*0.7:ih*0.55`);
    const at = corner[Math.min(corner.length - 1, Math.round(characterAt * fps))];
    const lit = at.filter((value) => value > 60).length;
    assert.ok(lit > 30, `${label}: 캐릭터 점 ${lit}`);
  }
  if (reference) {
    // 화면 방향: ffmpeg가 회전 정보대로 돌려 푼 원본과 같은 자리에 흰 상자가 있다
    const ours = (await grayFrames(file, 9, 16))[Math.round(0.4 * fps)];
    const theirs = (await grayFrames(reference, 9, 16))[Math.round(0.4 * fps)];
    let diff = 0;
    for (let i = 0; i < ours.length; i += 1) diff += Math.abs(ours[i] - theirs[i]);
    diff /= ours.length;
    assert.ok(diff < 12, `${label}: 화면 방향이 원본(ffmpeg가 돌린 것)과 달라요 (차이 ${diff.toFixed(1)})`);
    result.orientationDiff = Math.round(diff * 10) / 10;
  }
  if (normalize) {
    const loud = await loudnessOf(file);
    assert.ok(Math.abs(loud.integrated - -14) <= 1.5, `${label}: 소리 크기 ${loud.integrated} LUFS (목표 -14)`);
    assert.ok(loud.peak <= -1.0, `${label}: 가장 큰 소리 ${loud.peak} dBFS`);
    result.loudness = loud;
  }
  return result;
};

// ── 서버 ──
const server = BASE ? null : spawn(process.execPath, [path.join(root, "web/server/server.mjs")], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1" }, stdio: ["ignore", "pipe", "pipe"] });
let serverLog = "";
server?.stdout.on("data", (chunk) => (serverLog += chunk));
server?.stderr.on("data", (chunk) => (serverLog += chunk));
const local = BASE || `http://127.0.0.1:${port}`;

const editorFrames = async (page) => {
  const out = [];
  for (const frame of page.frames()) if (await frame.evaluate(() => !!window.__wnv?.project?.()).catch(() => false)) out.push(frame);
  return out;
};
const waitEditor = async (page, count) => {
  for (let i = 0; i < 600; i += 1) {
    const frames = await editorFrames(page);
    if (frames.length >= count) return frames.at(-1);
    await sleep(200);
  }
  throw new Error("편집 화면이 뜨지 않았어요.");
};

const summary = [];
let failed = false;
try {
  for (let i = 0; i < 100; i += 1) {
    if (await fetch(`${local}/`).then((response) => response.ok, () => false)) break;
    await sleep(100);
  }
  for (const wanted of browsers) {
    const optional = wanted.endsWith("?");
    const name = wanted.replace(/\?$/, "");
    // msedge: 설치된 Edge (그래픽 카드 디코더·인코더를 쓴다. Playwright의 Chromium과 디코더가 다르다)
    let browser;
    try {
      browser = name === "msedge" ? await chromium.launch({ channel: "msedge" }) : await { chromium, firefox, webkit }[name].launch();
    } catch (error) {
      if (!optional) throw error;
      console.log(`SKIP ${name}: 설치되어 있지 않아요`);
      continue;
    }
    const requests = [];
    const violations = [];
    try {
      const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
      context.on("request", (request) => {
        let body = null;
        try {
          body = request.postDataBuffer();
        } catch {
          body = null;
        }
        requests.push({ url: request.url(), method: request.method(), body, type: request.resourceType() });
      });
      // 우리 사이트: 정적 서버로 이어 준다 (WEB_PRIVACY_BASE면 배포한 사이트에 그대로 간다)
      if (!BASE) await context.route(`${ORIGIN}/**`, async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        // 그림 여러 장을 한꺼번에 받을 때 로컬 서버와의 연결이 가끔 끊긴다(ECONNRESET). 다시 받고, 그래도 안 되면 요청만 실패시킨다
        for (let attempt = 0; ; attempt += 1) {
          try {
            const response = await route.fetch({ url: `${local}${url.pathname}${url.search}` });
            await route.fulfill({ response });
            return;
          } catch (error) {
            if (attempt >= 2) {
              await route.abort().catch(() => {});
              return;
            }
            await sleep(100);
          }
        }
      });
      // 애널리틱스: 가짜로 답한다 (CORS 허락)
      const cors = { "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Headers": "Content-Type, Session-Id", "Access-Control-Allow-Methods": "POST, OPTIONS", "Cross-Origin-Resource-Policy": "cross-origin" };
      await context.route("https://dev.wenivops.co.kr/**", (route) => route.fulfill({ status: 200, headers: { ...cors, "Content-Type": "application/json" }, body: JSON.stringify({ session_id: "privacy-test" }) }));
      // 모델 받는 곳: 음성 인식을 할 때만 실제로
      await context.route(MODEL_HOST, (route) => (withStt ? route.continue() : route.abort()));
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
        else if (message.text().startsWith("[wnv export audio]")) console.log(`  ${name} ${message.text()}`);
      });
      await page.addInitScript(() => {
        window.__wnvExportDebug = true;
        window.showOpenFilePicker = undefined;
        window.showSaveFilePicker = undefined;
      });
      await page.goto(`${ORIGIN}/`);
      await page.waitForSelector("iframe");
      await sleep(800);
      const support = await page.evaluate(() => ({ webcodecs: typeof VideoEncoder !== "undefined" && typeof AudioDecoder !== "undefined", isolated: crossOriginIsolated }));

      // 프로젝트 저장 (내려받기): 자막 글은 내 컴퓨터의 프로젝트 파일에만 있다
      const saveProject = async (target) => {
        await target.evaluate(() => document.body.focus());
        const projectDownload = page.waitForEvent("download", { timeout: 30000 });
        await page.keyboard.press("Control+s");
        const projectFile = path.join(work, `${name}.wnv`);
        await (await projectDownload).saveAs(projectFile);
        const saved = JSON.parse(fs.readFileSync(projectFile, "utf8"));
        assert.equal(saved.format, "wecut");
        assert.ok(saved.subtitles.some((cue) => cue.text === SECRET_SUBTITLE), "자막은 프로젝트 파일(내 컴퓨터)에만");
      };

      // 열기
      let chooser = page.waitForEvent("filechooser");
      await page.keyboard.press("Control+o");
      await (await chooser).setFiles(source);
      const frame = await waitEditor(page, 1);
      const run = (command, args = {}) => frame.evaluate(([c, a]) => window.__wnvRun(c, a), [command, args]);
      const project = () => frame.evaluate(() => window.__wnv.project());
      // 캐릭터 그림(/characters/*.png)을 다 받은 뒤에야 캐릭터 목록이 생긴다. 배포한 사이트(WEB_PRIVACY_BASE)는 받는 데 시간이 걸려 기다린다
      const addCharacter = async (args) => {
        for (let i = 0; ; i += 1) {
          const added = await run("add_character", args);
          if (!added.error || i >= 150 || !/캐릭터가 없어요/.test(added.error.message || "")) {
            assert.ok(!added.error, JSON.stringify(added));
            return added;
          }
          await sleep(200);
        }
      };
      assert.deepEqual((await project()).output, { width: 320, height: 180, fps: 30 });

      if (support.webcodecs) {
        await frame.waitForFunction(() => Object.keys(window.__wnv.levels()).length > 0 && Object.values(window.__wnv.levels())[0].length > 0, null, { timeout: 60000 });
        // 컷 여러 군데 (번쩍임은 건드리지 않게, 결과 영상 시간으로 뒤에서부터)
        const ranges = [];
        for (let k = 0; OFFSET + (k + 1) * PERIOD < 12; k += 1) {
          const start = OFFSET + k * PERIOD + 0.137 + (k % 5) * 0.031;
          ranges.push({ start, end: start + 0.07 + (k % 7) * 0.043 });
        }
        for (const range of ranges.reverse()) assert.ok(!(await run("cut", { ranges: [range] })).error);
        const silence = await run("remove_silence", { min_silence: 0.3, padding: 0.1 });
        assert.match(silence.result?.text || "", /무음 \d+곳/, JSON.stringify(silence));
        if (withStt) {
          const stt = await run("transcribe", { model: "small", wait_seconds: 90 });
          assert.ok(!stt.error, JSON.stringify(stt));
        }
        assert.ok(!(await run("add_subtitles", { items: [{ start: 0.5, end: 2.5, text: SECRET_SUBTITLE }] })).error);
        assert.ok(!(await addCharacter({ character: "라이캣", start: 0, duration: 3, animation: "none" })).error);
        assert.ok(!(await run("add_text", { text: SECRET_TEXT, start: 0, end: 2, position: "top" })).error);
        assert.ok(!(await run("set_loudness", { normalize: true })).error);
        const edited = await project();
        assert.ok(edited.clips.length > 10, `클립 ${edited.clips.length}개`);

        // 내보내기 (Ctrl+E → 창 → 내려받기)
        const exportVia = async (target, label, options) => {
          await target.evaluate(() => document.body.focus());
          await page.keyboard.press("Control+e");
          await target.locator(".dialog button.primary").waitFor();
          const download = page.waitForEvent("download", { timeout: 300000 });
          const started = Date.now();
          await target.locator(".dialog button.primary").click();
          const saved = path.join(work, `${name}-${label}.mp4`);
          await (await download).saveAs(saved);
          const seconds = (Date.now() - started) / 1000;
          await target.locator(".dialog .icon-button").first().click().catch(() => {});
          const result = await checkExport(`${name} ${label}`, saved, await target.evaluate(() => window.__wnv.project()), options);
          return { ...result, seconds: Math.round(seconds * 10) / 10 };
        };
        const main = await exportVia(frame, "cuts", { subtitleAt: 1.5, characterAt: 1.0, normalize: true });
        await saveProject(frame);

        // 세로 휴대폰 영상 (회전 정보) — 새 탭
        chooser = page.waitForEvent("filechooser");
        await page.keyboard.press("Control+o");
        await (await chooser).setFiles(portrait);
        const second = await waitEditor(page, 2);
        await second.waitForFunction(() => Object.values(window.__wnv.levels())[0]?.length > 0, null, { timeout: 60000 });
        assert.deepEqual((await second.evaluate(() => window.__wnv.project())).output, { width: 180, height: 320, fps: 30 });
        const rotated = await exportVia(second, "portrait", { reference: portrait });
        // 화면 돌리기: 회전 정보가 있는 영상을 90° 더 돌리면 ffmpeg로 그만큼 돌린 것과 같은 방향의 가로 영상이 된다
        const turnedReference = path.join(work, `${name}-turned-reference.mp4`);
        const made = await media.run(["-v", "error", "-y", "-i", portrait, "-vf", "transpose=clock", "-an", turnedReference]);
        assert.equal(made.code, 0, made.stderr);
        const turn = await second.evaluate(() => window.__wnvRun("rotate_video", {}));
        assert.ok(!turn.error, turn.error);
        assert.deepEqual((await second.evaluate(() => window.__wnv.project())).output, { width: 320, height: 180, fps: 30 });
        const turned = await exportVia(second, "turned", { reference: turnedReference });
        summary.push({ browser: name, export: main, portrait: rotated, turned });
      } else {
        // 웹코덱이 없는 브라우저: 편집은 되고, 내보내기는 안내
        await run("cut", { ranges: [{ start: 1, end: 2 }] });
        assert.ok(!(await run("add_subtitles", { items: [{ start: 0.5, end: 2.5, text: SECRET_SUBTITLE }] })).error);
        assert.ok(!(await addCharacter({ character: "라이캣", start: 0, duration: 3 })).error);
        await frame.evaluate(() => document.body.focus());
        await page.keyboard.press("Control+e");
        await frame.locator(".dialog button.primary").waitFor();
        await frame.locator(".dialog button.primary").click();
        await frame.locator(".dialog .panel-error").waitFor({ timeout: 30000 });
        const message = await frame.locator(".dialog .panel-error").innerText();
        assert.match(message, /PC 설치형/);
        await frame.locator(".dialog .icon-button").first().click().catch(() => {});
        await saveProject(frame);
        summary.push({ browser: name, export: `안내: ${message.slice(0, 60)}…` });
      }

      await sleep(500);

      // ── 단언: 네트워크 ──
      const secrets = [SECRET_NAME, SECRET_PORTRAIT, SECRET_SUBTITLE, SECRET_TEXT, "비밀"].flatMap((text) => [text, encodeURIComponent(text), encodeURI(text)]);
      let analytics = 0;
      let staticCount = 0;
      let models = 0;
      for (const request of requests) {
        const { url, method, body } = request;
        if (url.startsWith("blob:") || url.startsWith("data:") || url.startsWith("about:")) continue;
        for (const secret of secrets) if (url.includes(secret)) violations.push(`주소에 비밀이 있어요: ${method} ${url}`);
        if (body?.length) for (const secret of secrets.slice(0, 8)) if (body.includes(Buffer.from(secret))) violations.push(`본문에 비밀이 있어요: ${method} ${url}`);
        if (url.startsWith(`${ORIGIN}/`)) {
          const pathname = new URL(url).pathname;
          if (!["GET", "HEAD"].includes(method)) violations.push(`우리 사이트에 ${method}: ${url}`);
          if (body?.length) violations.push(`우리 사이트에 본문 ${body.length}바이트: ${url}`);
          if (!/^\/(|index\.html|doc\.html|assets\/[\w.-]+|app-fonts\/[\w.-]+|characters\/[\w.-]+\.png|favicon\.ico)$/.test(pathname)) violations.push(`정적 파일이 아닌 주소: ${method} ${url}`);
          staticCount += 1;
        } else if (url === ANALYTICS) {
          if (method === "OPTIONS") continue;
          analytics += 1;
          if (method !== "POST") violations.push(`애널리틱스 ${method}`);
          const text = body ? body.toString("utf8") : "";
          let parsed = null;
          try {
            parsed = JSON.parse(text);
          } catch {
            violations.push(`애널리틱스 본문이 JSON이 아니에요: ${text.slice(0, 80)}`);
          }
          if (parsed && JSON.stringify(parsed) !== JSON.stringify({ url: `${ORIGIN}/` })) violations.push(`애널리틱스 본문: ${text}`);
        } else if (MODEL_HOST.test(url)) {
          models += 1;
          if (method !== "GET" && method !== "HEAD") violations.push(`모델 받는 곳에 ${method}: ${url}`);
          if (body?.length) violations.push(`모델 받는 곳에 본문: ${url}`);
        } else violations.push(`알 수 없는 곳: ${method} ${url}`);
      }
      assert.ok(analytics <= 1, `애널리틱스 ${analytics}번`);
      assert.deepEqual(violations, [], `${name}: 개인 정보 위반`);
      const relevantErrors = errors.filter((text) => !/Failed to load resource.*(huggingface|hf\.co)/.test(text));
      assert.deepEqual(relevantErrors, [], `${name}: 브라우저 오류`);
      const entry = summary.find((item) => item.browser === name);
      Object.assign(entry, { requests: requests.length, static: staticCount, analytics, models, isolated: support.isolated, webcodecs: support.webcodecs });
      console.log(`PASS ${name}: ${JSON.stringify(entry)}`);
    } finally {
      await browser.close();
    }
  }
} catch (error) {
  failed = true;
  console.error(error);
  if (serverLog.trim()) console.error(serverLog.slice(-2000));
} finally {
  server?.kill();
  await sleep(300);
  if (process.env.WEB_PRIVACY_KEEP) console.log(`결과를 남겼어요: ${work}`);
  else fs.rmSync(work, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
}
process.exitCode = failed ? 1 : 0;
