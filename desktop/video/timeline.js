// 타임라인 계산.
//
// 프로젝트의 영상 줄은 클립 목록이다: 클립 하나는 원본 영상(media)의 in~out 구간이고, 차례대로 이어 붙인 것이 결과 영상이다.
// 결과 영상의 시간을 "출력 시간", 원본 파일 안의 시간을 "원본 시간"이라 부른다.
// 자막·캐릭터는 원본 시간에 붙어 있어서(그 말·그 장면에 붙는다) 컷을 해도 저절로 따라오고, 잘린 곳에 있던 부분은 보이지 않는다.
import { EPS, r3 } from "./time.js";

/** 클립마다 출력 시간 자리(start~end)를 붙인다 */
export const layout = (project) => {
  let t = 0;
  return project.clips.map((clip, index) => {
    const length = clip.out - clip.in;
    const item = { ...clip, index, start: t, end: t + length };
    t += length;
    return item;
  });
};

export const totalDuration = (project) => project.clips.reduce((sum, clip) => sum + (clip.out - clip.in), 0);

/**
 * 출력 시간 t가 놓인 클립과 원본 시간. 맨 끝(t = 길이)은 마지막 클립의 끝이다.
 * @returns {{ clip, index: number, src: number } | null}
 */
export const locate = (project, t, laid = layout(project)) => {
  if (!laid.length) return null;
  for (let index = 0; index < laid.length; index += 1) {
    const clip = laid[index];
    if (t < clip.end - EPS || index === laid.length - 1) {
      const offset = Math.min(Math.max(t - clip.start, 0), clip.out - clip.in);
      return { clip, index, src: clip.in + offset };
    }
  }
  return null;
};

/** 원본 시간 → 그 장면이 보이는 출력 시간들 (잘렸으면 빈 배열) */
export const sourceToOutput = (project, media, src, laid = layout(project)) =>
  laid.filter((clip) => clip.media === media && src >= clip.in - EPS && src < clip.out + EPS).map((clip) => clip.start + (src - clip.in));

const mergePieces = (pieces) => {
  const sorted = [...pieces].sort((a, b) => a.start - b.start);
  const merged = [];
  for (const piece of sorted) {
    const last = merged.at(-1);
    if (last && piece.start <= last.end + 2 * EPS) last.end = Math.max(last.end, piece.end);
    else merged.push({ ...piece });
  }
  return merged;
};

/**
 * 원본 시간에 붙은 것(자막·캐릭터 { media, start, end })이 결과 영상에서 보이는 출력 구간들
 * @returns {{ start: number, end: number }[]}
 */
export const visiblePieces = (laid, item) => {
  const pieces = [];
  for (const clip of laid) {
    if (clip.media !== item.media) continue;
    const from = Math.max(item.start, clip.in);
    const to = Math.min(item.end, clip.out);
    if (to - from > EPS) pieces.push({ start: clip.start + (from - clip.in), end: clip.start + (to - clip.in) });
  }
  return mergePieces(pieces);
};

/**
 * 출력 구간 → 원본 구간들. 같은 원본에서 앞으로 이어지는 클립은 한 구간으로 합친다(사이의 잘린 곳은 어차피 안 보인다).
 * @returns {{ media: string, start: number, end: number }[]}
 */
export const outputToSource = (project, a, b, laid = layout(project)) => {
  const pieces = [];
  for (const clip of laid) {
    const from = Math.max(a, clip.start);
    const to = Math.min(b, clip.end);
    if (to - from <= EPS) continue;
    const start = clip.in + (from - clip.start);
    const end = clip.in + (to - clip.start);
    const last = pieces.at(-1);
    if (last && last.media === clip.media && start >= last.end - EPS) last.end = end;
    else pieces.push({ media: clip.media, start, end });
  }
  return pieces;
};

/** 새 번호 (목록의 가장 큰 번호 + 1) */
export const nextId = (items) => items.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;

/** 너무 짧은 조각은 버린다 (컷 사이에 남는 부스러기) */
export const MIN_CLIP = 0.04;

