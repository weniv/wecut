// 영상 위에 얹는 것: 캐릭터(그림)와 글자 상자.
// { id, kind: "character" | "text", media, start, end (원본 시간), character | text, x, y (가운데, 화면 비율), size (화면 높이 비율),
//   anim: "none" | "fade" | "slide" | "bounce", flip, color, box }
// 화면 미리보기(renderer)와 내보내기(exportPlan.js, ffmpeg 식)가 같은 자리·같은 움직임이 되도록 계산을 여기에 모은다.

export const ANIMATIONS = {
  none: "그대로",
  fade: "서서히",
  slide: "아래에서 올라오기",
  bounce: "통통 튀기",
};

export const POSITIONS = {
  "top-left": "왼쪽 위",
  top: "위 가운데",
  "top-right": "오른쪽 위",
  left: "왼쪽 가운데",
  center: "한가운데",
  right: "오른쪽 가운데",
  "bottom-left": "왼쪽 아래",
  bottom: "아래 가운데",
  "bottom-right": "오른쪽 아래",
};

export const MARGIN = 0.04;

/**
 * 자리 이름 → 가운데 좌표 (화면 비율)
 * @param {string} name POSITIONS의 열쇠
 * @param {number} size 높이 (화면 높이 비율)
 * @param {number} aspect 너비/높이
 * @param {number} frameAspect 화면 너비/높이 (16:9면 1.777…)
 * @param {number} boxHeight 상자 높이 (화면 높이 비율). 글자 상자는 글자 크기보다 높다 (textBoxHeight)
 */
export const positionOf = (name, size, aspect, frameAspect = 16 / 9, boxHeight = size) => {
  if (!POSITIONS[name]) return null;
  const halfW = (size * aspect) / frameAspect / 2;
  const halfH = boxHeight / 2;
  const marginX = MARGIN / frameAspect;
  const horizontal = name.endsWith("left") ? "left" : name.endsWith("right") ? "right" : "center";
  const vertical = name.startsWith("top") ? "top" : name.startsWith("bottom") ? "bottom" : "middle";
  const x = horizontal === "left" ? marginX + halfW : horizontal === "right" ? 1 - marginX - halfW : 0.5;
  const y = vertical === "top" ? MARGIN + halfH : vertical === "bottom" ? 1 - MARGIN - halfH : 0.5;
  return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 };
};

/** 글자 상자의 높이 (화면 높이 비율). 그리는 곳(renderer/lib/draw.js의 textImage)과 같은 셈이다 */
export const textBoxHeight = (text, size, box = true) => size * (String(text || " ").split("\n").length * TEXT_LINE + (box ? TEXT_PAD_BOX : TEXT_PAD) * 2);
export const TEXT_LINE = 1.22;
export const TEXT_PAD_BOX = 0.3;
export const TEXT_PAD = 0.12;

/** 가운데 좌표 → 가장 가까운 자리 이름 (AI에게 알려 줄 때) */
export const positionName = (x, y) => {
  const h = x < 0.36 ? "left" : x > 0.64 ? "right" : "";
  const v = y < 0.36 ? "top" : y > 0.64 ? "bottom" : "";
  if (!h && !v) return "center";
  if (!v) return h;
  if (!h) return v;
  return `${v}-${h}`;
};

/**
 * 화면 위 상자 (픽셀). W·H는 화면 크기, aspect는 그림의 너비/높이
 */
export const overlayBox = (overlay, W, H, aspect) => {
  const h = overlay.size * H;
  const w = h * aspect;
  return { x: overlay.x * W - w / 2, y: overlay.y * H - h / 2, w, h };
};

/**
 * 화면의 가로·세로가 바뀔 때 캐릭터·글자를 옮긴다: 점 크기를 지키고(새 화면보다 넓으면 줄인다), 가까운 가장자리에서 떨어진 만큼도 지킨다.
 * 비율만 그대로 두면 세로 화면에서 1.8배로 커져 밖으로 나간다.
 * @param {{ width: number, height: number }} from 앞의 화면 @param {{ width: number, height: number }} to 새 화면
 * @param {number} aspect 그림의 너비/높이
 */
