// 장표: AI가 HTML로 쓴 장표를 1920×1080 그림으로 그려 영상 위에 얹는다 (말에 맞춰 넘어가는 강의 영상).
//
// 그리는 일은 앱(main/slides.cjs)이 인터넷을 막은 창에서 하고, 그린 그림은 사용자 데이터 폴더의 slides/<장표 묶음>/에 둔다.
// 그림은 캐릭터 목록에 '장표'로 함께 실려(main/characters.cjs) 캐릭터처럼 미리보기·내보내기·실행 취소가 된다.
// 이 파일은 화면·MCP 서버·점검이 함께 쓰는 순수 계산만 둔다.

export const SLIDE_WIDTH = 1920;
export const SLIDE_HEIGHT = 1080;
export const MAX_SLIDES = 60;
export const MAX_SLIDE_HTML = 200 * 1024;

/** 장표 묶음 이름 (폴더 이름, 영문·숫자만): 20261011-143005-a1b2 */
export const deckId = (date = new Date(), random = Math.random()) => {
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  return `${stamp}-${Math.floor(random * 0xffff).toString(16).padStart(4, "0")}`;
};

export const isDeckId = (value) => /^\d{8}-\d{6}-[0-9a-f]{4}$/.test(String(value || ""));

/** 캐릭터 목록에서 쓰는 장표 id: slide-<묶음>-<번호> */
export const slideCharacterId = (deck, number) => `slide-${deck}-${number}`;
export const isSlideId = (id) => /^slide-\d{8}-\d{6}-[0-9a-f]{4}-\d+$/.test(String(id || ""));

const escapeHtml = (text) => String(text ?? "").replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

/** 모든 장표에 깔리는 기본 서식: 1920×1080 한 화면, Pretendard */
export const baseCss = (fontUrl) => `${fontUrl ? `@font-face { font-family: "Pretendard"; src: url("${fontUrl}") format("truetype"); font-weight: 100 900; font-display: block; }\n` : ""}*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; width: ${SLIDE_WIDTH}px; height: ${SLIDE_HEIGHT}px; overflow: hidden; }
body { font-family: "Pretendard", "Apple SD Gothic Neo", "Malgun Gothic", sans-serif; word-break: keep-all; -webkit-font-smoothing: antialiased; background: #ffffff; color: #15181e; }`;

/**
 * 장표 하나를 완전한 HTML 문서로. html이 문서 전체(<html>…)면 머리에 기본 서식을 앞에 끼우고, 조각이면 몸통에 넣는다.
 * @param {{ html: string, css?: string, fontUrl?: string, title?: string }} slide
 */
export const slideDocument = ({ html, css = "", fontUrl = "", title = "" }) => {
  const source = String(html ?? "");
  const head = `<meta charset="utf-8"><style>${baseCss(fontUrl)}</style>${css ? `<style>${css}</style>` : ""}`;
  if (/<html(\s[^>]*)?>/i.test(source)) {
    if (/<head(\s[^>]*)?>/i.test(source)) return source.replace(/<head(\s[^>]*)?>/i, (match) => `${match}${head}`);
    return source.replace(/<html(\s[^>]*)?>/i, (match) => `${match}<head>${head}</head>`);
  }
  return `<!DOCTYPE html>\n<html lang="ko"><head>${head}<title>${escapeHtml(title)}</title></head><body>${source}</body></html>\n`;
};

/**
 * 장표 묶음을 브라우저로 여는 발표 파일 하나로 (←·→·스페이스로 넘기기, 화면 크기에 맞춰 키움).
 * 장마다 iframe(srcdoc)에 넣어 장끼리 서식이 섞이지 않는다.
 * @param {{ title: string, slides: { html: string, start?: number, end?: number }[], css?: string }} deck
 */