/**
 * 구간 빼기: [from, to]에서 ranges를 뺀 나머지
 * @param {{ start: number, end: number }[]} ranges
 */
export const subtractRanges = (from, to, ranges) => {
  let rest = [{ start: from, end: to }];
  for (const range of ranges) {
    const next = [];
    for (const piece of rest) {
      if (range.end <= piece.start + EPS || range.start >= piece.end - EPS) {
        next.push(piece);
        continue;
      }
      if (range.start > piece.start + EPS) next.push({ start: piece.start, end: range.start });
      if (range.end < piece.end - EPS) next.push({ start: range.end, end: piece.end });
    }
    rest = next;
  }
  return rest;
};

/** 클립 하나를 원본 구간 조각들로 다시 만든다. 첫 조각은 원래 번호를 쓴다 */
const rebuildClip = (clip, pieces, takeId) =>
  pieces
    .filter((piece) => piece.end - piece.start >= MIN_CLIP)
    .map((piece, index) => ({ ...clip, id: index === 0 ? clip.id : takeId(), in: r3(piece.start), out: r3(piece.end) }));

const idTaker = (clips) => {
  let next = nextId(clips);
  return () => next++;
};

/**
 * 출력 구간들을 잘라 낸다 (결과 영상에서 빠지고 뒤가 당겨진다)
 * @param {{ start: number, end: number }[]} ranges 출력 시간
 */
export const cutOutputRanges = (project, ranges) => {
  const laid = layout(project);
  const takeId = idTaker(project.clips);
  const clips = laid.flatMap((clip) => {
    const local = ranges
      .map((range) => ({ start: clip.in + (Math.max(range.start, clip.start) - clip.start), end: clip.in + (Math.min(range.end, clip.end) - clip.start) }))
      .filter((range) => range.end - range.start > EPS);
    if (!local.length) return [stripLayout(clip)];
    return rebuildClip(stripLayout(clip), subtractRanges(clip.in, clip.out, local), takeId);
  });
  return { ...project, clips };
};

/**
 * 원본 구간들을 잘라 낸다 (그 원본을 쓰는 모든 클립에서). 무음 자르기·대본으로 자르기가 쓴다.
 * @param {string} media
 * @param {{ start: number, end: number }[]} ranges 원본 시간
 */
export const cutSourceRanges = (project, media, ranges) => {
  const takeId = idTaker(project.clips);
  const clips = project.clips.flatMap((clip) => (clip.media === media ? rebuildClip(clip, subtractRanges(clip.in, clip.out, ranges), takeId) : [clip]));
  return { ...project, clips };
};

const stripLayout = ({ index: _index, start: _start, end: _end, ...clip }) => clip;

/** 출력 시간 t에서 클립을 둘로 나눈다 (이미 경계면 그대로) */
export const splitAt = (project, t) => {
  const laid = layout(project);
  const takeId = idTaker(project.clips);
  const clips = [];
  for (const clip of laid) {
    const plain = stripLayout(clip);
    if (t > clip.start + MIN_CLIP && t < clip.end - MIN_CLIP) {
      const cut = r3(clip.in + (t - clip.start));
      clips.push({ ...plain, out: cut }, { ...plain, id: takeId(), in: cut });
    } else clips.push(plain);
  }
  return { ...project, clips };
};

/**
 * 출력 구간의 음량을 바꾼다. 구간 경계에서 클립을 나눈 뒤 안쪽 클립의 gain(dB)·muted를 고친다.
 * @param {{ gain?: number, muted?: boolean }} change
 */
export const setAudio = (project, a, b, change) => {
  let next = splitAt(splitAt(project, a), b);
  const laid = layout(next);
  const clips = laid.map((clip) => {
    const plain = stripLayout(clip);
    const middle = (clip.start + clip.end) / 2;
    if (middle < a || middle > b) return plain;
    return { ...plain, ...(change.gain !== undefined ? { gain: r3(change.gain) } : {}), ...(change.muted !== undefined ? { muted: !!change.muted } : {}) };
  });
  next = { ...next, clips };
  return mergeNeighbours(next);
};

