// 캐릭터 목록: 앱에 든 위니브 프렌즈(desktop/characters) + 사용자가 캐릭터 폴더에 넣은 PNG + AI가 그린 장표(slides/, slide: true).
// 사용자 캐릭터는 파일 이름이 이름이 된다 (예: '우리 마스코트.png' → 우리 마스코트).
// 장표는 캐릭터 폴더 옆 slides/<묶음>/NN.png이고 id는 slide-<묶음>-<번호>다 (main/slides.cjs가 그린다). 캐릭터 고르는 목록에는 보이지 않는다.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { pngSize } = require("./media.cjs");
const { listDecks } = require("./slides.cjs");

const BUILTIN_DIR = path.join(__dirname, "../characters");
// 내보낼 때 ffmpeg(따로 도는 프로그램)가 그림 파일을 직접 읽으므로, 설치판에서는 app.asar 밖(app.asar.unpacked)의 사본을 가리킨다
const IMAGE_DIR = BUILTIN_DIR.replace(/app\.asar(?=[\\/])/, "app.asar.unpacked");

let builtin = null;
const loadBuiltin = async () => {
  if (!builtin) builtin = (await import(pathToFileURL(path.join(BUILTIN_DIR, "catalog.js")).href)).BUILTIN_CHARACTERS;
  return builtin;
};

const slug = (name) => `user-${Buffer.from(name).toString("base64url").slice(0, 40)}`;

/**
 * @param {string} userDir 사용자 캐릭터 폴더 (그 옆의 slides/에서 장표도 읽는다)
 * @returns {Promise<{ id, name, en, description, width, height, file: string (절대 경로), user?: boolean, slide?: boolean }[]>}
 */
const listCharacters = async (userDir) => {
  const items = (await loadBuiltin()).map((item) => ({ ...item, file: path.join(IMAGE_DIR, item.file) }));
  let names = [];
  try {
    names = await fs.promises.readdir(userDir);
  } catch {
    // 폴더가 아직 없다
  }
  for (const name of names.filter((item) => /\.png$/i.test(item)).sort()) {
    const file = path.join(userDir, name);
    try {
      const head = Buffer.alloc(32);
      const handle = await fs.promises.open(file, "r");
      await handle.read(head, 0, 32, 0);
      await handle.close();
      const size = pngSize(head);
      if (!size) continue;
      const title = name.replace(/\.png$/i, "");
      items.push({ id: slug(title), name: title, en: "", description: "내 캐릭터 (캐릭터 폴더)", width: size.width, height: size.height, file, user: true });
    } catch {
      // 읽지 못한 파일은 건너뛴다
    }
  }
  for (const deck of await listDecks(path.join(path.dirname(userDir), "slides"))) {
    for (let number = 1; number <= deck.count; number += 1) {
      const file = path.join(deck.dir, `${String(number).padStart(2, "0")}.png`);
      if (!fs.existsSync(file)) continue;
      items.push({ id: `slide-${deck.deck}-${number}`, name: `장표 ${number} · ${deck.title}`, en: "", description: "AI가 만든 장표", width: 1920, height: 1080, file, slide: true });
    }
  }
  return items;
};

module.exports = { BUILTIN_DIR, listCharacters };
