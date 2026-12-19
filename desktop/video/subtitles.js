// 자막: 대본에서 자막 만들기, SRT 읽고 쓰기, 자막 모양.
// 자막은 원본 시간에 붙는다: { id, media, start, end, text }. 컷을 해도 그 말에 붙어 따라간다.
import { formatSrtTime, parseTime, r3 } from "./time.js";
import { layout, nextId, outputToSource, piecesOverlap, visiblePieces } from "./timeline.js";
import { wordKept } from "./transcript.js";

/** 자막 모양 기본값. size·margin은 화면 높이에 대한 비율, outline은 글자 크기에 대한 비율 */
export const SUBTITLE_PRESETS = {
  basic: { label: "기본 (흰 글자 · 검은 테두리)", color: "#ffffff", outlineColor: "#000000", outline: 0.16, box: false, boxColor: "#000000", boxOpacity: 0.6 },
  box: { label: "상자 (반투명 검은 바탕)", color: "#ffffff", outlineColor: "#000000", outline: 0, box: true, boxColor: "#000000", boxOpacity: 0.62 },
  yellow: { label: "노랑 (예능)", color: "#ffe14d", outlineColor: "#1d1d1f", outline: 0.18, box: false, boxColor: "#000000", boxOpacity: 0.6 },
  weniv: { label: "위니브 (파란 상자)", color: "#ffffff", outlineColor: "#1b3f91", outline: 0, box: true, boxColor: "#2e6ff2", boxOpacity: 0.92 },
  clean: { label: "깔끔 (그림자만)", color: "#ffffff", outlineColor: "#000000", outline: 0.06, box: false, boxColor: "#000000", boxOpacity: 0.6 },
};

export const DEFAULT_SUBTITLE_STYLE = {
  preset: "basic",
  ...SUBTITLE_PRESETS.basic,
  label: undefined,
  size: 0.058,
  weight: 700,
  position: "bottom",
  margin: 0.075,
  maxWidth: 0.86,
};

const num = (value, fallback) => (Number.isFinite(Number(value)) && value !== null && value !== "" ? Number(value) : fallback);

export const normalizeStyle = (style = {}) => {
  const preset = SUBTITLE_PRESETS[style.preset] ? style.preset : "basic";
  const merged = { ...DEFAULT_SUBTITLE_STYLE, ...SUBTITLE_PRESETS[preset], ...style, preset };
  delete merged.label;
  merged.size = Math.min(0.2, Math.max(0.02, num(merged.size, DEFAULT_SUBTITLE_STYLE.size)));
  merged.margin = Math.min(0.45, Math.max(0, num(merged.margin, DEFAULT_SUBTITLE_STYLE.margin)));
  merged.outline = Math.min(0.4, Math.max(0, num(merged.outline, 0)));
  merged.boxOpacity = Math.min(1, Math.max(0, num(merged.boxOpacity, 0.6)));
  merged.weight = Math.min(900, Math.max(300, num(merged.weight, 700)));
  if (!["bottom", "top", "middle"].includes(merged.position)) merged.position = "bottom";
  return merged;
};

const SENTENCE_END = /[.?!。？！]$/;

const joinedLength = (words) => words.reduce((sum, word, index) => sum + word.w.length + (index ? 1 : 0), 0);

// 자막을 끊으면 어색한 자리 (한국어). "한 / 곳에", "휴가 쓴 / 사람이", "같은 / 것도"처럼 꾸미는 말과 꾸밈 받는 말 사이.
/** 앞 말에 기대는 말(의존 명사)로 시작하는 낱말: 것도·곳에·수가·때는·거예요… */
const BOUND_NOUN = /^(것|거|곳|수|때|데|줄|듯|만큼|뿐|적|바|분|채|대로|지|척|체|겸|김|탓|리)(은|는|이|가|을|를|에|에서|에게|도|만|의|로|으로|과|와|이나|나|처럼|까지|부터|이에요|예요|이야|야|입니다|이죠|죠|요|이고|고|일|인|이지|지|이라|라|들)?[.,?!]*$/;
/** 뒤 말을 꾸미는 짧은 말: 한·그·이·몇·어떤… */
const DETERMINER = /^(한|그|이|저|몇|두|세|네|첫|새|각|온|모든|어떤|이런|그런|저런|무슨|어느|여러|다른|약)$/;
/** 말이 자연스럽게 이어지는 끝: ~고·~서·~면·~는데·~지만… (여기서 끊으면 읽기 좋다) */
const CLAUSE_END = /(고|서|면|며|데|지만|니까|는데|은데|라서|해서|고요|면서|어서|아서|거든요|는데요|죠|요)[,.]?$/;

