// 프로젝트 파일(.wnv): 원본 영상은 그대로 두고 편집 내용만 적는 JSON.
//
// { format: "wecut", version: 1, media: [...], clips: [...], subtitles: [...], overlays: [...],
//   subtitleStyle, audio: { normalize, target }, output: { width, height, fps }, transcripts: { [mediaId]: 대본 } }
// 원본 영상 경로는 절대 경로와 함께 프로젝트 파일 기준 상대 경로도 적어, 폴더째 옮겨도 다시 찾는다.
import { normalizeStyle } from "./subtitles.js";
import { r3 } from "./time.js";

export const FORMAT = "wecut";
export const VERSION = 1;
export const PROJECT_EXTENSION = "wnv";
export const VIDEO_EXTENSIONS = ["mp4", "mov", "m4v", "mkv", "webm", "avi", "wmv", "mts", "m2ts", "3gp", "flv"];

export class ProjectError extends Error {}

const even = (value) => Math.max(2, Math.round(value / 2) * 2);
const OUTPUT_FPS = [24, 25, 30, 50, 60];

/** 결과 영상 크기·초당 장면: 첫 영상을 따르되 짝수 크기, 흔한 초당 장면 수로 */
export const outputFor = (info) => {
  const fps = OUTPUT_FPS.reduce((best, value) => (Math.abs(value - (info.fps || 30)) < Math.abs(best - (info.fps || 30)) ? value : best), 30);
  const width = info.width || 1920;
  const height = info.height || 1080;
  // 4K보다 크면 줄인다
  const scale = Math.min(1, 3840 / Math.max(width, height));
  return { width: even(width * scale), height: even(height * scale), fps };
};

/**
 * 원본을 화면에서 시계 방향으로 돌린 각도 (0·90·180·270). 휴대폰이 적어 둔 회전 정보는 재생기·ffmpeg가 이미 반영하므로 그 위에 더 돌린 것만 적는다.
 */
export const turnOf = (media) => ((Math.round(Number(media?.turn || 0) / 90) * 90) % 360 + 360) % 360 || 0;

/** 돌린 뒤 원본의 너비·높이 */
export const turnedSize = (media) => (turnOf(media) % 180 === 90 ? { width: media.height, height: media.width } : { width: media.width, height: media.height });

export const mediaEntry = (id, info) => ({
  id,
  path: info.path,
  name: info.name || String(info.path).split(/[\\/]/).pop(),
  duration: r3(info.duration),
  width: info.width || 0,
  height: info.height || 0,
  fps: info.fps || 0,
  hasVideo: !!info.hasVideo,
  hasAudio: !!info.hasAudio,
  size: info.size || 0,
  mtimeMs: info.mtimeMs || 0,
  // 녹화 중 표시한 구간 (MP4 장, 원본 시간)
  ...(Array.isArray(info.chapters) && info.chapters.length ? { chapters: info.chapters.map((item) => ({ start: r3(item.start), end: r3(item.end), title: String(item.title || "") })) } : {}),
});

/**
 * 영상 하나로 새 프로젝트
 * @param {{ path, name, duration, width, height, fps, hasVideo, hasAudio }} info main/media.cjs probe 결과
 */
export const createProject = (info) => {
  if (!info?.hasVideo) throw new ProjectError("영상이 들어 있는 파일만 열 수 있어요.");
  if (!(info.duration > 0)) throw new ProjectError("영상 길이를 알 수 없어요.");
  return {
    format: FORMAT,
    version: VERSION,
    media: [mediaEntry("m1", info)],
    clips: [{ id: 1, media: "m1", in: 0, out: r3(info.duration), gain: 0 }],
    subtitles: [],
    overlays: [],
    subtitleStyle: normalizeStyle({}),
    audio: { normalize: false, target: -14 },
    output: outputFor(info),
  };
};

