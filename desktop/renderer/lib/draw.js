// 자막·글자 상자·캐릭터 그리기. 미리보기(화면 크기)와 내보내기(결과 영상 크기 PNG)가 같은 함수를 쓴다.
import { TEXT_LINE, TEXT_PAD, TEXT_PAD_BOX, animate, overlayBox } from "../../video/overlays.js";

export const FONT_FAMILY = '"Pretendard", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif';
const LINE_HEIGHT = 1.28;

const fontOf = (weight, size) => `${weight} ${size}px ${FONT_FAMILY}`;

/** Safari/WebKit의 일부 환경은 OffscreenCanvas 또는 2D 문맥을 제공하지 않는다. */
export const createCanvas = (width, height) => {
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);
    if (canvas.getContext("2d")) return canvas;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

/** 글을 maxWidth 안에 들어가게 줄로 나눈다 (띄어쓰기에서, 긴 낱말은 글자에서) */
export const wrapText = (ctx, text, maxWidth) => {
  const lines = [];
  for (const paragraph of String(text).split("\n")) {
    const words = paragraph.split(/\s+/).filter(Boolean);
    let line = "";
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      if (ctx.measureText(word).width <= maxWidth) {
        line = word;
        continue;
      }
      // 낱말 하나가 너무 길다: 글자로 나눈다
      for (const ch of word) {
        if (ctx.measureText(line + ch).width > maxWidth && line) {
          lines.push(line);
          line = ch;
        } else line += ch;
      }
    }
    lines.push(line);
  }
  return lines.filter((line, index, all) => line || all.length === 1);
};

const roundRect = (ctx, x, y, w, h, r) => {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
};