/** 낱말 a 뒤, b 앞에서 끊는 값 (작을수록 좋다) */
const breakCost = (a, b) => {
  let cost = 0;
  if (BOUND_NOUN.test(b.w)) cost += 3;
  if (DETERMINER.test(a.w)) cost += 2;
  // 꾸미는 꼴(~는·~은·~던·~ㄹ 등)로 끝나는 짧은 말 뒤도 조금 피한다 ("휴가 쓴 / 사람이")
  if (a.w.length <= 2 && /[는은던을쓴한된할될갈볼]$/.test(a.w) && !/[,.]$/.test(a.w)) cost += 1;
  if (/,$/.test(a.w)) cost -= 1.2;
  else if (CLAUSE_END.test(a.w)) cost -= 0.6;
  // 말이 쉰 곳에서 끊으면 자막이 말과 함께 바뀐다
  const gap = b.s - a.e;
  if (gap >= 0.25) cost -= 1.2;
  else if (gap >= 0.12) cost -= 0.5;
  return cost;
};

/**
 * 낱말들을 maxChars 안의 조각으로 나눈다. 조각 수는 글자 수·시간(maxDuration)으로 정하고, 조각 길이가 비슷하면서
 * 말이 쉰 곳·쉼표·이어지는 끝에서 끊고 "한 / 곳에"처럼 꾸밈 사이는 피하도록 끊을 자리를 고른다 (동적 계획법).
 */
const balancedChunks = (words, maxChars, maxDuration) => {
  const total = joinedLength(words);
  const duration = words.at(-1).e - words[0].s;
  const count = Math.min(words.length, Math.max(1, Math.ceil(total / maxChars), Math.ceil(duration / maxDuration)));
  if (count === 1) return [words];
  const n = words.length;
  const target = total / count;
  // 조각 [i, j) 의 값: 길이가 고르지 않거나 넘치면 비싸다
  const pieceCost = (i, j) => {
    const length = joinedLength(words.slice(i, j));
    const seconds = words[j - 1].e - words[i].s;
    let cost = ((length - target) / Math.max(4, target)) ** 2 * 4;
    if (length > maxChars && j - i > 1) cost += 50 + (length - maxChars);
    if (seconds > maxDuration && j - i > 1) cost += 20 + (seconds - maxDuration);
    return cost;
  };
  // best[c][j]: 앞 j 낱말을 c 조각으로 나눈 가장 작은 값
  const best = Array.from({ length: count + 1 }, () => new Float64Array(n + 1).fill(Infinity));
  const from = Array.from({ length: count + 1 }, () => new Int32Array(n + 1).fill(-1));
  best[0][0] = 0;
  for (let c = 1; c <= count; c += 1) {
    for (let j = c; j <= n - (count - c); j += 1) {
      for (let i = c - 1; i < j; i += 1) {
        if (!Number.isFinite(best[c - 1][i])) continue;
        const value = best[c - 1][i] + pieceCost(i, j) + (j < n ? breakCost(words[j - 1], words[j]) : 0);
        if (value < best[c][j]) {
          best[c][j] = value;
          from[c][j] = i;
        }
      }
    }
  }
  const chunks = [];
  for (let c = count, j = n; c > 0; c -= 1) {
    const i = from[c][j];
    chunks.unshift(words.slice(i, j));
    j = i;
  }
  return chunks;
};
const tidy = (text, keepPunctuation) => {
  let out = text.replace(/\s+/g, " ").trim();
  if (!keepPunctuation) out = out.replace(/[.,。]+$/u, "").replace(/,(?=\s|$)/g, "");
  return out;
};