export const refitOverlay = (overlay, from, to, aspect) => {
  const height = overlay.size * from.height;
  const scale = Math.min(1, to.width / Math.max(1, height * aspect), to.height / Math.max(1, height));
  const keep = (value, before, after) => {
    const moved = value < 0.36 ? (value * before) / after : value > 0.64 ? 1 - ((1 - value) * before) / after : value;
    return Math.round(Math.max(0, Math.min(1, moved)) * 1000) / 1000;
  };
  const size = Math.round(((height * scale) / to.height) * 10000) / 10000;
  const half = (size * to.height * aspect) / to.width / 2;
  // 가로로 긴 글자·장표는 가장자리 거리를 지켜도 반쯤 나갈 수 있다: 다 보이게 안으로 당긴다
  const x = Math.round(Math.max(Math.min(half, 0.5), Math.min(1 - Math.min(half, 0.5), keep(overlay.x, from.width, to.width))) * 1000) / 1000;
  return { ...overlay, size, x, y: keep(overlay.y, from.height, to.height) };
};

const IN = { fade: 0.3, slide: 0.15, bounce: 0.12, none: 0 };
const OUT = { fade: 0.3, slide: 0.25, bounce: 0.2, none: 0 };
const SLIDE_TIME = 0.35;
const SLIDE_DROP = 0.25;
const BOUNCE_TIME = 0.45;
const BOUNCE_HEIGHT = 0.06;

/** 서서히 나타나고 사라지는 시간 (초) — 내보내기의 fade와 같다 */
export const fadeTimes = (anim, length) => {
  const fadeIn = Math.min(IN[anim] ?? 0, length / 3);
  const fadeOut = Math.min(OUT[anim] ?? 0, length / 3);
  return { fadeIn, fadeOut };
};

/**
 * 움직임: τ = 나타난 뒤 지난 시간, remaining = 사라질 때까지 남은 시간
 * @returns {{ alpha: number, dy: number }} dy: 아래로 밀린 정도 (화면 높이 비율)
 */
export const animate = (anim, τ, remaining) => {
  const { fadeIn, fadeOut } = fadeTimes(anim, τ + remaining);
  let alpha = 1;
  if (fadeIn > 0) alpha = Math.min(alpha, τ / fadeIn);
  if (fadeOut > 0) alpha = Math.min(alpha, remaining / fadeOut);
  alpha = Math.max(0, Math.min(1, alpha));
  let dy = 0;
  if (anim === "slide" && τ < SLIDE_TIME) dy = (1 - τ / SLIDE_TIME) ** 2 * SLIDE_DROP;
  if (anim === "bounce" && τ < BOUNCE_TIME) dy = -BOUNCE_HEIGHT * Math.sin((Math.PI * τ) / BOUNCE_TIME);
  return { alpha, dy };
};

/** ffmpeg overlay의 y 움직임 식 (t: 결과 영상 시간, S: 나타나는 시각, H: 화면 높이 px) */
export const ffmpegDyExpr = (anim, S, H) => {
  const s = S.toFixed(3);
  if (anim === "slide") return `if(lt(t-${s},${SLIDE_TIME}),pow(1-(t-${s})/${SLIDE_TIME},2)*${(SLIDE_DROP * H).toFixed(2)},0)`;
  if (anim === "bounce") return `if(lt(t-${s},${BOUNCE_TIME}),-${(BOUNCE_HEIGHT * H).toFixed(2)}*sin(PI*(t-${s})/${BOUNCE_TIME}),0)`;
  return "0";
};

export const DEFAULT_CHARACTER = { size: 0.38, position: "bottom-right", anim: "bounce" };
export const DEFAULT_TEXT = { size: 0.075, position: "top", anim: "fade", color: "#ffffff", box: true, boxColor: "#2e6ff2" };

/**
 * 캐릭터·글자 하나를 같은 모양으로 다시 넣을 때 add_character·add_text에 줄 값 (시간은 빼고). 복제·붙여넣기가 쓴다.
 */
export const overlayAsArgs = (overlay) => {
  const common = { x: overlay.x, y: overlay.y, size: overlay.size, animation: overlay.anim || "none" };
  if (overlay.kind === "character") return { kind: "character", args: { character: overlay.character, ...common, flip: !!overlay.flip } };
  return { kind: "text", args: { text: overlay.text, ...common, color: overlay.color, box: !!overlay.box, box_color: overlay.boxColor } };
};
