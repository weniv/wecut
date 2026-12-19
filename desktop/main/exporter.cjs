// 영상 내보내기 (메인 프로세스): 화면이 그린 자막·글자 그림을 임시 폴더에 쓰고, 내보내기 계획(video/exportPlan.js)대로 ffmpeg를 돌린다.
// 다 만든 뒤에 이름을 바꿔 넣으므로, 도중에 멈추거나 취소해도 같은 이름의 기존 파일은 그대로다.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawn } = require("node:child_process");
const media = require("./media.cjs");
const { exportErrorMessage } = require("./fileErrors.cjs");

class ExportJobError extends Error {
  /** detail은 ffmpeg가 남긴 영어 원문(사용자에게는 보이지 않고, 다시 시도할지 가리는 데만 쓴다) */
  constructor(message, code = "EXPORT", detail = "") {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

const loadPlanModule = () => import(pathToFileURL(path.join(__dirname, "../video/exportPlan.js")).href);

/**
 * @param {{
 *   project: object, output: string, quality?: string, encoder?: string,
 *   subtitleFrames: { start: number, end: number, png: Uint8Array }[],
 *   overlays: { png?: Uint8Array, file?: string, start, end, x, y, w, h, anim, flip }[],
 * }} request
 * @param {{ onProgress?: (ratio: number) => void, signal?: AbortSignal, tempRoot?: string }} options
 */
const exportVideo = async (request, { onProgress, signal, tempRoot = os.tmpdir() } = {}) => {
  const { buildExportPlan, subtitleConcat } = await loadPlanModule();
  let { project } = request;
  const work = await fs.promises.mkdtemp(path.join(tempRoot, "wecut-export-"));
  const partial = path.join(path.dirname(request.output), `.${path.basename(request.output, path.extname(request.output))}.${process.pid}.part.mp4`);
  try {
    for (const item of project.media) {
      if (project.clips.some((clip) => clip.media === item.id) && !fs.existsSync(item.path)) throw new ExportJobError(`원본 영상이 없어요: ${item.path}`, "MISSING");
    }
    let subtitleTrack = null;
    if (request.subtitleFrames?.length) {
      const blank = path.join(work, "blank.png");
      await media.blankPng(blank, project.output.width, project.output.height);
      const frames = [];
      for (const [index, frame] of request.subtitleFrames.entries()) {
        const file = path.join(work, `sub${String(index).padStart(5, "0")}.png`);
        await fs.promises.writeFile(file, Buffer.from(frame.png));
        frames.push({ start: frame.start, end: frame.end, file });
      }
      const total = project.clips.reduce((sum, clip) => sum + clip.out - clip.in, 0);
      subtitleTrack = path.join(work, "subtitles.ffconcat");
      await fs.promises.writeFile(subtitleTrack, subtitleConcat(frames, blank, total));
    }
    const overlays = [];
    for (const [index, item] of (request.overlays || []).entries()) {
      let file = item.file;
      if (item.png) {
        file = path.join(work, `overlay${index}.png`);
        await fs.promises.writeFile(file, Buffer.from(item.png));
      }
      if (!file || !fs.existsSync(file)) continue;
      overlays.push({ ...item, png: undefined, file });
    }
    let encoder = request.encoder && request.encoder !== "auto" ? request.encoder : await media.detectEncoder();
    const attempt = async (chosen) => {
      const plan = buildExportPlan({ project, output: partial, subtitleTrack, overlays, encoder: chosen, quality: request.quality || "normal" });
      const filterFile = path.join(work, "filter.txt");
      await fs.promises.writeFile(filterFile, plan.filter);
      const args = plan.args.map((arg) => (arg === "%FILTER%" ? filterFile : arg));
      await runFfmpeg(args, plan.duration, { onProgress, signal });
    };
    try {
      await attempt(encoder);
    } catch (error) {
      if (error.code === "CANCELLED") throw error;
      // 소리 고르게(loudnorm)는 아주 짧은 완전 무음에서 NaN을 낸다: 그때는 고르게 맞추지 않고 다시
      if (project.audio?.normalize && /NaN/.test(error.detail || error.message)) {
        project = { ...project, audio: { ...project.audio, normalize: false } };
        onProgress?.(0);
        await attempt(encoder);
      } else {
        // 그래픽 카드 인코더가 도중에 실패하면 CPU 인코더로 다시
        if (encoder === "libx264") throw error;
        encoder = "libx264";
        onProgress?.(0);
        await attempt(encoder);
      }
    }
    await fs.promises.rm(request.output, { force: true }).catch(() => {});
    await fs.promises.rename(partial, request.output);
    return { path: request.output, encoder };
  } finally {
    fs.promises.rm(partial, { force: true }).catch(() => {});
    fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
  }
};

const runFfmpeg = (args, duration, { onProgress, signal }) =>
  new Promise((resolve, reject) => {
    const child = spawn(media.ffmpegPath(), args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    let buffer = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text) => {
      buffer += text;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop();
      for (const line of lines) {
        const match = line.match(/^out_time_(?:us|ms)=(\d+)/);
        if (match && duration > 0) onProgress?.(Math.min(0.999, Number(match[1]) / 1e6 / duration));
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (text) => {
      stderr = (stderr + text).slice(-16000);
    });
    const abort = () => child.kill();
    signal?.addEventListener("abort", abort, { once: true });
    child.on("error", (error) => reject(new ExportJobError(error.code === "ENOENT" ? "ffmpeg를 찾지 못했어요. 앱을 다시 설치해 주세요." : exportErrorMessage(`${error.code || ""} ${error.message}`), "FFMPEG")));
    child.on("close", (code) => {
      signal?.removeEventListener("abort", abort);
      if (signal?.aborted) reject(new ExportJobError("내보내기를 취소했어요.", "CANCELLED"));
      else if (code === 0) {
        onProgress?.(1);
        resolve();
      } else {
        const detail = stderr.trim().split("\n").slice(-3).join(" ");
        reject(new ExportJobError(exportErrorMessage(detail), "FFMPEG", detail));
      }
    });
  });

module.exports = { exportVideo, ExportJobError };
