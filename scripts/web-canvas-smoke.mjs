// 세 브라우저에서 OffscreenCanvas가 없는 경로까지 실제 PNG/JPEG로 검증한다.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium, firefox, webkit } from 'playwright';

const server = await createServer({ configFile: false, root: fileURLToPath(new URL('../', import.meta.url)), server: { host: '127.0.0.1', port: Number(process.env.WEB_SMOKE_PORT) || 0 } });
await server.listen();
const url = `http://127.0.0.1:${server.httpServer.address().port}`;
const native = {};
try {
  for (const [name, engine] of Object.entries({ chromium, firefox, webkit })) {
    const browser = await engine.launch();
    try {
      for (const fallback of [false, true]) {
        const page = await browser.newPage();
        await page.route(`${url}/canvas-test`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Canvas check</title>' }));
        await page.goto(`${url}/canvas-test`);
        const result = await page.evaluate(async fallback => {
          if (fallback) window.OffscreenCanvas = undefined;
          const { textImage, canvasToPng } = await import('/desktop/renderer/lib/draw.js');
          const { renderSubtitleFrames, exportOverlays, composeFrame, composeSheet } = await import('/desktop/renderer/lib/render.js');
          const { createProject } = await import('/desktop/video/project.js');
          const project = createProject({ path: 'sample.mp4', duration: 2, hasVideo: true, width: 640, height: 360, fps: 30 });
          const overlay = { id: 1, kind: 'text', media: 'm1', start: 0, end: 2, text: '한국어 검증 😀', x: 0.5, y: 0.5, size: 0.08, box: true, anim: 'none' };
          project.overlays = [overlay];
          project.subtitles = [{ id: 1, media: 'm1', start: 0, end: 2, text: '자막을 검증합니다' }];
          const image = textImage(overlay, 360);
          const png = await canvasToPng(image);
          const subtitles = await renderSubtitleFrames(project);
          const overlays = await exportOverlays(project, new Map());
          const jpeg = await composeFrame(project, 1, null, 320, { characters: new Map() });
          const sheet = await composeSheet([{ data: jpeg, label: '0:01' }], 1, 320);
          // 그림 안에 실제로 글자가 그려졌는지: 불투명한 점의 수와 그 점들이 있는 줄 (자막은 아래쪽)
          const ink = async (bytes, type) => {
            const bitmap = await createImageBitmap(new Blob([bytes], { type }));
            const canvas = document.createElement('canvas');
            canvas.width = bitmap.width; canvas.height = bitmap.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(bitmap, 0, 0);
            const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
            let count = 0, top = canvas.height, bottom = -1, bright = 0;
            for (let i = 0; i < data.length; i += 4) {
              const row = Math.floor(i / 4 / canvas.width);
              if (data[i + 3] > 128) { count += 1; top = Math.min(top, row); bottom = Math.max(bottom, row); }
              if (row > canvas.height * 0.7 && data[i] > 200 && data[i + 1] > 200 && data[i + 2] > 200) bright += 1;
            }
            return { count, top: top / canvas.height, bottom: bottom / canvas.height, bright, width: canvas.width, height: canvas.height };
          };
          const subtitleInk = await ink(subtitles[0].png, 'image/png');
          const textInk = await ink(png, 'image/png');
          const frameInk = await ink(Uint8Array.from(atob(jpeg), (ch) => ch.charCodeAt(0)), 'image/jpeg');
          return { width: image.width, height: image.height, png: [...png.slice(0, 8)], subtitle: subtitles[0]?.png.length, overlay: overlays[0]?.png.length, jpeg: jpeg.slice(0, 4), sheet: sheet.slice(0, 4), subtitleInk, textInk, frameInk };
        }, fallback);
        assert.ok(result.width > 10 && result.height > 10);
        assert.deepEqual(result.png, [137, 80, 78, 71, 13, 10, 26, 10]);
        assert.ok(result.subtitle > 100 && result.overlay > 100);
        assert.equal(result.jpeg, '/9j/'); assert.equal(result.sheet, '/9j/');
        // 자막 그림: 결과 영상 크기이고, 글자가 아래쪽에 실제로 그려졌다
        assert.deepEqual([result.subtitleInk.width, result.subtitleInk.height], [640, 360]);
        assert.ok(result.subtitleInk.count > 1500, `자막 글자 점 ${result.subtitleInk.count}`);
        assert.ok(result.subtitleInk.top > 0.7 && result.subtitleInk.bottom < 0.97, `자막 자리 ${result.subtitleInk.top}–${result.subtitleInk.bottom}`);
        // 글자 상자는 상자째 불투명, 장면 그림에는 흰 자막 글자가 아래쪽에 보인다
        assert.ok(result.textInk.count > result.width * result.height * 0.8, `글자 상자 ${result.textInk.count}`);
        assert.ok(result.frameInk.bright > 60, `장면의 자막 ${result.frameInk.bright}`);
        // OffscreenCanvas가 없을 때도 같은 그림 (글자 점 수가 5% 안에서 같다)
        const key = name;
        if (!fallback) native[key] = result;
        else for (const part of ['subtitleInk', 'textInk']) {
          const a = native[key][part].count, b = result[part].count;
          assert.ok(Math.abs(a - b) <= a * 0.05, `${part}: 기본 ${a}, 대신 그림 ${b}`);
        }
        console.log(`PASS ${name} ${fallback ? 'HTMLCanvas fallback' : 'native canvas'}: text, subtitles, export overlays, frame, contact sheet`);
        await page.close();
      }
    } finally { await browser.close(); }
  }
} finally { await server.close(); }