/** 영상을 하나 더 넣는다 (맨 끝 또는 index 자리) */
export const addMedia = (project, info, index = project.clips.length) => {
  if (!info?.hasVideo) throw new ProjectError("영상이 들어 있는 파일만 넣을 수 있어요.");
  let media = project.media.find((item) => item.path === info.path);
  let next = project;
  if (!media) {
    const id = `m${project.media.reduce((max, item) => Math.max(max, Number(item.id.slice(1)) || 0), 0) + 1}`;
    media = mediaEntry(id, info);
    next = { ...project, media: [...project.media, media] };
  }
  const clipId = next.clips.reduce((max, clip) => Math.max(max, clip.id), 0) + 1;
  const clips = [...next.clips];
  clips.splice(Math.max(0, Math.min(clips.length, index)), 0, { id: clipId, media: media.id, in: 0, out: r3(media.duration), gain: 0 });
  return { project: { ...next, clips }, media };
};

const relativePath = (from, to) => {
  // 같은 드라이브·같은 뿌리일 때만 상대 경로 (브라우저에서도 돌도록 path 모듈 없이)
  const split = (value) => String(value).replace(/\\/g, "/").split("/");
  const a = split(from);
  const b = split(to);
  if (!a.length || !b.length || a[0].toLowerCase() !== b[0].toLowerCase()) return null;
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i].toLowerCase() === b[i].toLowerCase()) i += 1;
  return [...Array(a.length - i).fill(".."), ...b.slice(i)].join("/");
};

const dirOf = (filePath) => String(filePath).replace(/[\\/][^\\/]*$/, "");

/**
 * 저장할 JSON 글
 * @param {object} project
 * @param {Record<string, object>} transcripts 원본별 대본
 * @param {string|null} filePath 저장할 프로젝트 파일 경로 (상대 경로 계산)
 */
export const serializeProject = (project, transcripts = {}, filePath = null) => {
  const base = filePath ? dirOf(filePath) : null;
  const media = project.media.map((item) => ({ ...item, relativePath: base ? relativePath(base, item.path) : undefined }));
  const kept = Object.fromEntries(Object.entries(transcripts || {}).filter(([id, value]) => value && project.media.some((item) => item.id === id)));
  return `${JSON.stringify({ ...project, format: FORMAT, version: VERSION, media, transcripts: kept }, null, 1)}\n`;
};

// 시각처럼 꼭 있어야 하는 숫자: 숫자(또는 숫자 글자)가 아니면 NaN (없으면 0). '0:05'를 0으로 읽어 조용히 틀어지지 않게 한다
const strict = (value) => (value === undefined || value === null ? 0 : typeof value === "number" ? value : typeof value === "string" && value.trim() !== "" ? Number(value) : NaN);
const finite = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);

/**
 * 프로젝트 파일 읽기. 형식을 확인하고 빠진 값을 채운다.
 * @returns {{ project, transcripts }}
 */