const hexToRgba = (hex, alpha) => {
  const value = /^#[0-9a-f]{6}$/i.test(hex || "") ? hex : "#000000";
  const n = parseInt(value.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
};

/**
 * 자막 그리기
 * @param {CanvasRenderingContext2D} ctx
 * @param {string[]} texts 지금 보이는 자막들 (위에서 아래 순)
 * @param {object} style project.subtitleStyle
 * @param {number} W @param {number} H 그릴 화면 크기
 */
export const drawSubtitles = (ctx, texts, style, W, H) => {
  if (!texts.length) return;
  const size = style.size * H;
  ctx.save();
  ctx.font = fontOf(style.weight, size);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const lines = texts.flatMap((text) => wrapText(ctx, text, style.maxWidth * W));
  const lineHeight = size * LINE_HEIGHT;
  const block = lines.length * lineHeight;
  const margin = style.margin * H;
  let top = style.position === "top" ? margin : style.position === "middle" ? (H - block) / 2 : H - margin - block;
  for (const line of lines) {
    const cy = top + lineHeight / 2;
    if (style.box) {
      const width = ctx.measureText(line).width + size * 0.7;
      const height = lineHeight + size * 0.06;
      ctx.fillStyle = hexToRgba(style.boxColor, style.boxOpacity);
      roundRect(ctx, W / 2 - width / 2, cy - height / 2, width, height, size * 0.18);
      ctx.fill();
    }
    if (style.preset === "clean") {
      ctx.shadowColor = "rgba(0,0,0,0.75)";
      ctx.shadowBlur = size * 0.22;
      ctx.shadowOffsetY = size * 0.04;
    }
    if (style.outline > 0) {
      ctx.lineJoin = "round";
      ctx.miterLimit = 2;
      ctx.lineWidth = style.outline * size * 2;
      ctx.strokeStyle = style.outlineColor;
      ctx.strokeText(line, W / 2, cy);
    }
    ctx.fillStyle = style.color;
    ctx.fillText(line, W / 2, cy);
    ctx.shadowColor = "transparent";
    top += lineHeight;
  }
  ctx.restore();
};

/** 자막이 그려지는 상자 (drawSubtitles와 같은 계산, 미리보기에서 자막을 눌렀는지 볼 때). 자막이 없으면 null */
export const subtitleBox = (ctx, texts, style, W, H) => {
  if (!texts.length) return null;
  const size = style.size * H;
  ctx.save();
  ctx.font = fontOf(style.weight, size);
  const lines = texts.flatMap((text) => wrapText(ctx, text, style.maxWidth * W));
  const width = Math.max(...lines.map((line) => ctx.measureText(line).width)) + size * 0.7;
  ctx.restore();
  const block = lines.length * size * LINE_HEIGHT;
  const margin = style.margin * H;
  const top = style.position === "top" ? margin : style.position === "middle" ? (H - block) / 2 : H - margin - block;
  return { x: W / 2 - width / 2, y: top - size * 0.1, w: width, h: block + size * 0.2 };
};

/**
 * 글자 상자 그림 (결과 영상 높이 H 기준 크기). 미리보기는 이 그림을 줄여 그린다.
 * @returns {HTMLCanvasElement | OffscreenCanvas}
 */
const textCache = new Map();
export const textImage = (overlay, H) => {
  const key = JSON.stringify([overlay.text, overlay.color, overlay.box, overlay.boxColor, overlay.size, H]);
  if (textCache.has(key)) return textCache.get(key);
  const size = Math.max(8, overlay.size * H);
  const probe = createCanvas(8, 8).getContext("2d");
  probe.font = fontOf(800, size);
  const lines = String(overlay.text || " ").split("\n");
  const padX = overlay.box ? size * 0.55 : size * 0.12;
  const padY = size * (overlay.box ? TEXT_PAD_BOX : TEXT_PAD);
  const lineHeight = size * TEXT_LINE;
  const width = Math.ceil(Math.max(...lines.map((line) => probe.measureText(line).width)) + padX * 2);
  const height = Math.ceil(lines.length * lineHeight + padY * 2);
  const canvas = createCanvas(Math.max(2, width), Math.max(2, height));
  const ctx = canvas.getContext("2d");
  if (overlay.box) {
    ctx.fillStyle = overlay.boxColor || "#2e6ff2";
    roundRect(ctx, 0, 0, width, height, size * 0.28);
    ctx.fill();
  }
  ctx.font = fontOf(800, size);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  lines.forEach((line, index) => {
    const cy = padY + lineHeight * (index + 0.5);
    if (!overlay.box) {
      ctx.lineJoin = "round";
      ctx.lineWidth = size * 0.16;
      ctx.strokeStyle = "rgba(0,0,0,0.85)";
      ctx.strokeText(line, width / 2, cy);
    }
    ctx.fillStyle = overlay.color || "#ffffff";
    ctx.fillText(line, width / 2, cy);
  });
  if (textCache.size > 200) textCache.clear();
  textCache.set(key, canvas);
  return canvas;
};

/** 캐릭터·글자의 화면 위 상자 (픽셀, 가만히 있을 때). outH는 결과 영상 높이 (글자 크기 기준) */
export const boxOf = (overlay, W, H, { characters, outH }) => {
  if (overlay.kind === "text") {
    const image = textImage(overlay, outH);
    const scale = H / outH;
    const w = image.width * scale;
    const h = image.height * scale;
    return { x: overlay.x * W - w / 2, y: overlay.y * H - h / 2, w, h, image };
  }
  const character = characters.get(overlay.character);
  const aspect = character ? character.width / character.height : 1;
  return { ...overlayBox(overlay, W, H, aspect), image: character?.image || null };
};

/**
 * 캐릭터·글자 하나 그리기 (움직임 포함)
 * @param {{ start: number, end: number }} piece 보이는 출력 구간
 * @param {number} t 지금 출력 시각
 */
export const drawOverlay = (ctx, overlay, piece, t, W, H, context) => {
  const box = boxOf(overlay, W, H, context);
  if (!box.image) return box;
  // 멈춰 있을 때(still)는 움직임 없이 제자리 모습 — 나타나는 순간에 멈춰도 보이게
  const { alpha, dy } = context.still ? { alpha: 1, dy: 0 } : animate(overlay.anim, t - piece.start, piece.end - t);
  if (alpha <= 0) return box;
  ctx.save();
  ctx.globalAlpha = alpha;
  const y = box.y + dy * H;
  if (overlay.flip) {
    ctx.translate(box.x + box.w, y);
    ctx.scale(-1, 1);
    ctx.drawImage(box.image, 0, 0, box.w, box.h);
  } else ctx.drawImage(box.image, box.x, y, box.w, box.h);
  ctx.restore();
  return box;
};

/** 캔버스 → PNG 바이트 */
export const canvasToPng = async (canvas) => {
  const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: "image/png" }) : await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  return new Uint8Array(await blob.arrayBuffer());
};

export const canvasToJpegBase64 = async (canvas, quality = 0.82) => {
  const blob = canvas.convertToBlob ? await canvas.convertToBlob({ type: "image/jpeg", quality }) : await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};