/** 같은 원본에서 바로 이어지고 소리 설정이 같은 이웃 클립을 하나로 합친다 */
export const mergeNeighbours = (project) => {
  const clips = [];
  for (const clip of project.clips) {
    const last = clips.at(-1);
    if (last && last.media === clip.media && Math.abs(last.out - clip.in) < EPS && (last.gain || 0) === (clip.gain || 0) && !!last.muted === !!clip.muted) {
      clips[clips.length - 1] = { ...last, out: clip.out };
    } else clips.push(clip);
  }
  return { ...project, clips };
};

/**
 * 클립 가장자리 옮기기 (끌어서 다듬기). edge: "in" | "out", 원본 시간 value. 원본 길이를 넘지 않는다.
 */
export const trimClip = (project, clipId, edge, value, mediaDuration) => {
  const clips = project.clips.map((clip) => {
    if (clip.id !== clipId) return clip;
    if (edge === "in") return { ...clip, in: r3(Math.min(Math.max(0, value), clip.out - MIN_CLIP)) };
    return { ...clip, out: r3(Math.max(Math.min(mediaDuration ?? Infinity, value), clip.in + MIN_CLIP)) };
  });
  return { ...project, clips };
};

/** 클립 순서 바꾸기: toIndex는 옮긴 뒤 그 클립의 자리(0부터) */
export const moveClip = (project, clipId, toIndex) => {
  const clips = [...project.clips];
  const from = clips.findIndex((clip) => clip.id === clipId);
  if (from < 0) return project;
  const [clip] = clips.splice(from, 1);
  clips.splice(Math.max(0, Math.min(clips.length, toIndex)), 0, clip);
  return { ...project, clips };
};

/**
 * 원본 구간들을 클립으로 출력 시각 at에 끼워 넣는다 (복제·붙여넣기·잘린 곳 되살리기). at이 클립 가운데면 거기서 나눈다.
 * @param {{ media: string, in: number, out: number, gain?: number, muted?: boolean }[]} pieces
 * @returns {{ project, start: number, end: number }} 넣은 클립들이 놓인 출력 구간
 */
export const insertClips = (project, pieces, at) => {
  const total = totalDuration(project);
  const where = Math.max(0, Math.min(total, at));
  const split = splitAt(project, where);
  const laid = layout(split);
  // 끼울 자리: at보다 앞에서 끝나는 클립들 다음
  let index = laid.findIndex((clip) => clip.start >= where - 2 * EPS);
  if (index < 0) index = laid.length;
  const start = index < laid.length ? laid[index].start : total;
  const takeId = idTaker(split.clips);
  const added = pieces
    .filter((piece) => piece.out - piece.in >= MIN_CLIP)
    .map((piece) => ({
      id: takeId(),
      media: piece.media,
      in: r3(piece.in),
      out: r3(piece.out),
      ...(piece.gain ? { gain: r3(piece.gain) } : {}),
      ...(piece.muted ? { muted: true } : {}),
    }));
  const clips = [...split.clips];
  clips.splice(index, 0, ...added);
  const length = added.reduce((sum, clip) => sum + clip.out - clip.in, 0);
  return { project: { ...project, clips }, start, end: start + length, added };
};

/** 출력 구간 [a, b]를 원본 조각(클립 모양, 음량 포함)으로 (복사할 때) */
export const piecesOf = (project, a, b, laid = layout(project)) =>
  laid.flatMap((clip) => {
    const from = Math.max(a, clip.start);
    const to = Math.min(b, clip.end);
    if (to - from < MIN_CLIP) return [];
    return [{ media: clip.media, in: r3(clip.in + (from - clip.start)), out: r3(clip.in + (to - clip.start)), ...(clip.gain ? { gain: clip.gain } : {}), ...(clip.muted ? { muted: true } : {}) }];
  });

/** 편집점(클립 경계, 처음과 끝)들: ↑·↓로 옮겨 다닌다 */
export const editPoints = (project, laid = layout(project)) => [0, ...laid.map((clip) => clip.end)];

