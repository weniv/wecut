// AI 연결(MCP 서버, desktop/mcp): 도구 목록, 켜져 있는 앱(가짜)에 부탁하기, 경로 안전, 저장·내보내기 경로 규칙
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { runCommand } from "../desktop/video/commands.js";
import { BUILTIN_CHARACTERS } from "../desktop/characters/catalog.js";
import { sampleLevels, sampleTranscript, sampleProject } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const { createServer, TOOLS, INSTRUCTIONS } = require("../desktop/mcp/server.cjs");
const { startBridge } = require("../desktop/main/aiBridge.cjs");

const setup = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-mcp-"));
  const userDataDir = path.join(root, "user");
  const videos = path.join(root, "영상");
  fs.mkdirSync(userDataDir);
  fs.mkdirSync(videos);
  fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [videos] }));
  fs.writeFileSync(path.join(videos, "강의.mp4"), "가짜 영상");
  fs.writeFileSync(path.join(videos, "둘째.mov"), "가짜 영상");
  const messages = [];
  const launched = [];
  const server = createServer({ userDataDir, write: (message) => messages.push(message), launch: () => launched.push(1) });
  let id = 0;
  const call = async (name, args = {}) => {
    id += 1;
    await server.handle({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });
    const result = messages.find((message) => message.id === id).result;
    return { text: result.content[0].text, content: result.content, error: !!result.isError };
  };
  const ok = async (name, args) => {
    const result = await call(name, args);
    assert.equal(result.error, false, result.text);
    return result;
  };
  return { root, userDataDir, videos, server, messages, call, ok, launched, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
};

/** 앱 대신 같은 엔진으로 부탁을 처리하는 가짜 앱 */
const fakeApp = (env) => {
  const tabs = new Map();
  const calls = [];
  let nextTab = 1;
  const bridge = startBridge({
    userDataDir: env.userDataDir,
    version: "test",
    handlers: {
      ping: async () => ({ version: "test" }),
      list: async () => [...tabs.entries()].map(([tab, value]) => ({ tab, path: value.path, title: value.title, media: value.media, dirty: value.dirty, active: tab === nextTab - 1 })),
      open: async ({ path: filePath }) => {
        calls.push(`open:${path.basename(filePath)}`);
        const tab = nextTab++;
        const project = { ...sampleProject(), media: [{ ...sampleProject().media[0], path: filePath }] };
        tabs.set(tab, { path: null, title: path.basename(filePath), media: [filePath], dirty: false, state: { project, transcripts: { m1: sampleTranscript() }, levels: { m1: sampleLevels() }, characters: BUILTIN_CHARACTERS } });
        return { tab, title: path.basename(filePath) };
      },
      focus: async ({ tab }) => ({ tab }),
      // 폴더 보기 허락: 시험이 정한 대답(env.answer)대로. 허락하면 앱처럼 settings.json에 더한다
      request_folder_access: async ({ path: target }) => {
        calls.push(`ask:${path.basename(target)}`);
        const folder = fs.existsSync(target) && fs.statSync(target).isDirectory() ? target : path.dirname(target);
        if (env.answer !== "allow") return { folder, status: "denied" };
        const file = path.join(env.userDataDir, "settings.json");
        const settings = JSON.parse(fs.readFileSync(file, "utf8"));
        settings.aiFolders = [...settings.aiFolders, folder];
        fs.writeFileSync(file, JSON.stringify(settings));
        return { folder, status: "added" };
      },
      // 장표: 그리는 대신 받은 장 수만큼 장표 캐릭터를 만든다
      render_slides: async ({ tab, title, slides }) => {
        calls.push(`render_slides:${slides.length}`);
        const value = tabs.get(tab);
        const made = slides.map((_slide, index) => ({ id: `slide-20261011-143005-abcd-${index + 1}`, name: `장표 ${index + 1} · ${title}`, width: 1920, height: 1080, slide: true }));
        value.state = { ...value.state, characters: [...value.state.characters, ...made] };
        return { deck: "20261011-143005-abcd", slides: made.map((item, index) => ({ number: index + 1, id: item.id })) };
      },
      run: async ({ tab, command, args }) => {
        calls.push(`run:${command}`);
        const value = tabs.get(tab);
        if (command === "save") {
          fs.writeFileSync(args.path, "{}");
          value.path = args.path;
          return { text: `프로젝트를 저장했어요: ${args.path}` };
        }
        if (command === "export_video") return { text: `영상을 내보냈어요: ${args.path}` };
        if (command === "add_video") return { text: `붙였어요: ${path.basename(args.path)} (${args.at || "end"})` };
        if (command === "get_frames") return { text: "장면 1장", images: [{ data: "AAAA", mimeType: "image/jpeg" }] };
        const result = runCommand(value.state, command, args);
        if (result.project) {
          value.state = { ...value.state, project: result.project };
          value.dirty = true;
        }
        return { text: result.text };
      },
    },
  });
  return { bridge, calls, tabs };
};