/**
 * 대본으로 자막 만들기. 결과 영상에 남은 낱말만 쓰고, 한 자막은 maxChars 글자 안에서 낱말 단위로 끊는다(문장 끝에서 먼저 끊는다).
 * @param {object} project
 * @param {object} transcript { media, segments }
 * @param {{ maxChars?: number, maxDuration?: number, keepPunctuation?: boolean, from?: number, to?: number }} options from·to: 출력 시간
 * @returns {{ media, start, end, text }[]} 원본 시간
 */
export const cuesFromTranscript = (project, transcript, options = {}) => subtitlesFromTranscript(project, transcript, { ...options, clean: false }).cues;

/**
 * 대본으로 자막 만들기 + 지어낸 자막 거르기 (cleanCues). 짧은 자막을 늘리기 전에 거른다 (늘린 뒤에는 0.1초짜리가 0.7초로 보여 못 거른다).
 * @param {{ clean?: boolean } & Parameters<typeof cuesFromTranscript>[2]} options clean: 거르기 (기본 true)
 * @returns {{ cues: object[], removed: { cue, reason }[], trimmed: { before, after }[] }}
 */
export const subtitlesFromTranscript = (project, transcript, { maxChars = 20, maxDuration = 6, keepPunctuation = false, from = 0, to = Infinity, clean = true } = {}) => {
  const laid = layout(project);
  const cues = [];
  for (const segment of transcript.segments) {
    const words = segment.words.filter((word) => wordKept(laid, transcript.media, word));
    if (!words.length) continue;
    const pieces = visiblePieces(laid, { media: transcript.media, start: words[0].s, end: words.at(-1).e });
    if (!pieces.length || !piecesOverlap(pieces, from, to)) continue;
    // 문장(마침표·물음표·느낌표)별로 모은 뒤, 긴 문장은 비슷한 길이로 나눈다 (꼬리 낱말 하나만 남지 않게)
    const sentences = [];
    let sentence = [];
    for (const word of words) {
      sentence.push(word);
      if (SENTENCE_END.test(word.w)) {
        sentences.push(sentence);
        sentence = [];
      }
    }
    if (sentence.length) sentences.push(sentence);
    for (const group of sentences) {
      for (const chunk of balancedChunks(group, maxChars, maxDuration)) {
        cues.push({ media: transcript.media, start: chunk[0].s, end: chunk.at(-1).e, text: tidy(chunk.map((word) => word.w).join(" "), keepPunctuation) });
      }
    }
  }
  // 아주 짧게 남은 꼬리는 앞 자막에 붙인다
  const merged = [];
  for (const cue of cues) {
    const last = merged.at(-1);
    if (last && last.media === cue.media && cue.text.length <= 3 && cue.start - last.end < 0.3 && (last.text.length + cue.text.length + 1) <= maxChars * 1.3) {
      last.end = cue.end;
      last.text = `${last.text} ${cue.text}`;
    } else merged.push({ ...cue });
  }
  const cleaned = clean ? cleanCues(merged.filter((cue) => cue.text)) : { cues: merged.filter((cue) => cue.text), removed: [], trimmed: [] };
  const list = cleaned.cues;
  // 너무 짧게 보이는 자막은 다음 자막 전까지 조금 늘린다
  const shown = list.map((cue, index) => {
    const next = list[index + 1];
    const limit = next && next.media === cue.media ? next.start : cue.end + 0.5;
    const end = cue.end - cue.start < 0.7 ? Math.min(cue.start + 0.7, Math.max(cue.end, limit)) : cue.end;
    return { ...cue, start: r3(cue.start), end: r3(end) };
  });
  return { cues: shown, removed: cleaned.removed, trimmed: cleaned.trimmed };
};

// ── 음성 인식이 지어낸 자막 거르기 ──
// 게임·음악 소리가 섞인 녹화에서 whisper는 같은 문장을 0.1~0.7초 길이로 여러 번 내거나, 효과음을 "으으읍", "뾰~"처럼 받아 적거나,
// 낱말 하나를 10초 넘게 늘린다. 실제 '한칸 업데이트' 편집(자막 214개)에서 31개를 지우고 여러 개를 고쳐야 했다.