export const deckHtml = ({ title, slides, css = "" }) => {
  const fontUrl = "https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/public/variable/PretendardVariable.ttf";
  const docs = slides.map((slide, index) => slideDocument({ html: slide.html, css, fontUrl, title: `${title} ${index + 1}` }));
  return `<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  html, body { margin: 0; height: 100%; background: #111; overflow: hidden; font-family: "Pretendard", "Malgun Gothic", sans-serif; }
  .stage { position: absolute; left: 50%; top: 50%; width: ${SLIDE_WIDTH}px; height: ${SLIDE_HEIGHT}px; transform-origin: 0 0; }
  .stage iframe { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; background: #fff; display: none; }
  .stage iframe.on { display: block; }
  .bar { position: fixed; left: 0; right: 0; bottom: 0; display: flex; justify-content: center; gap: 12px; padding: 10px; color: #bbb; font-size: 14px; opacity: 0; transition: opacity .2s; }
  body:hover .bar { opacity: 1; }
  .bar button { border: 0; border-radius: 8px; padding: 6px 14px; background: #333; color: #eee; font: inherit; cursor: pointer; }
</style>
</head>
<body>
<div class="stage" id="stage">
${docs.map((doc, index) => `<iframe title="${index + 1}" sandbox="allow-scripts" srcdoc="${escapeHtml(doc)}"></iframe>`).join("\n")}
</div>
<div class="bar"><button id="prev">이전</button><span id="count"></span><button id="next">다음</button></div>
<script>
  const frames = [...document.querySelectorAll(".stage iframe")];
  const stage = document.getElementById("stage");
  let index = 0;
  const show = (next) => {
    index = Math.max(0, Math.min(frames.length - 1, next));
    frames.forEach((frame, i) => frame.classList.toggle("on", i === index));
    document.getElementById("count").textContent = (index + 1) + " / " + frames.length;
  };
  const fit = () => {
    const scale = Math.min(innerWidth / ${SLIDE_WIDTH}, innerHeight / ${SLIDE_HEIGHT});
    stage.style.transform = "scale(" + scale + ") translate(-50%, -50%)";
  };
  addEventListener("resize", fit);
  addEventListener("keydown", (event) => {
    if (["ArrowRight", "PageDown", " ", "Enter"].includes(event.key)) show(index + 1);
    if (["ArrowLeft", "PageUp", "Backspace"].includes(event.key)) show(index - 1);
    if (event.key === "Home") show(0);
    if (event.key === "End") show(frames.length - 1);
  });
  document.getElementById("prev").onclick = () => show(index - 1);
  document.getElementById("next").onclick = () => show(index + 1);
  fit();
  show(0);
</script>
</body>
</html>
`;
};

/**
 * AI가 준 장표 목록을 확인한다 (차례는 그대로, 시각 정렬은 add_slides가 한다).
 * @returns {{ html: string, start: number|string, end?: number|string }[]}
 */
export const checkSlides = (slides) => {
  if (!Array.isArray(slides) || !slides.length) throw new Error("slides에 장표를 하나 이상 주세요 ([{ start, html }]).");
  if (slides.length > MAX_SLIDES) throw new Error(`장표는 한 번에 ${MAX_SLIDES}장까지 넣을 수 있어요.`);
  return slides.map((slide, index) => {
    const html = String(slide?.html ?? "");
    if (!html.trim()) throw new Error(`${index + 1}번째 장표의 html이 비었어요.`);
    if (html.length > MAX_SLIDE_HTML) throw new Error(`${index + 1}번째 장표가 너무 커요 (${Math.round(MAX_SLIDE_HTML / 1024)}KB까지). 그림은 SVG로 그리거나 줄여 주세요.`);
    if (slide.start === undefined || slide.start === null || slide.start === "") throw new Error(`${index + 1}번째 장표의 start(나타나는 시각)를 주세요.`);
    return { html, start: slide.start, ...(slide.end !== undefined && slide.end !== null && slide.end !== "" ? { end: slide.end } : {}) };
  });
};