export const parseProject = (text) => {
  let data;
  try {
    data = JSON.parse(String(text).replace(/^﻿/, ""));
  } catch {
    throw new ProjectError("wecut 프로젝트 파일이 아니에요 (JSON 형식 오류).");
  }
  if (data?.format !== FORMAT) throw new ProjectError("wecut 프로젝트 파일이 아니에요.");
  if (Number(data.version) > VERSION) throw new ProjectError("더 새로운 wecut에서 만든 프로젝트예요. 앱을 새로 설치해 주세요.");
  const media = (Array.isArray(data.media) ? data.media : []).filter((item) => item && typeof item.id === "string" && typeof item.path === "string");
  if (!media.length) throw new ProjectError("프로젝트에 원본 영상이 없어요.");
  const ids = new Set(media.map((item) => item.id));
  const list = (value) => (Array.isArray(value) ? value : []);
  let dropped = 0;
  // 읽을 수 없는 항목은 버리되 몇 개인지 센다 (열 때 알려 주기 위해)
  const keep = (items, valid) => {
    const kept = items.filter((item) => valid(item));
    dropped += items.length - kept.length;
    return kept;
  };
  // 같은 번호가 겹치면 뒤의 것에 새 번호를 준다 (번호로 클립·자막을 찾으므로)
  const uniqueIds = (items) => {
    const seen = new Set();
    let next = items.reduce((max, item) => Math.max(max, item.id), 0) + 1;
    return items.map((item) => {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        return item;
      }
      seen.add(next);
      return { ...item, id: next++ };
    });
  };
  const rawClips = list(data.clips);
  const clips = uniqueIds(
    keep(rawClips, (clip) => clip && ids.has(clip.media) && strict(clip.out) > strict(clip.in)).map((clip, index) => ({ id: finite(clip.id, index + 1), media: clip.media, in: finite(clip.in), out: finite(clip.out), gain: finite(clip.gain), ...(clip.muted ? { muted: true } : {}) })),
  );
  // 클립 목록이 없거나 하나도 읽지 못하면 열지 않는다 (그대로 저장하면 남은 편집을 덮어쓴다). 일부러 모두 지운 빈 목록은 연다.
  if (!Array.isArray(data.clips)) throw new ProjectError("프로젝트에 편집 내용(클립)이 없어요. 파일이 깨졌을 수 있어요.");
  if (rawClips.length && !clips.length) throw new ProjectError("프로젝트의 클립을 하나도 읽지 못했어요. 파일이 깨졌을 수 있어요.");
  const subtitles = uniqueIds(
    keep(list(data.subtitles), (cue) => cue && ids.has(cue.media) && strict(cue.end) > strict(cue.start)).map((cue, index) => ({ id: finite(cue.id, index + 1), media: cue.media, start: finite(cue.start), end: finite(cue.end), text: String(cue.text ?? "") })),
  );
  const overlays = uniqueIds(
    keep(list(data.overlays), (item) => item && ids.has(item.media) && ["character", "text"].includes(item.kind) && strict(item.end) > strict(item.start)).map((item, index) => ({ ...item, id: finite(item.id, index + 1), start: finite(item.start), end: finite(item.end), x: finite(item.x, 0.5), y: finite(item.y, 0.5), size: finite(item.size, 0.3) })),
  );
  const first = media[0];
  const project = {
    format: FORMAT,
    version: VERSION,
    media: media.map(({ relativePath: _relative, turn: _turn, ...item }) => ({ ...item, duration: finite(item.duration), ...(turnOf({ turn: _turn }) ? { turn: turnOf({ turn: _turn }) } : {}) })),
    clips,
    subtitles,
    overlays,
    subtitleStyle: normalizeStyle(data.subtitleStyle || {}),
    audio: { normalize: !!data.audio?.normalize, target: Math.min(-8, Math.max(-30, finite(data.audio?.target, -14))) },
    output: data.output?.width && data.output?.height ? { width: finite(data.output.width), height: finite(data.output.height), fps: finite(data.output.fps, 30) } : outputFor({ ...first, ...turnedSize(first) }),
    // 단어장: 음성 인식에 미리 알려 줄 고유명사·용어 (쉼표로 이음)
    ...(typeof data.vocabulary === "string" && data.vocabulary.trim() ? { vocabulary: data.vocabulary.trim().slice(0, 400) } : {}),
  };
  const relatives = Object.fromEntries(media.map((item) => [item.id, item.relativePath || null]));
  return { project, transcripts: data.transcripts && typeof data.transcripts === "object" ? data.transcripts : {}, relatives, dropped };
};

/** 열 때 알릴 말: 읽지 못해 건너뛴 편집이 있을 때 */
export const droppedNote = (dropped) => (dropped > 0 ? `일부 편집을 읽지 못해 ${dropped}개를 건너뛰었어요. 지금 저장하면 그 편집은 사라져요.` : null);

/**
 * 원본 영상이 프로젝트를 만들 때와 달라 보이는가. current: 지금 파일 { duration }.
 * 길이가 다르거나 클립이 실제 길이를 넘으면 말을 돌려준다.
 */
export const mediaChangeNote = (project, item, current) => {
  const duration = finite(current?.duration, 0);
  if (!duration) return null;
  const reach = project.clips.filter((clip) => clip.media === item.id).reduce((max, clip) => Math.max(max, clip.out), 0);
  const differs = finite(item.duration) > 0 && Math.abs(duration - item.duration) > 0.5;
  if (!differs && reach <= duration + 0.5) return null;
  return `원본 영상 '${String(item.name || item.path).split(/[\\/]/).pop()}'이(가) 프로젝트를 만들 때와 달라진 것 같아요. 자막과 컷 위치가 맞지 않을 수 있어요.`;
};

export const mediaById = (project, id) => project.media.find((item) => item.id === id);
