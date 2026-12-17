// 앱에 든 그림 목록: 파일·이름이 맞고, 이름으로 찾아지고, 예전 프로젝트의 그림이 남아 있다
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import { BUILTIN_CHARACTERS } from "../desktop/characters/catalog.js";
import { characterListLines, choosable, findCharacter, groupsOf, searchCharacters, USER_GROUP } from "../desktop/video/characters.js";
import { TEXT_LIMIT } from "../desktop/video/commands.js";

const { pngSize } = createRequire(import.meta.url)("../desktop/main/media.cjs");
const DIR = new URL("../desktop/characters/", import.meta.url);
const items = BUILTIN_CHARACTERS.filter(choosable);

test("목록의 그림 파일이 모두 있고 크기가 같으며, 목록에 없는 PNG는 없다", () => {
  for (const item of BUILTIN_CHARACTERS) {
    const { width, height } = pngSize(fs.readFileSync(new URL(item.file, DIR)).subarray(0, 32));
    assert.deepEqual([width, height], [item.width, item.height], item.file);
    assert.match(item.file, /^[\w.-]+\.png$/, "웹판이 내주는 파일 이름");
  }
  assert.deepEqual(fs.readdirSync(DIR).filter((name) => name.endsWith(".png")).sort(), BUILTIN_CHARACTERS.map((item) => item.file).sort());
});

test("id는 모두 다르고, 고르는 그림은 이름이 겹치지 않고 이름으로 바로 찾힌다", () => {
  assert.equal(new Set(BUILTIN_CHARACTERS.map((item) => item.id)).size, BUILTIN_CHARACTERS.length);
  assert.equal(new Set(items.map((item) => item.name)).size, items.length);
  for (const item of items) assert.equal(findCharacter(BUILTIN_CHARACTERS, item.name).id, item.id);
});

test("예전 그림은 고르는 목록에 없지만, 예전 프로젝트가 가리키는 id로는 찾힌다", () => {
  for (const id of ["licat", "binky", "mura", "soulgom", "javadog", "hati", "benny", "ali", "zeezee", "rosy", "max", "wade", "sunny", "woongi", "ona", "alosa", "gary-sticker", "licat-gift", "ali-sticker", "binky-sticker", "zeezee-sticker", "dino-heart"]) {
    const found = findCharacter(BUILTIN_CHARACTERS, id);
    assert.equal(found?.id, id);
    assert.equal(found.retired, true);
  }
  assert.equal(searchCharacters(BUILTIN_CHARACTERS, "스티커").length, 0);
});

test("프렌즈 이름만 주면 얼굴, 낱말을 더 주면 맞는 그림", () => {
  assert.equal(findCharacter(items, "라이캣").id, "licat-face");
  assert.equal(findCharacter(items, "Benny").id, "benny-face");
  assert.equal(findCharacter(items, "소울곰 헉").name, "소울곰 깜짝 놀람");
  assert.equal(findCharacter(items, "개리 노트북").name, "개리 집중 코딩");
  assert.ok(searchCharacters(items, "구독").some((item) => item.name === "알림 종"));
  assert.equal(findCharacter(items, "없는그림"), null);
});

test("목록 글은 한 번에 다 들어가고, 내 그림이 앞에 온다", () => {
  const mine = { id: "user-x", name: "우리 마스코트", en: "", description: "내 캐릭터 (캐릭터 폴더)", user: true };
  const all = [...BUILTIN_CHARACTERS, mine, { id: "slide-a-1", name: "장표 1 · 시험", slide: true }];
  const text = characterListLines(all).join("\n");
  assert.ok(text.length < TEXT_LIMIT / 2, `${text.length}자`);
  for (const item of items) assert.ok(text.includes(item.name), item.name);
  assert.match(text, /우리 마스코트/);
  assert.doesNotMatch(text, /장표|스티커/);
  assert.equal(groupsOf(all)[0], USER_GROUP);
  assert.match(characterListLines(all, "클릭").join("\n"), /마우스 화살표 \(id: tech-01\)/);
  assert.match(characterListLines(all, "라이캣 눈물").join("\n"), /라이캣 그림: /);
});