const waitSession = async (userDataDir) => {
  for (let i = 0; i < 100 && !fs.existsSync(path.join(userDataDir, "ai-session.json")); i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
};

test("MCP: 시작·도구 목록·안내", async () => {
  const env = setup();
  try {
    await env.server.handle({ jsonrpc: "2.0", id: 100, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    const init = env.messages.find((message) => message.id === 100).result;
    assert.equal(init.serverInfo.name, "wecut");
    assert.equal(init.instructions, INSTRUCTIONS);
    assert.match(init.instructions, /편집된 결과 영상/);
    await env.server.handle({ jsonrpc: "2.0", id: 101, method: "tools/list" });
    const names = env.messages.find((message) => message.id === 101).result.tools.map((tool) => tool.name);
    assert.deepEqual(names, TOOLS.map((tool) => tool.name));
    for (const name of ["transcribe", "read_transcript", "cut", "remove_silence", "find_stills", "remove_stills", "screen_overview", "set_volume", "make_subtitles", "add_character", "get_frames", "export_video"]) assert.ok(names.includes(name), name);
    assert.equal(new Set(names).size, names.length, "도구 이름이 겹치지 않는다");
  } finally {
    env.cleanup();
  }
});

test("MCP(앱 없음): 목록은 보이고, 열린 프로젝트가 없으면 알려 준다", async () => {
  const env = setup();
  try {
    const list = await env.ok("list_media");
    assert.match(list.text, /강의\.mp4/);
    assert.match(list.text, /앱이 꺼져 있음/);
    assert.match((await env.ok("get_open_projects")).text, /꺼져 있어요/);
    const none = await env.call("read_project");
    assert.equal(none.error, true);
    assert.match(none.text, /열린 프로젝트가 없어요/);
    const chars = await env.ok("list_characters");
    assert.match(chars.text, /라이캣/);
  } finally {
    env.cleanup();
  }
});

test("MCP(앱 켜짐): 영상을 열고, 대본으로 자르고, 무음을 자르고, 캐릭터를 넣는다", async () => {
  const env = setup();
  const app = fakeApp(env);
  try {
    await waitSession(env.userDataDir);
    const opened = await env.ok("open_video", { path: "강의.mp4" });
    assert.match(opened.text, /'강의\.mp4'을\(를\) 열었어요 \(tab:1\)/);
    assert.match(opened.text, /결과 영상 길이/);
    assert.match((await env.ok("read_transcript")).text, /\[3\] .*어, 그러니까/);
    // 여러 영상을 한 번에 이어 붙인다 (맨 앞이면 주어진 차례가 되도록 거꾸로 붙인다)
    assert.equal((await env.ok("add_video", { paths: ["둘째.mov", "강의.mp4"] })).text, "붙였어요: 둘째.mov (end)\n붙였어요: 강의.mp4 (end)");
    assert.equal((await env.ok("add_video", { paths: ["둘째.mov", "강의.mp4"], at: "start" })).text, "붙였어요: 강의.mp4 (start)\n붙였어요: 둘째.mov (start)");
    assert.match((await env.call("add_video", { paths: ["없음.mp4"] })).text, /파일이 없어요/);
    assert.match((await env.ok("cut", { words: [{ segment: 3, text: "어, 그러니까," }] })).text, /잘랐어요/);
    assert.match((await env.ok("remove_silence", { min_silence: 1 })).text, /무음 \d곳/);
    assert.match((await env.ok("add_character", { character: "라이캣", start: 1 })).text, /라이캣/);
    const frames = await env.ok("get_frames", { count: 1 });
    assert.equal(frames.content[1].type, "image");
    assert.match((await env.ok("get_open_projects")).text, /\[지금 보는 탭\] 강의\.mp4 \(tab:1\).*저장하지 않은 편집/);
    // 같은 영상을 다시 열면 그 탭을 쓴다
    assert.match((await env.ok("open_video", { path: path.join(env.videos, "강의.mp4") })).text, /이미 열려 있는/);
    assert.deepEqual(app.calls.filter((item) => item.startsWith("open")), ["open:강의.mp4"]);
    // 앱이 거절한 명령은 AI에게 그대로
    const bad = await env.call("cut", { segments: [99] });
    assert.equal(bad.error, true);
    assert.match(bad.text, /\[99\] 문장이 없어요/);
  } finally {
    app.bridge.stop();
    env.cleanup();
  }
});

test("MCP: 폴더 밖 파일·덮어쓰기는 거절, 저장·내보내기는 원본 옆 새 이름", async () => {
  const env = setup();
  const app = fakeApp(env);
  try {
    await waitSession(env.userDataDir);
    const outside = await env.call("open_video", { path: path.join(os.tmpdir(), "남의 폴더", "a.mp4") });
    assert.equal(outside.error, true);
    assert.match(outside.text, /AI가 볼 수 있는 폴더 밖/);
    const notVideo = await env.call("open_video", { path: "메모.txt" });
    assert.match(notVideo.text, /영상 파일이나 \.wnv/);
    await env.ok("open_video", { path: "강의.mp4" });
    const saved = await env.ok("save_project");
    assert.match(saved.text, /강의\.wnv/);
    assert.ok(fs.existsSync(path.join(env.videos, "강의.wnv")));
    fs.writeFileSync(path.join(env.videos, "강의 (편집).mp4"), "이미 있음");
    const exported = await env.ok("export_video");
    assert.match(exported.text, /강의 \(편집\) \(2\)\.mp4/, "이미 있으면 번호를 붙인다");
    const refused = await env.call("export_video", { path: "강의 (편집).mp4" });
    assert.match(refused.text, /덮어쓰지 않아요/);
    const refusedSave = await env.call("save_project", { path: path.join(os.tmpdir(), "밖.wnv") });
    assert.match(refusedSave.text, /폴더 안에만/);
    // 열쇠가 틀리면 앱이 받지 않는다
    const session = JSON.parse(fs.readFileSync(path.join(env.userDataDir, "ai-session.json"), "utf8"));
    const { callApp } = await import("../desktop/mcp/bridge.mjs");
    await assert.rejects(callApp({ ...session, token: "wrong" }, "list"), /열쇠/);
  } finally {
    app.bridge.stop();
    env.cleanup();
  }
});

test("MCP: 장표를 그려 말에 맞춰 얹고, 원본 옆에 발표 파일을 남긴다", async () => {
  const env = setup();
  const app = fakeApp(env);
  try {
    await waitSession(env.userDataDir);
    await env.ok("open_video", { path: "강의.mp4" });
    const result = await env.ok("add_slides", {
      title: "배포 기능: 소개?",
      css: "h1 { font-size: 96px; }",
      slides: [
        { start: 0, html: "<h1>배포란</h1>" },
        { start: "0:12", html: "<h1>폴더 올리기</h1>" },
      ],
    });
    assert.match(result.text, /장표 2장을 화면 가득/);
    assert.match(result.text, /장표 1 · 배포 기능: 소개\? 0:00\.00–0:12\.00/);
    const deckFile = path.join(env.videos, "배포 기능 소개 장표.html");
    assert.match(result.text, /발표 파일/);
    assert.ok(fs.existsSync(deckFile), "파일 이름에 못 쓰는 글자는 빼고 원본 옆에 저장");
    assert.equal((fs.readFileSync(deckFile, "utf8").match(/<iframe /g) || []).length, 2);
    assert.ok(app.calls.includes("render_slides:2") && app.calls.includes("run:add_slides"));
    // 한 번 더 넣으면 발표 파일은 새 이름으로 (덮어쓰지 않는다)
    await env.ok("add_slides", { title: "배포 기능: 소개?", slides: [{ start: 20, html: "<p>끝</p>" }] });
    assert.ok(fs.existsSync(path.join(env.videos, "배포 기능 소개 장표 (2).html")));
    const bad = await env.call("add_slides", { slides: [{ html: "<p>x</p>" }] });
    assert.equal(bad.error, true);
    assert.match(bad.text, /start/);
    assert.doesNotMatch((await env.ok("list_characters")).text, /장표/);
  } finally {
    app.bridge.stop();
    env.cleanup();
  }
});

test("MCP: 폴더 밖 영상은 오류에 허락 받는 법을 알려 주고, request_folder_access로 사용자가 허락하면 다룬다", async () => {
  const env = setup();
  const app = fakeApp(env);
  const other = path.join(env.root, "다른 폴더");
  fs.mkdirSync(other);
  const clip = path.join(other, "게임.mp4");
  fs.writeFileSync(clip, "가짜 영상");
  try {
    await waitSession(env.userDataDir);
    const outside = await env.call("open_video", { path: clip });
    assert.equal(outside.error, true);
    assert.match(outside.text, /request_folder_access/);
    assert.match(outside.text, /AI가 볼 영상 폴더/);
    // 거절하면 더하지 않는다
    env.answer = "deny";
    assert.match((await env.ok("request_folder_access", { path: clip, reason: "게임 영상 편집" })).text, /거절/);
    assert.equal((await env.call("open_video", { path: clip })).error, true);
    // 허락하면 그 파일의 폴더를 더하고 바로 열 수 있다
    env.answer = "allow";
    assert.match((await env.ok("request_folder_access", { path: clip })).text, /허락했어요.*다른 폴더/);
    await env.ok("open_video", { path: clip });
    // 이미 볼 수 있으면 묻지 않는다
    const asked = app.calls.filter((item) => item.startsWith("ask:")).length;
    assert.match((await env.ok("request_folder_access", { path: other })).text, /이미 볼 수 있는/);
    assert.equal(app.calls.filter((item) => item.startsWith("ask:")).length, asked);
    assert.match((await env.call("request_folder_access", { path: "상대경로" })).text, /절대 경로/);
  } finally {
    app.bridge.stop();
    env.cleanup();
  }
});

test("도구 설명: 같은 원본이 여러 곳에 보일 때의 답 형식과 함께 바뀌는 규칙을 AI에게 알린다", () => {
  const describe = (name) => TOOLS.find((tool) => tool.name === name).description;
  assert.match(describe("read_transcript"), /자리마다/);
  assert.match(describe("list_subtitles"), /자리마다/);
  assert.match(describe("edit_subtitles"), /하나만 주면/);
  assert.match(describe("update_overlay"), /하나만 주면/);
  assert.match(INSTRUCTIONS, /복제하거나\(insert_clips\).*함께 바뀌고/);
});

test("MCP: 묻지 않고 쓰는 읽기 도구는 열리지 않은 영상을 대신 열지 않는다", async () => {
  const env = setup();
  const app = fakeApp(env);
  try {
    await waitSession(env.userDataDir);
    const file = path.join(env.videos, "강의.mp4");
    for (const name of ["read_project", "list_subtitles", "find_silences", "get_frames", "read_transcript"]) {
      const result = await env.call(name, { project: file });
      assert.equal(result.error, true, name);
      assert.match(result.text, /open_video로 먼저 열어 주세요/);
    }
    assert.deepEqual(app.calls, []);
    // 열고 나면 읽을 수 있다
    await env.ok("open_video", { path: file });
    assert.match((await env.ok("read_project", { project: file })).text, /결과 영상 길이/);
    // 읽기 표시가 붙은 도구가 편집 화면에 부탁할 때는 모두 열린 탭만 대상으로 한다
    const { READ_ONLY_RUN } = await import("../desktop/mcp/tools.mjs");
    const viaRun = new Set(["read_project", "transcribe", "read_transcript", "find_silences", "find_stills", "screen_overview", "find_scenes", "audio_levels", "get_frames", "list_subtitles", "export_status"]);
    for (const tool of TOOLS.filter((item) => item.annotations?.readOnlyHint && viaRun.has(item.name))) {
      if (tool.name !== "transcribe") assert.ok(READ_ONLY_RUN.has(tool.name), tool.name);
    }
  } finally {
    app.bridge.stop();
    env.cleanup();
  }
});