/**
 * 가장 가까운 달라붙을 자리: 거리가 tolerance 안이면 그 자리, 없으면 null
 * @param {number[]} candidates
 */
export const snapTo = (value, candidates, tolerance) => {
  let best = null;
  for (const candidate of candidates) {
    const distance = Math.abs(candidate - value);
    if (distance <= tolerance && (best === null || distance < Math.abs(best - value))) best = candidate;
  }
  return best;
};

/**
 * 원본 구간 [start, end] → 결과 영상에 붙일 원본 조각 하나 (출력 구간 a~b가 원본 여럿·순서를 바꾼 클립에 걸치면 가장 긴 조각).
 * 클립 순서 바꾸기·복제가 들어온 뒤로 첫 조각이 경계에 걸친 0.05초짜리일 수 있다.
 * @returns {{ media, start, end } | null}
 */
export const longestSource = (project, a, b, laid = layout(project)) =>
  outputToSource(project, a, b, laid).reduce((best, piece) => (!best || piece.end - piece.start > best.end - best.start + EPS ? piece : best), null);

/** 보이는 조각들 중 하나라도 출력 구간 [from, to]에 걸치는가 (원본 순서와 화면 순서가 다를 수 있어 첫·끝 조각으로 재지 않는다) */
export const piecesOverlap = (pieces, from, to) => pieces.some((piece) => piece.end >= from && piece.start <= to);

/**
 * 출력 시각 t에 걸친(또는 가장 가까운) 조각 — 같은 원본이 여러 번 보일 때 "고른 그 조각".
 * edge: t가 새 시작이면 "start"(끝이 t보다 뒤인 조각 중 시작이 가까운 것), 새 끝이면 "end"(시작이 t보다 앞인 조각 중 끝이 가까운 것)
 */
export const pieceNear = (pieces, t, edge = null) => {
  if (!pieces.length) return null;
  if (t === undefined || t === null) return pieces[0];
  const inside = pieces.find((piece) => t >= piece.start - EPS && t <= piece.end + EPS);
  if (inside) return inside;
  const usable = edge === "end" ? pieces.filter((piece) => piece.start < t) : edge === "start" ? pieces.filter((piece) => piece.end > t) : pieces;
  const list = usable.length ? usable : pieces;
  const key = (piece) => (edge === "end" ? piece.end : piece.start);
  return list.reduce((best, piece) => (Math.abs(key(piece) - t) < Math.abs(key(best) - t) ? piece : best));
};

/**
 * 같은 원본이 결과 영상 여러 곳에 보이면 (복제·순서 바꾸기·붙여넣기) 그 사실을 한 줄로. 한 곳이면 null.
 * 자막·캐릭터·대본은 원본에 붙어 있어서 한 자리만 고치거나 지울 수 없다.
 */
export const sharedNote = (pieces, what, done = "함께 바뀌었어요") => {
  if (pieces.length < 2) return null;
  const where = pieces.slice(0, 4).map((piece) => `${fmt(piece.start)}`).join(", ") + (pieces.length > 4 ? ` 외 ${pieces.length - 4}곳` : "");
  return `${what}은(는) 복제한 클립처럼 같은 원본을 쓰는 ${pieces.length}곳(${where})에 보여서, 그 자리들도 ${done}.`;
};

const fmt = (value) => {
  const minutes = Math.floor(value / 60);
  const seconds = value - minutes * 60;
  return `${minutes}:${seconds.toFixed(2).padStart(5, "0")}`;
};

/** 원본 구간 [start, end] 중 지금 결과 영상에 남아 있는 비율 (0~1) */
export const keptRatio = (laid, media, start, end) => {
  const length = end - start;
  if (length <= EPS) return visiblePieces(laid, { media, start: start - EPS, end: end + EPS }).length ? 1 : 0;
  const pieces = visiblePieces(laid, { media, start, end });
  return Math.min(1, pieces.reduce((sum, piece) => sum + (piece.end - piece.start), 0) / length);
};
