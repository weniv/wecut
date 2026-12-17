// 장표 그리기 (앱 쪽): AI가 쓴 HTML 장표를 보이지 않는 창에서 1920×1080 PNG로 찍어 사용자 데이터 폴더의 slides/<묶음>/에 둔다.
//
// 장표 창은 따로 둔 세션(slide-render)에서 연다: 바깥 주소(http·https)는 모두 막고, 권한·새 창·다른 주소로 가기도 막는다.
// 그래서 장표 안의 글·그림은 이 컴퓨터 밖으로 나가지 않는다. 글꼴은 앱에 든 Pretendard를 쓴다.
// 다 그린 묶음에는 deck.json(제목·장 수)을 남긴다. characters.cjs가 이것을 읽어 캐릭터 목록에 '장표'로 싣는다.
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// 설치판에서는 app.asar 밖(app.asar.unpacked)의 사본을 가리킨다 (장표 창이 file:// 주소로 읽는다, electron-builder.yml asarUnpack)
const FONT_FILE = path.join(__dirname, "../fonts/PretendardVariable.ttf").replace(/app\.asar(?=[\\/])/, "app.asar.unpacked");

let slideModule = null;
const loadSlides = async () => {
  if (!slideModule) slideModule = await import(pathToFileURL(path.join(__dirname, "../video/slides.js")).href);
  return slideModule;
};

let sessionReady = false;
const renderSession = () => {
  const { session } = require("electron");
  const ses = session.fromPartition("slide-render", { cache: false });
  if (!sessionReady) {
    ses.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !/^(file|data|blob|about|devtools|chrome):/i.test(details.url) }));
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    sessionReady = true;
  }
  return ses;
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, ms, message) => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(new Error(message)), ms))]);

/**
 * @param {{ slidesDir: string, title: string, slides: { html: string }[], css?: string }} request
 * @returns {Promise<{ deck: string, dir: string, slides: { number: number, file: string, width: number, height: number }[] }>}
 */
const renderSlides = async ({ slidesDir, title, slides, css = "" }) => {
  const { BrowserWindow } = require("electron");
  const { SLIDE_HEIGHT, SLIDE_WIDTH, deckId, slideDocument } = await loadSlides();
  const deck = deckId();
  const dir = path.join(slidesDir, deck);
  await fs.promises.mkdir(dir, { recursive: true });
  const fontUrl = pathToFileURL(FONT_FILE).href;
  const win = new BrowserWindow({
    show: false,
    width: SLIDE_WIDTH,
    height: SLIDE_HEIGHT,
    useContentSize: true,
    frame: false,
    skipTaskbar: true,
    webPreferences: { offscreen: true, session: renderSession(), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false, backgroundThrottling: false },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  win.webContents.setFrameRate(30);
  const out = [];
  try {
    for (const [index, slide] of slides.entries()) {
      const number = index + 1;
      const name = String(number).padStart(2, "0");
      const htmlFile = path.join(dir, `${name}.html`);
      await fs.promises.writeFile(htmlFile, slideDocument({ html: slide.html, css, fontUrl, title: `${title} ${number}` }));
      await withTimeout(win.loadFile(htmlFile), 15000, `${number}번째 장표를 여는 데 너무 오래 걸려요.`).catch((error) => {
        // 장표 안의 막힌 주소(바깥 그림 등)는 그리기를 멈추지 않는다
        if (!/ERR_BLOCKED_BY_CLIENT|ERR_ABORTED/.test(String(error.message))) throw error;
      });
      await withTimeout(
        win.webContents.executeJavaScript("document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))"),
        8000,
        `${number}번째 장표의 글꼴을 기다리다 멈췄어요.`
      ).catch(() => {});
      await sleep(120);
      let image = await win.webContents.capturePage({ x: 0, y: 0, width: SLIDE_WIDTH, height: SLIDE_HEIGHT });
      const size = image.getSize();
      if (size.width !== SLIDE_WIDTH || size.height !== SLIDE_HEIGHT) image = image.resize({ width: SLIDE_WIDTH, height: SLIDE_HEIGHT, quality: "best" });
      if (image.isEmpty()) throw new Error(`${number}번째 장표를 그리지 못했어요.`);
      const file = path.join(dir, `${name}.png`);
      await fs.promises.writeFile(file, image.toPNG());
      out.push({ number, file, width: SLIDE_WIDTH, height: SLIDE_HEIGHT });
    }
  } catch (error) {
    await fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    throw error;
  } finally {
    if (!win.isDestroyed()) win.destroy();
  }
  await fs.promises.writeFile(path.join(dir, "deck.json"), JSON.stringify({ title, created: new Date().toISOString(), count: out.length }, null, 2));
  return { deck, dir, slides: out };
};

/** 장표 묶음 목록: [{ deck, dir, title, count }] (새 것부터) */
const listDecks = async (slidesDir) => {
  let names = [];
  try {
    names = await fs.promises.readdir(slidesDir);
  } catch {
    return [];
  }
  const { isDeckId } = await loadSlides();
  const decks = [];
  for (const deck of names.filter(isDeckId).sort().reverse()) {
    try {
      const info = JSON.parse(await fs.promises.readFile(path.join(slidesDir, deck, "deck.json"), "utf8"));
      decks.push({ deck, dir: path.join(slidesDir, deck), title: String(info.title || "장표"), count: Number(info.count) || 0 });
    } catch {
      // 다 그리지 못한 묶음은 건너뛴다
    }
  }
  return decks;
};

module.exports = { listDecks, renderSlides };
