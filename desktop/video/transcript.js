// 대본(음성 인식 결과)
//
// whisper.cpp가 낸 JSON(-ojf, -dtw)을 문장(segment)·낱말(word)로 바꾸고, 소리 크기 자료로 낱말 경계를 다듬는다.
// 대본은 원본 시간에 붙는다: { media, language, model, segments: [{ id, start, end, text, words: [{ w, s, e }] }] }
// AI는 대본을 읽고 문장 번호나 낱말로 잘라 낼 곳(NG, 말 더듬기, 반복)을 고른다.
import { LEVEL_RATE, autoThreshold, voicedRatio } from "./levels.js";
import { formatTime, r3 } from "./time.js";
import { keptRatio, piecesOverlap, sourceToOutput, visiblePieces } from "./timeline.js";

const SPECIAL = /^\[_[A-Z]+/;
const PUNCT_ONLY = /^[\s.,!?~…·"'“”‘’()\-]+$/;

/** 무음에서 흔히 지어내는 문구 (조용한 곳에 있으면 버린다) */
const HALLUCINATIONS = [/시청해\s*주셔서\s*감사/, /구독.*좋아요/, /자막\s*제공/, /한글자막/, /^감사합니다\.?$/, /^MBC|KBS|SBS 뉴스/, /^\.+$/];

/**
 * whisper.cpp JSON → 문장들 (원본 시간, 초)
 * 낱말 시간: DTW 시각(t_dtw, 10ms 단위)은 낱말 안쪽 한 점이다. 이웃 낱말의 가운데를 경계로 삼고, 처음·끝은 문장 시간을 쓴다.
 * @param {object} json whisper.cpp -ojf 결과
 * @param {{ duration: number, levels?: Float32Array }} options
 */
export const parseWhisper = (json, { duration = Infinity, levels = null } = {}) => {
  const raw = Array.isArray(json?.transcription) ? json.transcription : [];
  const threshold = levels?.length ? autoThreshold(levels) : null;
  const segments = [];
  for (const item of raw) {
    let start = (item.offsets?.from ?? 0) / 1000;
    let end = (item.offsets?.to ?? 0) / 1000;
    if (start >= duration - 0.05) continue;
    end = Math.min(end, duration);
    const words = [];
    for (const token of item.tokens || []) {
      const text = String(token.text ?? "");
      if (!text || SPECIAL.test(text.trim())) continue;
      const anchor = token.t_dtw >= 0 ? token.t_dtw / 100 : ((token.offsets?.from ?? 0) + (token.offsets?.to ?? 0)) / 2000;
      const startsWord = /^\s/.test(text) || !words.length;
      // 낱말의 확신: 조각(토큰)들 중 가장 낮은 값
      const p = Number.isFinite(token.p) ? token.p : 1;
      if (PUNCT_ONLY.test(text)) {
        if (words.length) words.at(-1).w += text.trim();
        continue;
      }
      if (startsWord) words.push({ w: text.trim(), anchor, p });
      else {
        words.at(-1).w += text;
        words.at(-1).p = Math.min(words.at(-1).p, p);
      }
    }
    const text = String(item.text || "").trim();
    if (!words.length || !text) continue;
    // 낱말 경계: 이웃 기준점의 가운데
    words.forEach((word, index) => {
      word.anchor = Math.min(end, Math.max(start, word.anchor));
      if (index > 0 && word.anchor < words[index - 1].anchor) word.anchor = words[index - 1].anchor;
    });
    words.forEach((word, index) => {
      word.s = index === 0 ? start : (words[index - 1].anchor + word.anchor) / 2;
      word.e = index === words.length - 1 ? end : (word.anchor + words[index + 1].anchor) / 2;
    });
    segments.push({ start, end, text, words });
  }

  const kept = [];
  for (const segment of segments) {
    if (levels?.length) {
      refineSegment(segment, levels, threshold);
      const voiced = voicedRatio(levels, segment.start, segment.end, threshold);
      // 조용한 곳에서 지어낸 문장은 버린다
      if (voiced < 0.08 || (voiced < 0.3 && HALLUCINATIONS.some((pattern) => pattern.test(segment.text)))) continue;
    }
    const last = kept.at(-1);
    // 같은 문장이 되풀이되면(지어내기) 하나만
    if (last && last.text === segment.text && segment.start - last.end < 1) continue;
    kept.push(segment);
  }
  if (levels?.length) extendEnds(kept, levels, threshold, Math.min(duration, levels.length / LEVEL_RATE));
  return kept.map((segment, index) => ({
    id: index + 1,
    start: r3(segment.start),
    end: r3(segment.end),
    text: segment.text,
    // p: 엔진이 자신 없어 한 낱말만 적는다 (UNSURE 아래). 잘못 알아들었을 수 있는 곳을 AI·사람이 다시 들어 보게.
    words: segment.words.map((word) => ({ w: word.w, s: r3(word.s), e: r3(word.e), ...(word.p < UNSURE ? { p: Math.round(word.p * 100) / 100 } : {}) })),
  }));
};

/** 이 확신 아래의 낱말은 대본에 (?)로 보인다 */
export const UNSURE = 0.45;

/**
 * 소리 일부만 인식한 whisper 결과의 시간을 원래 영상 시간으로 옮긴다 (구간 다시 인식: 그 부분만 꺼낸 소리는 0초부터 시작한다)
 * @param {object} json whisper.cpp -ojf 결과
 * @param {number} seconds 꺼낸 소리의 시작 (원본 시간)
 */
export const shiftWhisper = (json, seconds) => {
  const ms = Math.round(seconds * 1000);
  const cs = Math.round(seconds * 100);
  const moveOffsets = (offsets) => (offsets ? { ...offsets, from: (offsets.from ?? 0) + ms, to: (offsets.to ?? 0) + ms } : offsets);
  return {
    ...json,
    transcription: (json?.transcription || []).map((item) => ({
      ...item,
      offsets: moveOffsets(item.offsets),
      tokens: (item.tokens || []).map((token) => ({ ...token, offsets: moveOffsets(token.offsets), ...(token.t_dtw >= 0 ? { t_dtw: token.t_dtw + cs } : {}) })),
    })),
  };
};

/**
 * 다시 인식할 구간을 걸친 옛 문장까지 넓힌다 (문장 가운데에서 자르면 앞뒤 낱말이 사라지거나 두 번 나온다)
 * @returns {{ start: number, end: number }}
 */
export const expandRange = (transcript, start, end) => {
  let from = start;
  let to = end;
  for (const segment of transcript?.segments || []) {
    if (segment.end > start && segment.start < end) {
      from = Math.min(from, segment.start);
      to = Math.max(to, segment.end);
    }
  }
  return { start: r3(from), end: r3(to) };
};

/**
 * 구간을 다시 인식한 문장으로 대본의 그 구간을 바꾼다. [start, end)에 걸친 옛 문장을 모두 빼고, 가운데가 그 안에 있는 새 문장을 넣은 뒤
 * 번호를 다시 매긴다. start·end는 expandRange로 넓힌 구간을 준다.
 * @returns {{ transcript: object, removed: number, added: number }}
 */
export const replaceSegments = (transcript, segments, start, end) => {
  const middle = (segment) => (segment.start + segment.end) / 2;
  const overlaps = (segment) => segment.end > start && segment.start < end;
  const kept = transcript.segments.filter((segment) => !overlaps(segment));
  const fresh = segments.filter((segment) => middle(segment) >= start && middle(segment) < end);
  const merged = [...kept, ...fresh].sort((a, b) => a.start - b.start).map((segment, index) => ({ ...segment, id: index + 1 }));
  return { transcript: { ...transcript, segments: merged }, removed: transcript.segments.length - kept.length, added: fresh.length };
};

/** 문장 앞뒤를 고를 때 "말이 끊긴 쉼"으로 보는 길이 (낱말 속 받침·된소리의 짧은 멈춤보다 길게) */
const QUIET_GAP = 0.2;

/** [from, to) 안의 조용한 묶음들 [시작, 끝) (QUIET_GAP 이상만) */
const quietRuns = (levels, threshold, from, to) => {
  const runs = [];
  const min = Math.round(QUIET_GAP * LEVEL_RATE);
  for (let x = Math.max(0, from); x < Math.min(to, levels.length); ) {
    if (levels[x] >= threshold) {
      x += 1;
      continue;
    }
    let y = x;
    while (y < Math.min(to, levels.length) && levels[y] < threshold) y += 1;
    if (y - x >= min) runs.push([x, y]);
    x = y;
  }
  return runs;
};

const lastQuietRun = (levels, threshold, from, to) => {
  const run = quietRuns(levels, threshold, from, to).at(-1);
  if (!run) return null;
  // 기준점이 쉼 안에 떨어졌으면 쉼이 실제로 끝나는 곳까지
  let y = run[1];
  while (y === to && y < levels.length && levels[y] < threshold && y - to < LEVEL_RATE) y += 1;
  return [run[0], y === to ? run[1] : y];
};

const firstQuietRun = (levels, threshold, from, to) => quietRuns(levels, threshold, from, to)[0] || null;

/**
 * 문장 끝이 아직 말소리 한가운데면(whisper가 끝을 일찍 끊었다) 다음 쉼까지 늘린다.
 * 다음 문장의 첫 낱말 기준점 전에 쉼이 나와야만 늘린다 (쉼 없이 이어지는 말은 어디가 경계인지 모른다).
 */
const extendEnds = (segments, levels, threshold, duration) => {
  const frame = (t) => Math.max(0, Math.min(levels.length, Math.round(t * LEVEL_RATE)));
  segments.forEach((segment, index) => {
    const next = segments[index + 1];
    let x = frame(segment.end);
    if (x >= levels.length || levels[Math.max(0, x - 1)] < threshold) return;
    const limit = Math.min(frame(next ? next.words[0].anchor : duration), x + Math.round(0.6 * LEVEL_RATE));
    while (x < limit && levels[x] >= threshold) x += 1;
    if (x >= limit) return;
    const end = Math.min(duration, x / LEVEL_RATE + 0.05);
    if (end <= segment.end) return;
    segment.end = end;
    segment.words.at(-1).e = end;
    if (next && next.start < end) {
      next.start = end;
      next.words[0].s = Math.max(next.words[0].s, end);
      next.words.forEach((word) => {
        word.s = Math.max(word.s, end);
        word.e = Math.max(word.e, word.s);
      });
    }
  });
};

/** 소리 크기로 문장 앞뒤와 낱말 경계를 다듬는다: 경계 근처의 조용한 틈에 맞춘다 */
const refineSegment = (segment, levels, threshold) => {
  const frame = (t) => Math.max(0, Math.min(levels.length - 1, Math.round(t * LEVEL_RATE)));
  const loud = (i) => levels[i] >= threshold;
  // whisper의 문장 시간은 이웃 문장과 맞붙어 있어(앞 문장 끝 = 이 문장 처음), 앞 문장의 마지막 소리나 쉼이 이 문장에 끼기 쉽다.
  // 문장 앞: 첫 낱말 기준점 앞에 긴 쉼(QUIET_GAP 이상)이 있으면 그 쉼이 끝나는 곳, 없으면 첫 소리 나는 곳
  const firstAnchor = segment.words[0].anchor;
  const gapBefore = lastQuietRun(levels, threshold, frame(segment.start), frame(firstAnchor));
  let i = frame(segment.start);
  while (i < frame(firstAnchor) && !loud(i)) i += 1;
  segment.start = gapBefore ? Math.max(segment.start, gapBefore[1] / LEVEL_RATE - 0.03) : Math.max(segment.start, i / LEVEL_RATE - 0.03);
  // 문장 끝: 마지막 낱말 기준점 뒤에 긴 쉼이 있으면 그 쉼이 시작하는 곳, 없으면 마지막 소리 나는 곳
  const lastAnchor = segment.words.at(-1).anchor;
  const gapAfter = firstQuietRun(levels, threshold, frame(lastAnchor) + 1, frame(segment.end));
  let j = frame(segment.end);
  while (j > frame(lastAnchor) && !loud(j)) j -= 1;
  segment.end = gapAfter ? Math.min(segment.end, gapAfter[0] / LEVEL_RATE + 0.05) : Math.min(segment.end, (j + 1) / LEVEL_RATE + 0.05);
  if (segment.end <= segment.start) segment.end = segment.start + 0.1;
  segment.words[0].s = segment.start;
  segment.words.at(-1).e = segment.end;
  // 낱말 사이: 두 기준점 사이의 가장 긴 조용한 틈
  for (let k = 0; k < segment.words.length - 1; k += 1) {
    const a = frame(segment.words[k].anchor);
    const b = frame(segment.words[k + 1].anchor);
    let best = null;
    for (let x = a; x < b; ) {
      if (loud(x)) {
        x += 1;
        continue;
      }
      let y = x;
      while (y < b && !loud(y)) y += 1;
      if (!best || y - x > best[1] - best[0]) best = [x, y];
      x = y;
    }
    if (best && best[1] - best[0] >= 4) {
      segment.words[k].e = best[0] / LEVEL_RATE;
      segment.words[k + 1].s = best[1] / LEVEL_RATE;
    }
  }
  for (const word of segment.words) {
    word.s = Math.max(segment.start, Math.min(word.s, segment.end));
    word.e = Math.max(word.s, Math.min(word.e, segment.end));
  }
};

/** 낱말이 결과 영상에 남아 있는가 (절반 넘게 남았으면) */
export const wordKept = (laid, media, word) => keptRatio(laid, media, word.s, word.e) >= 0.5;

/**
 * AI가 읽을 대본: [번호] 출력 시간  글 (잘린 낱말은 ~~ ~~)
 * @param {{ from?: number, to?: number, showCut?: boolean }} options 출력 시간 범위
 */
export const describeTranscript = (laid, transcript, { from = 0, to = Infinity, showCut = true, mediaName = "" } = {}) => {
  const lines = [];
  let shown = 0;
  let hidden = 0;
  let unsure = 0;
  for (const segment of transcript.segments) {
    const pieces = visiblePieces(laid, { media: transcript.media, start: segment.start, end: segment.end });
    if (!pieces.length) {
      hidden += 1;
      if (showCut && from <= 0 && to === Infinity) lines.push(`[${segment.id}] (모두 잘림) ~~${segment.text}~~`);
      continue;
    }
    if (!piecesOverlap(pieces, from, to)) continue;
    shown += 1;
    const parts = [];
    let cutRun = [];
    const flush = () => {
      if (cutRun.length) parts.push(`~~${cutRun.join(" ")}~~`);
      cutRun = [];
    };
    for (const word of segment.words) {
      if (wordKept(laid, transcript.media, word)) {
        flush();
        parts.push(word.p < UNSURE ? `${word.w}(?)` : word.w);
        if (word.p < UNSURE) unsure += 1;
      } else cutRun.push(word.w);
    }
    flush();
    // 순서를 바꾸거나 복제한 클립에서는 한 문장이 여러 자리에 보인다: 자리마다 적는다
    const where = pieces.map((piece) => `${formatTime(piece.start)}–${formatTime(piece.end)}`).join(", ");
    lines.push(`[${segment.id}] ${where}  ${parts.join(" ")}`);
  }
  const head = `대본${mediaName ? ` (${mediaName})` : ""}: 문장 ${transcript.segments.length}개${hidden ? `, 그중 ${hidden}개는 모두 잘림` : ""}. 시간은 편집된 결과 영상 기준, ~~ ~~는 이미 잘린 낱말.${
    unsure ? ` (?)는 엔진이 자신 없어 한 낱말(${unsure}개) — 고유명사·용어면 transcribe의 vocabulary로 단어장을 주고 from·to로 그 구간만 다시 인식할 수 있다.` : ""
  }`;
  return { text: [head, ...lines].join("\n"), shown };
};

export class TranscriptError extends Error {}

const normalize = (text) => text.replace(/[\s.,!?~…·"'“”‘’()\-]/g, "").toLowerCase();

/**
 * 문장에서 글(phrase)에 맞는 낱말들 [first, last] 찾기
 */
export const findWords = (segment, phrase) => {
  const target = normalize(phrase);
  if (!target) throw new TranscriptError("자를 글이 비었어요.");
  const words = segment.words.map((word) => normalize(word.w));
  for (let i = 0; i < words.length; i += 1) {
    let joined = "";
    for (let j = i; j < words.length; j += 1) {
      joined += words[j];
      if (joined === target) return [i, j];
      if (!target.startsWith(joined)) break;
    }
  }
  // 낱말 가운데에서 시작·끝나는 글: 그 글을 품는 가장 짧은 낱말 묶음
  for (let i = 0; i < words.length; i += 1) {
    let joined = "";
    for (let j = i; j < words.length; j += 1) {
      joined += words[j];
      if (joined.includes(target)) return [i, j];
    }
  }
  return null;
};

/**
 * 잘라 낼 원본 구간: 문장 통째(앞뒤 쉼까지, 이웃 말에는 padding을 남긴다) 또는 문장 속 낱말들
 * @returns {{ start: number, end: number }[]}
 */
export const segmentCutRanges = (transcript, ids, { padding = 0.12 } = {}) => {
  const segments = transcript.segments;
  const ranges = [];
  for (const id of ids) {
    const index = segments.findIndex((segment) => segment.id === Number(id));
    if (index < 0) throw new TranscriptError(`대본에 [${id}] 문장이 없어요. read_transcript로 번호를 확인해 주세요.`);
    const segment = segments[index];
    const previous = segments[index - 1];
    const next = segments[index + 1];
    const start = previous ? Math.min(segment.start, Math.max(previous.end + padding, segment.start - 1.5)) : Math.max(0, segment.start - 0.3);
    const end = next ? Math.max(segment.end, Math.min(next.start - padding, segment.end + 1.5)) : segment.end + 0.3;
    ranges.push({ start: r3(start), end: r3(end) });
  }
  return ranges;
};

export const wordCutRanges = (transcript, items) =>
  items.map(({ segment: id, text }) => {
    const segment = transcript.segments.find((item) => item.id === Number(id));
    if (!segment) throw new TranscriptError(`대본에 [${id}] 문장이 없어요.`);
    const found = findWords(segment, String(text || ""));
    if (!found) throw new TranscriptError(`[${id}] 문장에서 '${text}'을(를) 찾지 못했어요. 대본에 적힌 그대로 주세요.`);
    const [first, last] = found;
    return { start: r3(segment.words[first].s), end: r3(segment.words[last].e) };
  });

/** 대본에서 글 찾기 → 출력 시간 */
export const searchTranscript = (laid, transcript, query) => {
  const target = normalize(query);
  if (!target) return [];
  const hits = [];
  for (const segment of transcript.segments) {
    if (!normalize(segment.text).includes(target)) continue;
    const found = findWords(segment, query);
    const word = found ? segment.words[found[0]] : segment.words[0];
    const times = sourceToOutput({ clips: [] }, transcript.media, word.s, laid);
    hits.push({ segment, output: times[0] ?? null });
  }
  return hits;
};
