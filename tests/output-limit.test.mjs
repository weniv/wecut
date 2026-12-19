// 도구 결과 글의 상한(24,000자): Claude Code는 기본 25,000토큰을 넘는 결과를 통째로 버린다.
// 긴 대본·자막은 줄 경계에서 자르고 이어 읽을 from을 알려 주고, 나머지 도구는 MCP 서버가 한 번 더 자른다.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { runCommand, TEXT_LIMIT } from "../desktop/video/commands.js";
import { BUILTIN_CHARACTERS } from "../desktop/characters/catalog.js";
import { project60 } from "./helpers.mjs";

const require = createRequire(import.meta.url);
const server = require("../desktop/mcp/server.cjs");

// 2시간 강의: 3초마다 한 문장
const DURATION = 7200;
const longTranscript = () => ({
  media: "m1",
  language: "ko",
  segments: Array.from({ length: DURATION / 3 }, (_, index) => {
    const start = index * 3;
    const words = ["오늘은", "영상", "편집에서", "무음을", "자르는", "방법을", `${index + 1}번째로`, "알아봅니다."];
    return {
      id: index + 1,
      start,
      end: start + 2.8,
      text: words.join(" "),
      words: words.map((w, n) => ({ w, s: start + n * 0.35, e: start + n * 0.35 + 0.3, p: 0.99 })),
    };
  }),
});

const state = (extra = {}) => ({ project: project60({ duration: DURATION }), transcripts: { m1: longTranscript() }, levels: {}, characters: BUILTIN_CHARACTERS, title: "긴 강의", dirty: false, ...extra });

/** 이어 읽기 안내를 따라 끝까지 읽고, 본 번호들을 모은다 */
const readAll = (current, tool) => {
  const seen = new Set();
  let args = {};
  for (let page = 0; page < 50; page += 1) {
    const { text } = runCommand(current, tool, args);
    assert.ok(text.length <= TEXT_LIMIT, `${tool} ${page + 1}쪽: ${text.length}자`);
    for (const match of text.matchAll(/^\[(\d+)\] \d/gm)) seen.add(Number(match[1]));
    const next = /이어 읽으려면 \w+\(\{ from: "([^"]+)"/.exec(text);
    if (!next) return { seen, pages: page + 1 };
    args = { from: next[1] };
  }
  throw new Error("끝나지 않아요");
};

test("대본 읽기: 길면 24,000자 안에서 줄 단위로 자르고, from으로 이어 읽어 모든 문장을 본다", () => {
  const current = state();
  const first = runCommand(current, "read_transcript", {}).text;
  assert.ok(first.length <= TEXT_LIMIT);
  assert.match(first, /^대본: 문장 2400개/);
  assert.match(first, /이어 읽으려면 read_transcript\(\{ from: "\d+:\d\d/);
  // 줄 가운데에서 자르지 않는다: 안내 줄 앞은 온전한 문장 줄
  const lines = first.split("\n");
  assert.match(lines.at(-2), /^\[\d+\] [\d:.]+–[\d:.]+ {2}오늘은 .* 알아봅니다\.$/);
  const { seen, pages } = readAll(current, "read_transcript");
  assert.ok(pages > 1);
  assert.equal(seen.size, 2400, "빠진 문장이 없다");
  // 짧은 범위는 그대로
  assert.doesNotMatch(runCommand(current, "read_transcript", { from: "10:00", to: "12:00" }).text, /이어 읽으려면/);
});

test("대본 읽기: to를 주었으면 이어 읽기 안내에도 to를 남긴다", () => {
  const text = runCommand(state(), "read_transcript", { to: "1:30:00" }).text;
  assert.match(text, /read_transcript\(\{ from: "[^"]+", to: "1:30:00" \}\)/);
});

test("자막 보기: 길면 줄 단위로 자르고, from으로 이어 읽어 모든 자막을 본다", () => {
  let current = state();
  const items = Array.from({ length: 2400 }, (_, index) => ({ start: index * 3, end: index * 3 + 2.5, text: `${index + 1}번째 자막 — 무음을 자르는 방법을 알아봅니다` }));
  current = { ...current, project: runCommand(current, "add_subtitles", { items }).project };
  const first = runCommand(current, "list_subtitles", {}).text;
  assert.ok(first.length <= TEXT_LIMIT);
  assert.match(first, /이어 읽으려면 list_subtitles\(\{ from: /);
  const { seen } = readAll(current, "list_subtitles");
  assert.equal(seen.size, 2400, "빠진 자막이 없다");
});

test("MCP 서버: 어느 도구든 24,000자를 넘으면 줄 경계에서 자르고 좁히는 법을 알린다", () => {
  assert.equal(server.TEXT_LIMIT, TEXT_LIMIT, "명령과 서버의 상한이 같다");
  assert.equal(server.capText("read_project", "짧은 결과"), "짧은 결과");
  const long = Array.from({ length: 3000 }, (_, index) => `- 폴더/영상 ${index + 1}번.mp4 12.3MB`).join("\n");
  const media = server.capText("list_media", long);
  assert.ok(media.length <= TEXT_LIMIT);
  const lines = media.split("\n");
  assert.match(lines.at(-2), /^- 폴더\/영상 \d+번\.mp4 12\.3MB$/, "줄 가운데에서 자르지 않는다");
  assert.match(lines.at(-1), /folder에 하위 폴더/);
  assert.match(server.capText("find_scenes", long), /from·to로 범위를 좁혀/);
  assert.match(server.capText("audio_levels", long), /section/);
});

test("MCP 서버: 실제 도구 결과(폴더의 영상 목록)도 상한 안에서 돌려준다", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wnv-limit-"));
  try {
    const userDataDir = path.join(root, "user");
    const videos = path.join(root, "v");
    fs.mkdirSync(userDataDir);
    fs.mkdirSync(videos);
    fs.writeFileSync(path.join(userDataDir, "settings.json"), JSON.stringify({ aiFolders: [videos] }));
    for (let index = 0; index < 400; index += 1) fs.writeFileSync(path.join(videos, `${String(index).padStart(3, "0")} ${"아주 긴 강의 영상 이름 ".repeat(4)}.mp4`), "");
    const messages = [];
    const mcp = server.createServer({ userDataDir, write: (message) => messages.push(message), launch: () => {} });
    await mcp.handle({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "list_media", arguments: {} } });
    const text = messages[0].result.content[0].text;
    assert.ok(text.length <= TEXT_LIMIT, `${text.length}자`);
    assert.match(text, /folder에 하위 폴더/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("Claude Code 창에서 묻지 않고 쓰는 읽기 도구: 첫 부탁의 get_open_projects는 들고, 고치는 도구는 빠진다", () => {
  const readOnly = server.TOOLS.filter((tool) => tool.annotations?.readOnlyHint).map((tool) => tool.name);
  assert.ok(readOnly.includes("get_open_projects"));
  assert.ok(readOnly.includes("read_transcript"));
  for (const name of ["cut", "remove_silence", "save_project", "export_video", "delete_subtitles", "request_folder_access", "open_video", "seek"]) assert.ok(!readOnly.includes(name), name);
});
