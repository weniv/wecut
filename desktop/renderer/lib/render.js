// 장면 위에 얹는 것(자막·캐릭터·글자)을 그리는 일: 미리보기, 내보내기 준비, AI에게 보여 줄 장면.
import { layout, visiblePieces } from "../../video/timeline.js";
import { subtitleFrames, visibleCues } from "../../video/subtitles.js";
import { overlayBox } from "../../video/overlays.js";
import { canvasToJpegBase64, canvasToPng, createCanvas, drawOverlay, drawSubtitles, FONT_FAMILY, textImage } from "./draw.js";

/** 출력 시각 t에 보이는 캐릭터·글자 [{ overlay, piece }] (넣은 순서대로 그린다) */
export const overlaysAt = (project, t, laid = layout(project)) =>
  project.overlays.flatMap((overlay) => {
    const piece = visiblePieces(laid, overlay).find((item) => t >= item.start - 1e-4 && t < item.end);
    return piece ? [{ overlay, piece }] : [];
  });

/** 출력 시각 t에 보이는 자막 글 */
export const cuesAt = (cues, t) => cues.filter((cue) => t >= cue.start - 1e-4 && t < cue.end).map((cue) => cue.text);

/**
 * 장면 위 그림 그리기
 * @param {{ characters: Map, outH: number, cues?: object[], laid?: object[], skip?: number }} context skip: 그리지 않을 캐릭터 번호(끄는 중)
 */
export const drawScene = (ctx, project, t, W, H, context) => {
  const laid = context.laid || layout(project);
  const cues = context.cues || visibleCues(project, laid);
  for (const { overlay, piece } of overlaysAt(project, t, laid)) {
    if (overlay.id === context.skip) continue;
    drawOverlay(ctx, overlay, piece, t, W, H, context);
  }
  drawSubtitles(ctx, cuesAt(cues, t), project.subtitleStyle, W, H);
};

export const waitFonts = () =>
  Promise.race([Promise.all([document.fonts.load(`700 40px ${FONT_FAMILY}`), document.fonts.load(`800 40px ${FONT_FAMILY}`)]), new Promise((resolve) => setTimeout(resolve, 1500))]).catch(() => {});

/** 내보내기용 자막 그림들 (결과 영상 크기, 투명 바탕 PNG) */
export const renderSubtitleFrames = async (project, onProgress) => {
  await waitFonts();
  const { width: W, height: H } = project.output;
  const frames = subtitleFrames(project);
  const out = [];
  const canvas = createCanvas(W, H);
  const ctx = canvas.getContext("2d");
  for (const [index, frame] of frames.entries()) {
    ctx.clearRect(0, 0, W, H);
    drawSubtitles(ctx, frame.cues.map((cue) => cue.text), project.subtitleStyle, W, H);
    out.push({ start: frame.start, end: frame.end, png: await canvasToPng(canvas) });
    if (index % 20 === 0) onProgress?.(index / frames.length);
  }
  return out;
};

/** 내보내기용 캐릭터·글자 목록 (출력 시간, 픽셀) */
export const exportOverlays = async (project, characters) => {
  await waitFonts();
  const { width: W, height: H } = project.output;
  const laid = layout(project);
  const items = [];
  for (const overlay of project.overlays) {
    for (const piece of visiblePieces(laid, overlay)) {
      if (overlay.kind === "character") {
        const character = characters.get(overlay.character);
        if (!character) continue;
        const box = overlayBox(overlay, W, H, character.width / character.height);
        items.push({ character: overlay.character, start: piece.start, end: piece.end, x: box.x, y: box.y, w: box.w, h: box.h, anim: overlay.anim, flip: !!overlay.flip });
      } else {
        const image = textImage(overlay, H);
        const png = await canvasToPng(image);
        items.push({ png, start: piece.start, end: piece.end, x: overlay.x * W - image.width / 2, y: overlay.y * H - image.height / 2, w: image.width, h: image.height, anim: overlay.anim, flip: false });
      }
    }
  }
  return items;
};

/**
 * AI에게 보여 줄 장면: 원본 장면(JPEG 바이트)을 결과 영상 비율에 맞춰 놓고 자막·캐릭터를 얹는다
 */
const drawFrame = async (project, t, jpegBytes, width, context) => {
  const { width: W, height: H } = project.output;
  const outW = Math.round(width);
  const outH = Math.round((width * H) / W);
  const canvas = createCanvas(outW, outH);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, outW, outH);
  if (jpegBytes?.length) {
    const bitmap = await createImageBitmap(new Blob([jpegBytes], { type: "image/jpeg" }));
    const scale = Math.min(outW / bitmap.width, outH / bitmap.height);
    const w = bitmap.width * scale;
    const h = bitmap.height * scale;
    ctx.drawImage(bitmap, (outW - w) / 2, (outH - h) / 2, w, h);
    bitmap.close();
  }
  await waitFonts();
  // AI에게 보여 줄 장면은 다 나타난 모습(still), 그림 저장은 내보낸 MP4의 그 순간처럼 움직임 중인 모습
  drawScene(ctx, project, t, outW, outH, { ...context, outH: H, still: context.still ?? true });
  return canvas;
};

export const composeFrame = async (project, t, jpegBytes, width, context) => canvasToJpegBase64(await drawFrame(project, t, jpegBytes, width, context));

/** 지금 장면을 그림 파일로 저장할 때: 결과 영상 크기의 PNG 바이트 (자막·캐릭터가 얹힌 모습, 내보낸 MP4의 그 장면과 같다) */
export const composeFramePng = async (project, t, jpegBytes, context) => canvasToPng(await drawFrame(project, t, jpegBytes, project.output.width, { ...context, still: false }));

/**
 * 장면 모음 한 장: composeFrame으로 만든 장면들(base64 JPEG)을 바둑판으로 놓고 왼쪽 위에 시각을 적는다.
 * AI가 긴 영상 전체를 그림 한 장으로 훑어볼 때 쓴다.
 * @param {{ data: string, label: string }[]} tiles
 */
export const composeSheet = async (tiles, columns, tileWidth) => {
  const bitmaps = await Promise.all(tiles.map((tile) => createImageBitmap(new Blob([Uint8Array.from(atob(tile.data), (ch) => ch.charCodeAt(0))], { type: "image/jpeg" }))));
  const tileHeight = Math.round((tileWidth * bitmaps[0].height) / bitmaps[0].width);
  const gap = 4;
  const rows = Math.ceil(tiles.length / columns);
  const canvas = createCanvas(columns * tileWidth + (columns - 1) * gap, rows * tileHeight + (rows - 1) * gap);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const fontSize = Math.max(12, Math.round(tileWidth / 16));
  ctx.font = `700 ${fontSize}px ${FONT_FAMILY}`;
  ctx.textBaseline = "top";
  bitmaps.forEach((bitmap, index) => {
    const x = (index % columns) * (tileWidth + gap);
    const y = Math.floor(index / columns) * (tileHeight + gap);
    ctx.drawImage(bitmap, x, y, tileWidth, tileHeight);
    bitmap.close();
    const label = tiles[index].label;
    const width = ctx.measureText(label).width;
    ctx.fillStyle = "rgba(0, 0, 0, 0.7)";
    ctx.fillRect(x, y, width + fontSize * 0.8, fontSize * 1.5);
    ctx.fillStyle = "#fff";
    ctx.fillText(label, x + fontSize * 0.4, y + fontSize * 0.25);
  });
  return canvasToJpegBase64(canvas, 0.8);
};