const bare = (text) => String(text).replace(/[\s.,!?~…·"'“”‘’()\-♪]/g, "");
/** 감탄사·소리 흉내만 있는 글 (말이 아니다) */
const NOISE_ONLY = /^(음|으|읍|흠|흐|헉|어|아|오|우|와|워|에|엥|으음|뾰|쀼|뿅|휴|후|허|크|킁|쿵|탁|딱|쾅|퍽|윽|악|앗|엇|흡|읏|힉|끙|하|헤|히|호)+$/;
/** 한 사람이 말할 수 있는 빠르기 (초당 글자). 빠른 말도 초당 9자 안팎이다 */
const MAX_CHARS_PER_SECOND = 14;

/**
 * 자막 후보에서 지어낸 것을 거른다 (원본 시간, 원본별 시간 순으로 준다).
 * - 소리: 감탄사·소리 흉내뿐인 자막
 * - 너무 짧음: 1초 안에 사람이 말할 수 없을 만큼 긴 글 (0.1초에 "네임 연습을 할 수 있어요")
 * - 되풀이: 15초 안에 앞에 나온 자막과 같은 글
 * - 너무 긴 자막: 짧은 글이 6초 넘게 보이면 끝을 당긴다 (지우지 않는다)
 * @param {{ media, start, end, text }[]} cues
 * @returns {{ cues: object[], removed: { cue: object, reason: string }[], trimmed: object[] }}
 */
export const cleanCues = (cues) => {
  const out = [];
  const removed = [];
  const trimmed = [];
  const recent = new Map(); // 원본별: 글 → 마지막으로 남긴 시각
  for (const cue of cues) {
    const text = bare(cue.text);
    const duration = cue.end - cue.start;
    let reason = null;
    if (!text || NOISE_ONLY.test(text)) reason = "소리";
    else if (duration < 1 && text.length / Math.max(0.05, duration) > MAX_CHARS_PER_SECOND) reason = "너무 짧음";
    else {
      const key = `${cue.media}\u0000${text}`;
      const last = recent.get(key);
      if (last !== undefined && cue.start - last < 15) reason = "되풀이";
      else recent.set(key, cue.start);
    }
    if (reason) {
      removed.push({ cue, reason });
      continue;
    }
    // 낱말 몇 개를 10초 넘게 늘린 자막: 문장 앞(소리 크기로 다듬은 말 시작)에 맞춰 읽을 만큼만 보인다
    const limit = Math.max(1.5, text.length * 0.3 + 0.8);
    if (duration > 6 && text.length <= 12 && duration > limit * 2) {
      const next = { ...cue, end: r3(cue.start + limit) };
      trimmed.push({ before: cue, after: next });
      out.push(next);
    } else out.push(cue);
  }
  return { cues: out, removed, trimmed };
};

/** 걸러 낸 까닭별 개수 글: "되풀이 4, 소리 3" */
export const describeCleaning = ({ removed, trimmed }) => {
  const counts = {};
  for (const item of removed) counts[item.reason] = (counts[item.reason] || 0) + 1;
  const parts = Object.entries(counts).map(([reason, count]) => `${reason} ${count}`);
  if (trimmed.length) parts.push(`길이 줄임 ${trimmed.length}`);
  return parts.join(", ");
};

/**
 * 자막 글 찾아 바꾸기 ("헬크" → "헐크")
 * @param {{ id, text }[]} subtitles
 * @param {{ find: string, replace: string, regex?: boolean, wholeWord?: boolean, ignoreCase?: boolean, ids?: Set<number> }} options
 * @returns {{ subtitles: object[], changed: { id, before, after }[] }}
 */
export const replaceInCues = (subtitles, { find, replace = "", regex = false, wholeWord = false, ignoreCase = false, ids = null }) => {
  if (!find) throw new Error("find에 찾을 글을 주세요.");
  const escaped = regex ? find : String(find).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // 한글 낱말 경계: 앞뒤가 글자(한글·영문·숫자)가 아닐 때만 (조사가 붙은 "헬크가"는 바꾸지 않으려면 wholeWord를 끈다)
  const source = wholeWord ? `(?<![\\p{L}\\p{N}])(?:${escaped})(?![\\p{L}\\p{N}])` : escaped;
  let pattern;
  try {
    pattern = new RegExp(source, `gu${ignoreCase ? "i" : ""}`);
  } catch (error) {
    throw new Error(`find 정규식이 잘못됐어요: ${error.message}`);
  }
  const changed = [];
  const emptied = [];
  const next = subtitles.map((cue) => {
    if (ids && !ids.has(cue.id)) return cue;
    // 정규식이 아니면 바꿀 글의 $&·$$ 등을 특수 기호로 읽지 않는다
    const replaced = regex ? cue.text.replace(pattern, replace) : cue.text.replace(pattern, () => replace);
    if (replaced === cue.text) return cue;
    // 바꾼 글이 비면 빈 자막이 남지 않도록 그 자막은 그대로 두고 따로 알린다
    if (!replaced.trim()) {
      emptied.push({ id: cue.id, before: cue.text });
      return cue;
    }
    const after = replaced.trim();
    if (after === cue.text) return cue;
    changed.push({ id: cue.id, before: cue.text, after });
    return { ...cue, text: after };
  });
  return { subtitles: next, changed, emptied };
};

/** 글을 나눌 자리: at(글자 번호) 가까운 띄어쓰기, 없으면 그 자리 그대로 */
export const textSplitIndex = (text, at) => {
  const value = String(text);
  const target = Math.max(1, Math.min(value.length - 1, Math.round(at)));
  let best = -1;
  for (let i = 1; i < value.length; i += 1) if (/\s/.test(value[i]) && (best < 0 || Math.abs(i - target) < Math.abs(best - target))) best = i;
  return best > 0 && Math.abs(best - target) <= Math.max(3, value.length * 0.25) ? best : target;
};

/**
 * 자막 하나를 둘로 나눈다 (원본 시간 split에서, 글은 index 자리에서).
 * @returns {{ subtitles, first, second }}
 */
export const splitCue = (subtitles, id, split, index) => {
  const cue = subtitles.find((item) => item.id === id);
  if (!cue) throw new Error(`자막 [${id}]이(가) 없어요.`);
  if (!(split > cue.start + 0.05 && split < cue.end - 0.05)) throw new Error("나눌 시각이 자막 안쪽이어야 해요 (양끝에서 0.05초 넘게).");
  const head = cue.text.slice(0, index).trim();
  const tail = cue.text.slice(index).trim();
  if (!head || !tail) throw new Error("나누면 한쪽 글이 비어요. 글 가운데에서 나눠 주세요.");
  const first = { ...cue, end: r3(split), text: head };
  const second = { ...cue, id: nextId(subtitles), start: r3(split), text: tail };
  const next = subtitles.flatMap((item) => (item.id === id ? [first, second] : [item]));
  return { subtitles: next.sort((a, b) => a.media.localeCompare(b.media) || a.start - b.start), first, second };
};

/**
 * 같은 원본에 붙은 자막들을 하나로 합친다 (글은 띄어 이어 붙이고, 시간은 원본의 처음부터 끝까지). 번호는 가장 앞 자막의 것을 쓴다.
 * 자막은 원본 시간에 붙어 있어서, 합친 원본 구간이 다른 내용을 덮으면 합치지 않는다:
 * - 그 원본 구간에 다른 자막이 있으면 (AI가 사이를 건너뛰고 둘을 고른 경우)
 * - laid를 주면, 합친 자막이 결과 영상에서 고른 자막들 사이 말고 다른 곳까지 보이게 되면
 *   (클립 순서를 바꾸거나 복제해 화면에서는 이웃이지만 원본에서는 떨어진 두 자막: 원본 0.5–59.5초짜리 자막이 되면 안 된다)
 * @returns {{ subtitles, merged }}
 */
export const mergeCues = (subtitles, ids, laid = null) => {
  const wanted = new Set(ids);
  const cues = subtitles.filter((cue) => wanted.has(cue.id)).sort((a, b) => a.start - b.start);
  if (cues.length < 2) throw new Error("합칠 자막을 두 개 넘게 주세요.");
  if (new Set(cues.map((cue) => cue.media)).size > 1) throw new Error("다른 영상에 붙은 자막끼리는 합칠 수 없어요.");
  const merged = { ...cues[0], start: cues[0].start, end: Math.max(...cues.map((cue) => cue.end)), text: cues.map((cue) => cue.text.trim()).filter(Boolean).join(" ") };
  if (laid) {
    const own = cues.flatMap((cue) => visiblePieces(laid, cue));
    for (const piece of visiblePieces(laid, merged)) {
      const inside = own.filter((item) => item.end > piece.start + 0.01 && item.start < piece.end - 0.01);
      const covered = inside.length && Math.min(...inside.map((item) => item.start)) <= piece.start + 0.05 && Math.max(...inside.map((item) => item.end)) >= piece.end - 0.05;
      if (!covered) throw new Error("두 자막이 원본 영상에서는 떨어져 있어요 (클립 순서를 바꾸거나 복제한 자리). 합치면 그 사이 장면에도 자막이 나와서 합치지 않았어요.");
    }
  }
  // 사이에 있는 다른 자막 (잘려서 화면에 전혀 안 보이는 자막은 사이로 치지 않는다: NG 문장을 잘라 낸 뒤 앞뒤 자막을 합치는 경우)
  const between = subtitles.filter(
    (cue) => !wanted.has(cue.id) && cue.media === merged.media && cue.start < merged.end - 0.01 && cue.end > merged.start + 0.01 && (!laid || visiblePieces(laid, cue).length)
  );
  if (between.length) {
    const quote = (text) => `"${text.length > 12 ? `${text.slice(0, 12)}…` : text}"`;
    throw new Error(`사이에 다른 자막 ${between.map((cue) => `[${cue.id}] ${quote(cue.text)}`).join(", ")}이(가) 있어서 합치면 그 자막을 덮어요. 바로 이웃한 자막끼리 합쳐 주세요.`);
  }
  const next = subtitles.filter((cue) => !wanted.has(cue.id) || cue.id === merged.id).map((cue) => (cue.id === merged.id ? merged : cue));
  return { subtitles: next, merged };
};

/** 자막 목록에 번호를 붙여 더한다 */
export const addCues = (subtitles, cues) => {
  let id = nextId(subtitles);
  const added = cues.map((cue) => ({ id: id++, media: cue.media, start: r3(cue.start), end: r3(cue.end), text: String(cue.text) }));
  return { subtitles: [...subtitles, ...added].sort((a, b) => a.media.localeCompare(b.media) || a.start - b.start), added };
};

/**
 * 출력 시간으로 준 자막 → 원본 시간 자막들 (컷을 걸치면 원본별로 나뉜다)
 */
export const cuesFromOutput = (project, items) =>
  items.flatMap((item) => {
    const start = parseTime(item.start, "start");
    const end = parseTime(item.end, "end");
    if (end <= start) throw new Error(`자막 '${item.text}'의 끝(${end})이 시작(${start})보다 앞이에요.`);
    // 클립 경계에 걸친 0.05초 미만 부스러기는 버린다 (다른 조각이 있을 때)
    const pieces = outputToSource(project, start, end);
    const kept = pieces.filter((piece) => piece.end - piece.start >= 0.05);
    return (kept.length ? kept : pieces).map((piece) => ({ media: piece.media, start: piece.start, end: piece.end, text: String(item.text ?? "") }));
  });

/**
 * 자막이 결과 영상에서 보이는 자리들 (출력 시간 순)
 * @returns {{ id, text, start, end }[]}
 */
export const visibleCues = (project, laid = layout(project)) =>
  project.subtitles
    .flatMap((cue) => visiblePieces(laid, cue).map((piece) => ({ id: cue.id, text: cue.text, start: piece.start, end: piece.end })))
    .sort((a, b) => a.start - b.start || a.id - b.id);

/**
 * 내보내기용 자막 장면: 출력 시간을 바뀌는 자리마다 나눠, 그 사이에 보이는 자막들
 * @returns {{ start, end, cues: { id, text }[] }[]}
 */
export const subtitleFrames = (project) => {
  const cues = visibleCues(project);
  const points = [...new Set(cues.flatMap((cue) => [cue.start, cue.end]))].sort((a, b) => a - b);
  const frames = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const start = points[i];
    const end = points[i + 1];
    if (end - start < 0.001) continue;
    const active = cues.filter((cue) => cue.start <= start + 1e-6 && cue.end >= end - 1e-6);
    if (active.length) frames.push({ start, end, cues: active.map(({ id, text }) => ({ id, text })) });
  }
  return frames;
};

/** SRT 쓰기 (결과 영상 시간) */
export const toSrt = (project) =>
  visibleCues(project)
    // 자막 안의 빈 줄은 SRT에서 블록 구분이라 한 줄바꿈으로 줄이고, 글이 빈 자막은 건너뛴다
    .map((cue) => ({ ...cue, text: String(cue.text ?? "").replace(/\r\n?/g, "\n").split("\n").map((line) => line.trim()).filter(Boolean).join("\n").replace(/&(?=(?:#\d|#x[0-9a-f]|amp;|lt;|gt;|quot;|apos;|nbsp;))/gi, "&amp;") }))
    .filter((cue) => cue.text)
    .map((cue, index) => `${index + 1}\n${formatSrtTime(cue.start)} --> ${formatSrtTime(cue.end)}\n${cue.text}\n`)
    .join("\n");

// SRT 글꼴·굵기 같은 알려진 태그만 지운다 (글 속 'a<b and c>d'는 그대로 둔다)
const SRT_TAGS = /<\/?(?:i|b|u|s|em|strong|ruby|rt)>|<\/?(?:font|c|v|lang)(?:[\s.][^<>]*)?>/gi;

const SRT_BREAK = /<br\s*\/?>/gi;
// ASS식 꾸밈({\an8}, {\pos(10,20)}, {\i1})
// 알려진 태그로만 이뤄진 {…}만 지운다. 글 속 {\n}·{\d+} 같은 것은 그대로 둔다
const ASS_NUM = "-?\\d*\\.?\\d*";
const ASS_TAG = `\\\\(?:(?:an|a|fscx|fscy|fsp|fs|frx|fry|frz|fr|fax|fay|fe|xbord|ybord|bord|xshad|yshad|shad|be|blur|kf|ko|k|K|q|p)${ASS_NUM}|(?:[1-4]?c|[1-4]a|alpha)(?:&H[0-9a-f]*&?)?|[ibus][01]?|fn[^\\\\{}]*|r[^\\\\{}]*|(?:pos|move|org|fade?|i?clip)\\([^()]*\\)|t\\((?:[^()]|\\([^()]*\\))*\\))`;
const SRT_ASS = new RegExp(`\\{(?:${ASS_TAG})+\\}`, "gi");
const SRT_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decodeEntities = (text) => text.replace(/&(?:#(\d{1,6})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos|nbsp));/gi, (whole, dec, hex, name) => {
  if (name) return SRT_ENTITIES[name.toLowerCase()];
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
});
const cleanSrtText = (text) =>
  decodeEntities(text.replace(SRT_BREAK, "\n").replace(SRT_ASS, "").replace(SRT_TAGS, ""))
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .join("\n");

/** SRT 읽기 → { items: [{ start, end, text }] (결과 영상 시간), skipped: 글이 비어 건너뛴 블록 수 } */
export const parseSrtWithSkips = (text) => {
  let skipped = 0;
  const blocks = String(text).replace(/^﻿/, "").replace(/\r\n?/g, "\n").split(/\n{2,}/);
  const items = [];
  for (const block of blocks) {
    const lines = block.split("\n").filter((line) => line.trim() !== "");
    const timeIndex = lines.findIndex((line) => line.includes("-->"));
    if (timeIndex < 0) continue;
    const [from, to] = lines[timeIndex].split("-->").map((part) => part.trim().split(/\s+/)[0]);
    try {
      const item = { start: parseTime(from), end: parseTime(to), text: cleanSrtText(lines.slice(timeIndex + 1).join("\n")) };
      if (item.text) items.push(item);
      else skipped += 1;
    } catch {
      // 읽지 못한 줄은 건너뛴다
    }
  }
  return { items, skipped };
};

/** SRT 읽기 → [{ start, end, text }] (결과 영상 시간) */
export const parseSrt = (text) => parseSrtWithSkips(text).items;
