// AI 명령 (MCP 도구의 실제 일). 앱 화면이 열린 프로젝트에 이 명령을 실행해, 사용자는 바뀌는 모습을 바로 본다.
//
// runCommand(state, name, args) → { project?, text, focus?, marks?, label }
//   state: { project, transcripts: { [mediaId]: 대본 }, levels: { [mediaId]: Float32Array }, motion·brightness: { [mediaId]: Float32Array }, characters: [...], title }
//   project가 있으면 바뀐 프로젝트(실행 취소 한 단계), text는 AI에게 돌려줄 말, focus는 화면이 보여 줄 출력 구간,
//   marks는 타임라인에 잠시 칠할 출력 구간들.
// 시간은 모두 "편집된 결과 영상" 기준 초(또는 분:초)다.
import { autoThreshold, findSilences, loudness, voicedRatio } from "./levels.js";
import { findSceneChanges, findStills, meanBrightness, movingRatio, pictureEnd, STILL_RATIO } from "./motion.js";
import { characterListLines, findCharacter, missingCharacterText } from "./characters.js";
import { ANIMATIONS, DEFAULT_CHARACTER, DEFAULT_TEXT, POSITIONS, positionName, positionOf, refitOverlay, textBoxHeight } from "./overlays.js";
import { mediaById, turnedSize, turnOf } from "./project.js";
import { SUBTITLE_PRESETS, addCues, cuesFromOutput, cuesFromTranscript, normalizeStyle, visibleCues, subtitlesFromTranscript, describeCleaning, replaceInCues, splitCue, mergeCues, textSplitIndex } from "./subtitles.js";
import { formatTime, parseTime, r3, TimeError } from "./time.js";
import {
  cutOutputRanges,
  cutSourceRanges,
  insertClips,
  layout,
  locate,
  longestSource,
  moveClip,
  nextId,
  pieceNear,
  piecesOverlap,
  sharedNote,
  outputToSource,
  setAudio,
  subtractRanges,
  totalDuration,
  visiblePieces,
} from "./timeline.js";
import { describeTranscript, segmentCutRanges, TranscriptError, wordCutRanges } from "./transcript.js";

export class CommandError extends Error {}

/** 배열 항목이 모두 객체인지 확인한다 (null·숫자가 들어오면 영어 TypeError 대신 쉬운 말로 알린다) */
const requireObjects = (items) => {
  items.forEach((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) fail(`${index + 1}번째 항목이 올바르지 않아요.`);
  });
  return items;
};

const fail = (message) => {
  throw new CommandError(message);
};

const t = (value) => formatTime(value);
const span = (a, b) => `${t(a)}–${t(b)}`;
const sec = (value) => `${(Math.round(value * 10) / 10).toFixed(1)}초`;

const time = (value, label) => {
  try {
    return parseTime(value, label);
  } catch (error) {
    if (error instanceof TimeError) fail(error.message);
    throw error;
  }
};

/**
 * 도구 결과 글의 상한. Claude Code는 기본 25,000토큰을 넘는 도구 결과를 통째로 버리므로 줄 경계에서 자르고 이어 볼 곳을 알린다.
 * MCP 서버(desktop/mcp/server.cjs)도 같은 값으로 모든 도구 결과를 한 번 더 막는다.
 */
export const TEXT_LIMIT = 24000;

/**
 * 줄들을 TEXT_LIMIT 안쪽까지 담는다. 넘치면 담지 못한 첫 줄의 번호를 more()에 넘겨 이어 보는 법 한 줄을 붙인다.
 * @param {string[]} lines
 * @param {(index: number) => string} more
 */
const fitLines = (lines, more) => {
  const text = lines.join("\n");
  if (text.length <= TEXT_LIMIT) return text;
  // 안내 줄이 들어갈 자리를 남긴다
  const room = TEXT_LIMIT - 500;
  let size = 0;
  let index = 0;
  for (; index < lines.length && size + lines[index].length + 1 <= room; index += 1) size += lines[index].length + 1;
  return [...lines.slice(0, index), more(index)].join("\n");
};

/** "[번호] 0:12.30–0:15.00  글" 줄의 시작 시각 (대본·자막 줄) */
const rowStart = (line) => /^\[[^\]]+\] (\d[\d:.]*)–/.exec(line || "")?.[1] || null;

/** 대본·자막을 다 담지 못했을 때: 담지 못한 첫 줄의 시각부터 이어 읽게 한다 */
const continueFrom = (tool, lines, index, args) => {
  const next = lines.slice(index).map(rowStart).find(Boolean);
  const to = args.to !== undefined && args.to !== null && args.to !== "" ? `, to: ${JSON.stringify(args.to)}` : "";
  return next
    ? `… (길어서 여기까지 ${index}줄만 보여요. 이어 읽으려면 ${tool}({ from: "${next}"${to} })로 다시 불러 주세요. 앞 줄과 한 줄이 겹칠 수 있어요.)`
    : `… (길어서 여기까지 ${index}줄만 보여요. from·to로 범위를 좁혀 다시 불러 주세요.)`;
};

const optionalTime = (value, label, fallback) => (value === undefined || value === null || value === "" ? fallback : time(value, label));

/** 출력 범위 [from, to] (없으면 전체) */
const rangeArgs = (project, args) => {
  const total = totalDuration(project);
  const from = Math.max(0, optionalTime(args.from ?? args.start, "from", 0));
  const to = Math.min(total, optionalTime(args.to ?? args.end, "to", total));
  if (to <= from) fail(`범위가 비었어요 (${t(from)}–${t(to)}). 영상 길이는 ${t(total)}예요.`);
  return { from, to, total };
};

/** 글자 상자의 너비/높이 어림 (글꼴을 재지 않고) */
const textAspect = (text) => Math.max(1, Math.min(14, String(text ?? "").length * 0.62 + 0.8));

const mediaLabel = (project, id) => mediaById(project, id)?.name || id;

/** 클립 사이에 새로 생긴 이음매 (컷한 자리) */
const newSeams = (before, after) => {
  const key = (a, b) => `${a.media}:${a.out}|${b.media}:${b.in}`;
  const old = new Set();
  before.clips.forEach((clip, index) => {
    const next = before.clips[index + 1];
    if (next) old.add(key(clip, next));
  });
  const laid = layout(after);
  const marks = [];
  laid.forEach((clip, index) => {
    const next = laid[index + 1];
    if (next && !old.has(key(clip, next))) marks.push({ start: clip.end, end: clip.end });
  });
  return marks;
};

const transcriptFor = (state, mediaArg) => {
  const list = Object.values(state.transcripts || {}).filter(Boolean);
  if (!list.length) fail("대본이 아직 없어요. transcribe로 음성 인식을 먼저 해 주세요.");
  if (mediaArg) {
    const found = state.transcripts[mediaArg] || list.find((item) => mediaLabel(state.project, item.media) === mediaArg);
    if (!found) fail(`'${mediaArg}' 영상의 대본이 없어요.`);
    return found;
  }
  // 프로젝트에 처음 나오는 영상의 대본
  for (const clip of state.project.clips) if (state.transcripts[clip.media]) return state.transcripts[clip.media];
  return list[0];
};

/** "m2:12" 또는 12 → { transcript, id } */
const segmentRefs = (state, refs, mediaArg) => {
  const groups = new Map();
  for (const ref of refs) {
    let transcript;
    let id;
    const match = String(ref).match(/^(m\d+)[:#-](\d+)$/);
    if (match) {
      transcript = state.transcripts?.[match[1]];
      if (!transcript) fail(`${match[1]} 영상의 대본이 없어요.`);
      id = Number(match[2]);
    } else {
      transcript = transcriptFor(state, mediaArg);
      id = Number(ref);
    }
    if (!Number.isInteger(id)) fail(`문장 번호 '${ref}'을(를) 읽지 못했어요.`);
    if (!groups.has(transcript)) groups.set(transcript, []);
    groups.get(transcript).push(id);
  }
  return groups;
};

const needCharacter = (characters, query) => {
  if (!String(query || "").trim()) fail("character에 캐릭터 이름을 주세요. list_characters로 볼 수 있어요.");
  return findCharacter(characters, query) || fail(missingCharacterText(characters, query));
};

/** 보이는 자리들 (같은 원본이 순서를 바꾸거나 복제한 클립에서 여러 번 보이면 자리마다) */
const spans = (pieces) => (pieces.length ? pieces.slice(0, 4).map((piece) => span(piece.start, piece.end)).join(", ") + (pieces.length > 4 ? ` 외 ${pieces.length - 4}곳` : "") : "(잘려서 안 보임)");

const describeOverlay = (project, overlay, characters, laid) => {
  const pieces = visiblePieces(laid, overlay);
  const where = spans(pieces);
  const what = overlay.kind === "character" ? characters.find((item) => item.id === overlay.character)?.name || overlay.character : `글자 "${overlay.text}"`;
  return `[${overlay.id}] ${what} ${where}, ${POSITIONS[positionName(overlay.x, overlay.y)]}(x ${overlay.x.toFixed(2)}, y ${overlay.y.toFixed(2)}), 크기 ${Number((overlay.size * 100).toFixed(1))}%, ${ANIMATIONS[overlay.anim] || "그대로"}${overlay.flip ? ", 좌우 뒤집음" : ""}`;
};

/**
 * 출력 구간 → 그 장면에 붙일 원본 구간. 원본 여럿이나 순서를 바꾼 클립 경계에 걸치면 가장 긴 조각에 붙인다
 * (첫 조각이 경계의 0.05초짜리면 거의 안 보이는 자막·캐릭터가 된다).
 */
const anchorRange = (project, start, end) => {
  const piece = longestSource(project, start, end);
  if (!piece) fail(`${span(start, end)}에 영상이 없어요. 영상 길이는 ${t(totalDuration(project))}예요.`);
  if (piece.end - piece.start < Math.min(0.1, end - start - 1e-6)) fail(`${span(start, end)}은(는) 클립 경계에 걸쳐 한 원본 안에 0.1초도 남지 않아요. 경계 안쪽으로 옮겨 주세요.`);
  return piece;
};

/** heightOf: 크기 → 상자 높이. 글자 상자는 글자 크기보다 높아서, 크기로만 재면 큰 제목이 화면 밖으로 나간다 */
const placement = (args, defaults, aspect, frameAspect, current = null, heightOf = (size) => size) => {
  const size = args.size !== undefined ? Math.min(1, Math.max(0.02, Number(args.size) > 1 ? Number(args.size) / 100 : Number(args.size))) : current?.size ?? defaults.size;
  let x = current?.x;
  let y = current?.y;
  if (args.position) {
    const spot = positionOf(args.position, size, aspect, frameAspect, heightOf(size));
    if (!spot) fail(`position은 ${Object.keys(POSITIONS).join(", ")} 중 하나예요.`);
    ({ x, y } = spot);
  }
  if (args.x !== undefined) x = Math.min(1, Math.max(0, Number(args.x)));
  if (args.y !== undefined) y = Math.min(1, Math.max(0, Number(args.y)));
  if (x === undefined || y === undefined) ({ x, y } = positionOf(defaults.position, size, aspect, frameAspect, heightOf(size)));
  return { size: r3(size), x: r3(x), y: r3(y) };
};

const animArg = (value, fallback) => {
  if (value === undefined || value === null || value === "") return fallback;
  if (!ANIMATIONS[value]) fail(`animation은 ${Object.keys(ANIMATIONS).join(", ")} 중 하나예요.`);
  return value;
};

const colorArg = (value, label) => {
  if (value === undefined) return undefined;
  if (!/^#[0-9a-f]{6}$/i.test(String(value))) fail(`${label}은(는) "#ffffff" 같은 색으로 주세요.`);
  return String(value).toLowerCase();
};

// ── 읽기 ────────────────────────────────────────────────────────────

/** 원본의 장(녹화 중 표시) → 결과 영상 시각 (잘린 곳은 빠진다). 영상 맨 처음(0초)의 '처음' 장은 뺀다 */
const chapterMarks = (project, laid = layout(project)) =>
  project.media
    .flatMap((media) => (media.chapters || []).filter((chapter) => chapter.start > 0.05).map((chapter) => ({ media: media.id, start: chapter.start, title: chapter.title })))
    .flatMap((chapter) => {
      const clip = laid.find((item) => item.media === chapter.media && chapter.start >= item.in - 1e-6 && chapter.start < item.out);
      return clip ? [{ ...chapter, at: clip.start + (chapter.start - clip.in) }] : [];
    })
    .sort((a, b) => a.at - b.at);

const readProject = (state) => {
  const { project } = state;
  const laid = layout(project);
  const total = totalDuration(project);
  const sourceTotal = project.media.reduce((sum, item) => sum + item.duration, 0);
  const lines = [
    `프로젝트: ${state.title || "새 프로젝트"}${state.dirty ? " (저장하지 않은 편집 있음)" : ""}`,
    `결과 영상 길이: ${t(total)}${sourceTotal > total + 0.05 ? ` (원본 합계 ${t(sourceTotal)}에서 ${sec(sourceTotal - total)} 잘림)` : ""}`,
    `화면: ${project.output.width}×${project.output.height}, 초당 ${project.output.fps}장`,
    "원본 영상:",
    ...project.media.map(
      (item) =>
        `- ${item.id} ${item.name} (${t(item.duration)}, ${item.width}×${item.height}${turnOf(item) ? ` → 시계 방향 ${turnOf(item)}° 돌려 ${turnedSize(item).width}×${turnedSize(item).height}` : ""}, ${item.hasAudio ? "소리 있음" : "소리 없음"}) 대본: ${
          state.transcripts?.[item.id] ? `있음 (문장 ${state.transcripts[item.id].segments.length}개)` : "없음"
        }`
    ),
    `클립 ${laid.length}개 (결과 영상 시간 ← 원본 시간):`,
  ];
  // 녹화하면서 표시한 구간 (wecam Alt+Shift+M → MP4 장): 구간 제목을 넣을 자리 후보
  const marks = chapterMarks(project, laid);
  if (marks.length) lines.splice(lines.length - 1, 0, `녹화 중 표시한 구간 ${marks.length}개 (결과 영상 시각): ${marks.slice(0, 40).map((mark) => `${t(mark.at)} ${mark.title || "표시"}`).join(" · ")}${marks.length > 40 ? " …" : ""}`);
  const show = laid.length > 60 ? [...laid.slice(0, 40), null, ...laid.slice(-10)] : laid;
  for (const clip of show) {
    if (!clip) {
      lines.push(`  … (${laid.length - 50}개 생략)`);
      continue;
    }
    const audio = clip.muted ? " 소리 끔" : clip.gain ? ` 음량 ${clip.gain > 0 ? "+" : ""}${clip.gain}dB` : "";
    lines.push(`  [${clip.index + 1}] ${span(clip.start, clip.end)} ← ${mediaLabel(project, clip.media)} ${span(clip.in, clip.out)}${audio}`);
  }
  const cues = visibleCues(project, laid);
  lines.push(`자막: ${project.subtitles.length}개 (보이는 조각 ${cues.length}), 모양: ${SUBTITLE_PRESETS[project.subtitleStyle.preset]?.label || project.subtitleStyle.preset}, 크기 ${(project.subtitleStyle.size * 100).toFixed(1)}%, ${project.subtitleStyle.position === "top" ? "위" : project.subtitleStyle.position === "middle" ? "가운데" : "아래"} — list_subtitles로 내용 보기`);
  lines.push(project.overlays.length ? "캐릭터·글자:" : "캐릭터·글자: 없음");
  for (const overlay of project.overlays) lines.push(`  ${describeOverlay(project, overlay, state.characters || [], laid)}`);
  lines.push(`소리 고르게(라우드니스 맞춤): ${project.audio.normalize ? `켬 (${project.audio.target} LUFS)` : "끔"}`);
  return { text: lines.join("\n") };
};

const readTranscript = (state, args) => {
  const { project } = state;
  const laid = layout(project);
  const list = Object.values(state.transcripts || {}).filter((item) => item && project.media.some((media) => media.id === item.media));
  if (!list.length) return { text: "대본이 아직 없어요. transcribe로 음성 인식을 하면 문장마다 번호와 시간이 붙은 대본이 생겨요." };
  const from = optionalTime(args.from, "from", 0);
  const to = optionalTime(args.to, "to", Infinity);
  const parts = list.map((transcript) => {
    const { text } = describeTranscript(laid, transcript, { from, to, mediaName: list.length > 1 ? `${transcript.media} ${mediaLabel(project, transcript.media)}` : "" });
    return list.length > 1 ? text.replace(/^\[(\d+)\]/gm, `[${transcript.media}:$1]`) : text;
  });
  const missing = project.media.filter((media) => !state.transcripts?.[media.id]).map((media) => media.name);
  if (missing.length) parts.push(`(대본 없는 영상: ${missing.join(", ")} — transcribe로 만들 수 있어요)`);
  const lines = parts.join("\n\n").split("\n");
  return { text: fitLines(lines, (index) => continueFrom("read_transcript", lines, index, args)) };
};

const listSubtitles = (state, args) => {
  const { project } = state;
  const laid = layout(project);
  const from = optionalTime(args.from, "from", 0);
  const to = optionalTime(args.to, "to", Infinity);
  if (!project.subtitles.length) return { text: "자막이 없어요. make_subtitles(대본으로 만들기)나 add_subtitles로 넣을 수 있어요." };
  const rows = project.subtitles
    .map((cue) => ({ cue, pieces: visiblePieces(laid, cue) }))
    .sort((a, b) => (a.pieces[0]?.start ?? Infinity) - (b.pieces[0]?.start ?? Infinity))
    .filter(({ pieces }) => !pieces.length || piecesOverlap(pieces, from, to))
    .map(({ cue, pieces }) => `[${cue.id}] ${spans(pieces)}  ${cue.text.replace(/\n/g, " / ")}`);
  const lines = [`자막 ${project.subtitles.length}개 (결과 영상 시간):`, ...rows];
  return { text: fitLines(lines, (index) => continueFrom("list_subtitles", lines, index, args)) };
};

const findSilencesCommand = (state, args, { apply = false } = {}) => {
  const { project } = state;
  const { from, to } = rangeArgs(project, args);
  const minSilence = Math.max(0.2, Number(args.min_silence ?? 0.6));
  const padding = Math.min(1, Math.max(0, Number(args.padding ?? 0.15)));
  const laid = layout(project);
  const sourceWindows = outputToSource(project, from, to, laid);
  const byMedia = new Map();
  const notes = [];
  for (const media of project.media) {
    if (!laid.some((clip) => clip.media === media.id)) continue;
    if (!media.hasAudio) {
      notes.push(`${media.name}: 소리가 없어 무음을 찾을 수 없어요.`);
      continue;
    }
    const levels = state.levels?.[media.id];
    if (!levels) {
      notes.push(`${media.name}: 소리 분석이 아직 끝나지 않았어요. 잠시 뒤 다시 해 주세요.`);
      continue;
    }
    const threshold = args.threshold_db !== undefined ? Number(args.threshold_db) : autoThreshold(levels);
    // 소리 트랙이 거의 비어 있는 영상(소리 없이 녹화한 화면 등)은 통째로 잘려 버리므로 뺀다
    if (voicedRatio(levels, 0, Infinity, threshold) < 0.02) {
      notes.push(`${media.name}: 소리가 거의 없어 무음 자르기에서 뺐어요.`);
      continue;
    }
    const windows = sourceWindows.filter((piece) => piece.media === media.id);
    const ranges = findSilences(levels, { threshold, minSilence, padding })
      .flatMap((range) => windows.map((win) => ({ start: Math.max(range.start, win.start), end: Math.min(range.end, win.end) })))
      .filter((range) => range.end - range.start >= 0.05);
    // 지금 결과 영상에 보이는 부분만
    const visible = ranges.filter((range) => visiblePieces(laid, { media: media.id, ...range }).length);
    byMedia.set(media.id, { ranges: visible, threshold });
  }
  // 대본이 없으면 말소리가 있는지 모른다: 음악만 깐 영상은 음악 사이 틈이 무음으로 잡힌다
  if (byMedia.size && [...byMedia.keys()].every((id) => !state.transcripts?.[id])) {
    notes.push("대본이 없어요. 말소리 없이 음악만 깐 영상(화면 녹화·게임 녹화)이면 음악 사이 틈이 무음으로 잡히니, 무음 자르기 대신 find_stills(멈춘 화면)를 쓰세요.");
  }
  const outputRanges = [...byMedia.entries()]
    .flatMap(([media, { ranges }]) => ranges.flatMap((range) => visiblePieces(laid, { media, ...range })))
    .sort((a, b) => a.start - b.start);
  const totalCut = outputRanges.reduce((sum, range) => sum + (range.end - range.start), 0);
  const thresholds = [...byMedia.values()].map((item) => `${item.threshold}dB`).join(", ");
  if (!apply) {
    const lines = outputRanges.slice(0, 80).map((range, index) => `${index + 1}. ${span(range.start, range.end)} (${sec(range.end - range.start)})`);
    if (outputRanges.length > 80) lines.push(`… 외 ${outputRanges.length - 80}개`);
    return {
      text: [
        outputRanges.length
          ? `무음 구간 ${outputRanges.length}개, 합계 ${sec(totalCut)} (기준 ${thresholds || "-"}, ${minSilence}초 이상, 말 앞뒤 ${padding}초 남김). 결과 영상 시간:`
          : `${minSilence}초 넘는 무음이 없어요 (기준 ${thresholds || "-"}).`,
        ...lines,
        ...notes,
        outputRanges.length ? "자르려면 remove_silence를 같은 값으로 부르세요." : "",
      ]
        .filter(Boolean)
        .join("\n"),
      marks: outputRanges,
    };
  }
  if (!outputRanges.length) return { text: [`자를 무음이 없어요 (기준 ${thresholds || "-"}, ${minSilence}초 이상).`, ...notes].join("\n") };
  let next = project;
  for (const [media, { ranges }] of byMedia) if (ranges.length) next = cutSourceRanges(next, media, ranges);
  if (totalDuration(next) < 0.05) fail("영상이 모두 잘려요. 무음 기준(threshold_db)을 낮춰 주세요.");
  return {
    project: next,
    text: `무음 ${outputRanges.length}곳, ${sec(totalCut)}를 잘랐어요. 영상 길이 ${t(totalDuration(project))} → ${t(totalDuration(next))}.${notes.length ? `\n${notes.join("\n")}` : ""}`,
    marks: newSeams(project, next),
    focus: { start: from, end: Math.min(to, totalDuration(next)) },
    label: "무음 자르기",
  };
};

/** 대본의 낱말 앞뒤로 이만큼은 말하는 곳으로 본다 (멈춘 화면 자르기에서 남긴다) */
const SPEECH_PAD = 0.2;
/** 멈춘 화면의 소리가 1분에 이만큼 넘게 끊기면(0.4초 이상 쉼) 말소리로 본다. 음악은 거의 끊기지 않는다 */
const SPEECH_PAUSES_PER_MINUTE = 4;

/** 화면이 멈춘 구간 찾기·자르기 (말소리 없이 음악만 깐 화면 녹화·게임 녹화. 대본이 있으면 말하는 곳은 남긴다) */
const findStillsCommand = (state, args, { apply = false } = {}) => {
  const { project } = state;
  const { from, to, total } = rangeArgs(project, args);
  const minStill = Math.max(0.5, Number(args.min_still ?? 1.5));
  const keep = Math.min(2, Math.max(0, Number(args.keep ?? 0.3)));
  const minMotion = Math.min(10, Math.max(0, Number(args.min_motion ?? 2)));
  // 결과 영상 맨 처음·맨 끝의 멈춘 화면은 이만큼 남긴다 (여는 장면·끝 장면). 끝은 기본 2초
  const holdStart = Math.min(10, Math.max(0, Number(args.hold_start ?? 0)));
  const holdEnd = Math.min(10, Math.max(0, Number(args.hold_end ?? 2)));
  // 바뀐 점의 비율(%) 기준. 클수록 조금 움직이는 곳도 멈춘 것으로 본다
  const threshold = args.threshold_percent !== undefined ? Math.min(20, Math.max(0.01, Number(args.threshold_percent))) / 100 : STILL_RATIO;
  const laid = layout(project);
  const sourceWindows = outputToSource(project, from, to, laid);
  const byMedia = new Map();
  const notes = [];
  let twitches = 0;
  const keepSpeech = args.keep_speech !== false;
  let speechKept = 0;
  const speechLike = [];
  const soundOnly = [];
  for (const media of project.media) {
    if (!laid.some((clip) => clip.media === media.id)) continue;
    const motion = state.motion?.[media.id];
    if (!motion) {
      notes.push(`${media.name}: 화면 분석이 아직 끝나지 않았어요. 잠시 뒤 다시 해 주세요.`);
      continue;
    }
    if (!motion.length) {
      notes.push(`${media.name}: 화면을 읽지 못해 멈춘 곳을 찾을 수 없어요.`);
      continue;
    }
    const end = pictureEnd(motion);
    // 장면 없는 꼬리가 아직 결과 영상에 남아 있을 때만 알린다
    if (media.duration - end > 0.5 && visiblePieces(laid, { media: media.id, start: end, end: media.duration }).length) notes.push(`${media.name}: 화면이 원본 ${t(end)}에서 끝나고 뒤 ${sec(media.duration - end)}는 소리만 있어요 (멈춘 화면으로 봐요).`);
    const windows = sourceWindows.filter((piece) => piece.media === media.id);
    const stills = findStills(motion, { threshold, minStill, minMotion, keep, duration: media.duration });
    let ranges = stills
      .flatMap((range) => windows.map((win) => ({ start: Math.max(range.start, win.start), end: Math.min(range.end, win.end), twitches: range.twitches })))
      .filter((range) => range.end - range.start >= 0.05);
    // 강의·설명 영상은 화면이 멈춰도 말을 한다: 대본이 있으면 말하는 곳은 남기고, 없으면 말소리처럼 끊기는 소리인지 본다
    const transcript = state.transcripts?.[media.id];
    if (keepSpeech && transcript?.segments?.length) {
      const spoken = transcript.segments.flatMap((segment) => segment.words.map((word) => ({ start: word.s - SPEECH_PAD, end: word.e + SPEECH_PAD })));
      const before = ranges.reduce((sum, range) => sum + range.end - range.start, 0);
      ranges = ranges.flatMap((range) => subtractRanges(range.start, range.end, spoken).filter((piece) => piece.end - piece.start >= Math.min(minStill, range.end - range.start)).map((piece) => ({ ...piece, twitches: range.twitches })));
      const kept = before - ranges.reduce((sum, range) => sum + range.end - range.start, 0);
      if (kept > 0.05) speechKept += kept;
    } else if (keepSpeech && state.levels?.[media.id]?.length) {
      const levels = state.levels[media.id];
      const length = ranges.reduce((sum, range) => sum + range.end - range.start, 0);
      // 말은 낱말·문장 사이에 자주 쉰다 (음악은 거의 쉬지 않는다)
      const pauses = ranges.reduce((sum, range) => sum + findSilences(levels, { from: range.start, to: range.end, minSilence: 0.4, padding: 0 }).filter((gap) => gap.start > range.start + 0.01 && gap.end < range.end - 0.01).length, 0);
      const voiced = ranges.reduce((sum, range) => sum + voicedRatio(levels, range.start, range.end) * (range.end - range.start), 0);
      if (length >= 20 && voiced / length > 0.15 && pauses / (length / 60) >= SPEECH_PAUSES_PER_MINUTE) speechLike.push({ media, seconds: voiced });
      else if (length >= 5 && voiced / length > 0.5) soundOnly.push(media);
    }
    const visible = ranges.filter((range) => visiblePieces(laid, { media: media.id, ...range }).length);
    twitches += visible.reduce((sum, range) => sum + range.twitches, 0);
    byMedia.set(media.id, visible);
  }
  if (speechKept > 0) notes.push(`대본에서 말하는 곳 ${sec(speechKept)}는 화면이 멈춰도 남겼어요 (말까지 자르려면 keep_speech: false).`);
  if (speechLike.length) {
    const warning = `${speechLike.map((item) => item.media.name).join(", ")}: 멈춘 화면 중 ${sec(speechLike.reduce((sum, item) => sum + item.seconds, 0))}에 말소리처럼 자주 끊기는 소리가 있어요. 강의·설명 영상이면 멈춘 화면을 자를 때 말도 잘려요. transcribe로 대본을 먼저 만들면 말하는 곳은 남기고 잘라요 (말은 remove_silence로 다듬기). 음악·효과음뿐이면 keep_speech: false로 부르세요.`;
    if (apply) fail(warning);
    notes.push(warning);
  }
  // 배경 음악에 말소리가 섞이면 쉼으로는 알 수 없다
  if (soundOnly.length) notes.push(`${soundOnly.map((media) => media.name).join(", ")}: 대본이 없어 멈춘 화면에 말소리가 있는지는 몰라요 (소리는 계속 나요). 말하는 영상이면 transcribe를 먼저 하면 말하는 곳은 남겨요. 음악만 깐 영상이면 그대로 써도 돼요.`);
  let outputRanges = [...byMedia.entries()]
    .flatMap(([media, ranges]) => ranges.flatMap((range) => visiblePieces(laid, { media, start: range.start, end: range.end })))
    .sort((a, b) => a.start - b.start);
  // 여는 장면·끝 장면: 결과 영상의 맨 처음·맨 끝에 닿은 멈춘 구간은 앞쪽을 남긴다 (이어서 보이므로 이음매가 없다)
  const holds = [];
  outputRanges = outputRanges
    .map((range) => {
      const atEnd = range.end >= total - 0.01;
      const hold = atEnd ? holdEnd : range.start <= 0.01 ? holdStart : 0;
      if (!hold) return range;
      holds.push(atEnd ? `끝 장면 ${sec(hold)}` : `처음 ${sec(hold)}`);
      return { ...range, start: range.start + hold };
    })
    .filter((range) => range.end - range.start >= 0.05);
  const totalCut = outputRanges.reduce((sum, range) => sum + (range.end - range.start), 0);
  const rule = `${minStill}초 이상, 앞뒤 ${keep}초 남김, 바뀐 점 ${Math.round(threshold * 1000) / 10}% 미만${twitches ? `, ${minMotion}초 안의 멈칫 ${twitches}곳 포함` : ""}${holds.length ? `, ${holds.join("·")} 남김` : ""}`;
  if (!apply) {
    const lines = outputRanges.slice(0, 80).map((range, index) => `${index + 1}. ${span(range.start, range.end)} (${sec(range.end - range.start)})`);
    if (outputRanges.length > 80) lines.push(`… 외 ${outputRanges.length - 80}개`);
    return {
      text: [
        outputRanges.length ? `화면이 멈춘 구간 ${outputRanges.length}개, 합계 ${sec(totalCut)} (${rule}). 결과 영상 시간:` : `${minStill}초 넘게 멈춘 화면이 없어요 (${rule}).`,
        ...lines,
        ...notes,
        outputRanges.length ? "자르려면 remove_stills를 같은 값으로 부르세요. 일부만 자르려면 from·to를 주거나 cut의 ranges를 쓰세요." : "",
      ]
        .filter(Boolean)
        .join("\n"),
      marks: outputRanges,
    };
  }
  if (!outputRanges.length) return { text: [`자를 멈춘 화면이 없어요 (${rule}).`, ...notes].join("\n") };
  const next = cutOutputRanges(project, outputRanges);
  if (totalDuration(next) < 0.05) fail("영상이 모두 잘려요. min_still을 늘리거나 threshold_percent를 낮춰 주세요.");
  return {
    project: next,
    text: [
      `멈춘 화면 ${outputRanges.length}곳, ${sec(totalCut)}를 잘랐어요 (${rule}). 영상 길이 ${t(totalDuration(project))} → ${t(totalDuration(next))}.`,
      ...notes,
      "시간이 당겨졌으니 자막을 넣기 전에 screen_overview로 다시 보세요.",
    ].join("\n"),
    marks: newSeams(project, next),
    focus: { start: from, end: Math.min(to, totalDuration(next)) },
    label: "멈춘 화면 자르기",
  };
};

const brightnessLabel = (value) => (value < 0.2 ? "어두움" : value < 0.35 ? "조금 어두움" : value < 0.55 ? "보통" : "밝음");

/**
 * 화면 훑어보기: 결과 영상을 구간으로 나눠 움직임·밝기·원본을 보여 준다. 말소리가 없는 영상에서 장면이 바뀌는 곳(밤→낮, 영상 이음매,
 * 멈춘 곳)을 알아 자막 자리를 정할 때 쓴다.
 */
const screenOverview = (state, args) => {
  const { project } = state;
  const { from, to, total } = rangeArgs(project, args);
  const laid = layout(project);
  const length = to - from;
  const step = Math.max(2, Number(args.section ?? (length > 900 ? 30 : length > 120 ? 10 : 5)));
  const missing = project.media.filter((media) => laid.some((clip) => clip.media === media.id) && !state.motion?.[media.id]);
  if (missing.length) return { text: `화면 분석이 아직 끝나지 않았어요: ${missing.map((media) => media.name).join(", ")}. 잠시 뒤 다시 해 주세요.` };
  const lines = [
    `화면 훑어보기 (결과 영상 ${span(from, to)}, ${step}초씩). 움직임은 화면이 바뀐 장면의 비율, 밝기는 0(검정)~100(흰색).`,
    `원본: ${project.media.map((media) => `${media.id} ${media.name}`).join(", ")}`,
  ];
  let previous = null;
  const rows = [];
  for (let start = from; start < to - 0.01; start += step) {
    const end = Math.min(to, start + step);
    // 클립마다 따로 (같은 원본에서 앞으로 이어져도 사이에 잘린 곳이 보이도록)
    const pieces = laid
      .filter((clip) => clip.end > start + 1e-3 && clip.start < end - 1e-3)
      .map((clip) => ({ media: clip.media, start: clip.in + (Math.max(start, clip.start) - clip.start), end: clip.in + (Math.min(end, clip.end) - clip.start) }));
    let moving = 0;
    let lightSum = 0;
    let lit = 0;
    let dark = 0;
    for (const piece of pieces) {
      const motion = state.motion[piece.media];
      const brightness = state.brightness?.[piece.media];
      const len = piece.end - piece.start;
      moving += movingRatio(motion, piece.start, piece.end) * len;
      const shown = Math.max(0, Math.min(piece.end, pictureEnd(motion)) - piece.start);
      dark += len - shown;
      const value = shown > 0 ? meanBrightness(brightness, piece.start, piece.start + shown) : null;
      if (value !== null) {
        lightSum += value * shown;
        lit += shown;
      }
    }
    const light = lit ? lightSum / lit : null;
    const marks = [];
    const motionRatio = moving / (end - start);
    if (motionRatio < 0.05) marks.push("멈춤");
    // 파일 끝의 장면·소리 길이 차이(0.1~0.3초)는 알리지 않는다
    if (dark >= 0.5) marks.push(`화면 없음 ${sec(dark)}`);
    if (previous !== null && light !== null && Math.abs(light - previous) >= 0.08) marks.push(light > previous ? "밝아짐" : "어두워짐");
    if (light !== null) previous = light;
    const where = pieces.map((piece) => `${piece.media} ${t(piece.start)}–${t(piece.end)}`).join(" + ");
    rows.push(
      `${span(start, end)}  움직임 ${Math.round(motionRatio * 100)}% · 밝기 ${light === null ? "-" : `${Math.round(light * 100)} ${brightnessLabel(light)}`}${marks.length ? ` · ${marks.join(", ")}` : ""}  ← ${where}`
    );
  }
  lines.push(...(rows.length > 120 ? [...rows.slice(0, 120), `… (section을 늘리거나 from·to로 나눠 보세요)`] : rows));
  // 다른 영상으로 넘어가는 이음매 (장면이 크게 바뀌는 곳)
  const joins = laid.slice(1).filter((clip, index) => clip.media !== laid[index].media && clip.start >= from && clip.start <= to);
  if (joins.length) lines.push(`영상 이음매: ${joins.map((clip) => `${t(clip.start)}(${clip.media})`).join(", ")}`);
  lines.push(`결과 영상 길이 ${t(total)}. 장면을 직접 보려면 get_frames(sheet: true)로 한 장에 여러 장면을 보세요.`);
  return { text: lines.join("\n") };
};

const SCENE_KIND = { cut: "장면 바뀜", light: "밝기 바뀜", stop: "멈춤 시작", move: "다시 움직임" };

const findScenes = (state, args) => {
  const { project } = state;
  const { from, to, total } = rangeArgs(project, args);
  const laid = layout(project);
  const missing = project.media.filter((media) => laid.some((clip) => clip.media === media.id) && !state.motion?.[media.id]);
  if (missing.length) return { text: `화면 분석이 아직 끝나지 않았어요: ${missing.map((media) => media.name).join(", ")}. 잠시 뒤 다시 해 주세요.` };
  const cutLevel = args.sensitivity === "high" ? 0.18 : args.sensitivity === "low" ? 0.45 : 0.3;
  const found = [];
  for (const clip of laid) {
    if (clip.end < from || clip.start > to) continue;
    const events = findSceneChanges(state.motion[clip.media], state.brightness?.[clip.media], { cut: cutLevel, from: clip.in, to: clip.out });
    for (const event of events) {
      const at = clip.start + (event.time - clip.in);
      if (at >= from && at <= to) found.push({ ...event, at, media: clip.media, source: event.time });
    }
  }
  // 녹화하면서 표시한 곳 (MP4 장)
  for (const mark of chapterMarks(project, laid)) if (mark.at >= from && mark.at <= to) found.push({ at: mark.at, kind: "mark", change: 0, media: mark.media, source: mark.start, title: mark.title });
  // 다른 영상으로 넘어가는 이음매도 장면이 바뀌는 곳이다
  for (let index = 1; index < laid.length; index += 1) {
    const clip = laid[index];
    if (clip.media !== laid[index - 1].media && clip.start >= from && clip.start <= to) found.push({ at: clip.start, kind: "join", change: 1, media: clip.media, source: clip.in });
  }
  found.sort((a, b) => a.at - b.at);
  if (!found.length) return { text: `${span(from, to)}에서 장면이 크게 바뀌는 곳을 찾지 못했어요. sensitivity: "high"로 더 작은 바뀜도 볼 수 있어요.` };
  const describe = (item) => {
    if (item.kind === "join") return "영상 이음매";
    if (item.kind === "mark") return `녹화 중 표시${item.title ? ` "${item.title}"` : ""}`;
    if (item.kind === "cut") return `${SCENE_KIND.cut} (화면 ${Math.round(item.change * 100)}%)`;
    if (item.kind === "light") return `${item.change > 0 ? "밝아짐" : "어두워짐"} (밝기 ${item.change > 0 ? "+" : ""}${Math.round(item.change * 100)})`;
    return SCENE_KIND[item.kind];
  };
  const rows = found.slice(0, 200).map((item) => `${formatTime(item.at, 1)}  ${describe(item)}  ← ${item.media} ${formatTime(item.source, 1)}`);
  return {
    text: [
      `장면이 바뀌는 곳 ${found.length}곳 (결과 영상 ${span(from, to)}, 0.1초 단위). 구간 제목·자막을 화면에 맞출 때 이 시각을 쓰고, get_frames(times)로 앞뒤를 확인하세요.`,
      ...rows,
      ...(found.length > rows.length ? [`… 그 밖에 ${found.length - rows.length}곳 (from·to로 나눠 보세요)`] : []),
      `결과 영상 길이 ${t(total)}.`,
    ].join("\n"),
  };
};

const audioLevels = (state, args) => {
  const { project } = state;
  const laid = layout(project);
  const lines = ["소리 크기 (dBFS, 0이 가장 큼. '말소리'는 조용한 틈을 뺀 평균):"];
  const total = totalDuration(project);
  const step = Math.max(5, Number(args.section ?? (total > 600 ? 60 : total > 120 ? 20 : 10)));
  for (let start = 0; start < total - 0.01; start += step) {
    const end = Math.min(total, start + step);
    const pieces = outputToSource(project, start, end, laid);
    let energy = 0;
    let length = 0;
    let peak = -100;
    for (const piece of pieces) {
      const levels = state.levels?.[piece.media];
      if (!levels) continue;
      const clip = laid.find((item) => item.media === piece.media && piece.start >= item.in - 1e-3 && piece.start < item.out);
      const gain = clip?.muted ? -100 : clip?.gain || 0;
      const stats = loudness(levels, piece.start, piece.end, autoThreshold(levels));
      const len = piece.end - piece.start;
      if (stats.speech > -100) energy += 10 ** ((stats.speech + gain) / 10) * len;
      length += len;
      peak = Math.max(peak, stats.peak + gain);
    }
    const speech = energy > 0 && length > 0 ? Math.round(10 * Math.log10(energy / length) * 10) / 10 : null;
    lines.push(`${span(start, end)}  말소리 ${speech === null ? "-" : `${speech}dB`}, 가장 큰 소리 ${Math.round(peak * 10) / 10}dB`);
  }
  lines.push("대개 말소리가 -20 ~ -14dB면 알맞아요. 구간마다 차이가 크면 set_volume으로 맞추고, 전체를 고르게 하려면 set_loudness(normalize true)를 쓰세요.");
  return { text: lines.join("\n") };
};

const listCharacters = (state, args = {}) => ({
  text: [
    ...characterListLines(state.characters || [], args.query),
    "",
    `자리(position): ${Object.entries(POSITIONS).map(([key, label]) => `${key}(${label})`).join(", ")}`,
    `움직임(animation): ${Object.entries(ANIMATIONS).map(([key, label]) => `${key}(${label})`).join(", ")}`,
  ].join("\n"),
});

// ── 고치기 ──────────────────────────────────────────────────────────

const cut = (state, args) => {
  const { project } = state;
  let next = project;
  const parts = [];
  const before = totalDuration(project);
  const ranges = Array.isArray(args.ranges) ? requireObjects(args.ranges) : args.start !== undefined ? [{ start: args.start, end: args.end }] : [];
  if (ranges.length) {
    const output = ranges
      .map((range, index) => ({ start: time(range.start, `ranges[${index}].start`), end: time(range.end, `ranges[${index}].end`) }))
      .map((range) => {
        if (range.end <= range.start) fail(`자를 구간 ${span(range.start, range.end)}의 끝이 시작보다 앞이에요.`);
        return { start: Math.max(0, range.start), end: Math.min(before, range.end) };
      })
      .filter((range) => range.end > range.start);
    if (!output.length) fail(`자를 구간이 영상 밖이에요. 영상 길이는 ${t(before)}예요.`);
    next = cutOutputRanges(next, output);
    parts.push(`구간 ${output.map((range) => span(range.start, range.end)).join(", ")}`);
  }
  const sourceCuts = [];
  try {
    if (Array.isArray(args.segments) && args.segments.length) {
      for (const [transcript, ids] of segmentRefs(state, args.segments, args.media)) {
        const ranges = segmentCutRanges(transcript, ids);
        sourceCuts.push({ media: transcript.media, ranges });
        next = cutSourceRanges(next, transcript.media, ranges);
        parts.push(`대본 문장 [${ids.join(", ")}]`);
      }
    }
    if (Array.isArray(args.words) && args.words.length) {
      const transcript = transcriptFor(state, args.media);
      const ranges = wordCutRanges(transcript, args.words);
      sourceCuts.push({ media: transcript.media, ranges });
      next = cutSourceRanges(next, transcript.media, ranges);
      parts.push(`낱말 ${args.words.map((item) => `[${item.segment}] '${item.text}'`).join(", ")}`);
    }
  } catch (error) {
    if (error instanceof TranscriptError) fail(error.message);
    throw error;
  }
  if (!parts.length) fail("자를 것을 주세요: ranges(결과 영상 시간 구간), segments(대본 문장 번호), words({ segment, text }).");
  const after = totalDuration(next);
  if (after < 0.05) fail("영상이 모두 잘려요. 자를 구간을 다시 확인해 주세요.");
  const marks = newSeams(project, next);
  const shared = sourceCutNote(project, sourceCuts);
  return {
    project: next,
    text: `${parts.join(" · ")}을(를) 잘랐어요. ${sec(before - after)} 줄어 영상 길이 ${t(before)} → ${t(after)}.${shared ? `\n${shared}` : ""}`,
    shared,
    marks,
    focus: marks[0] ? { start: Math.max(0, marks[0].start - 2), end: marks[0].start + 2 } : null,
    label: "자르기",
  };
};

/** "3" 또는 3 → 그 번호(1부터, read_project의 [번호])의 클립 (layout 모양) */
const clipArg = (project, value, label = "clip") => {
  const laid = layout(project);
  const number = Number(value);
  if (!Number.isInteger(number) || number < 1 || number > laid.length) fail(`${label}은(는) 클립 번호(1~${laid.length})예요. read_project의 [번호]를 보세요.`);
  return laid[number - 1];
};

const setVolume = (state, args) => {
  const { project } = state;
  const change = {};
  if (args.mute !== undefined) change.muted = !!args.mute;
  if (args.gain_db !== undefined) {
    const gain = Number(args.gain_db);
    if (!Number.isFinite(gain)) fail("gain_db는 숫자(dB)예요. 예: 6은 크게, -6은 작게.");
    change.gain = Math.max(-30, Math.min(20, gain));
    if (args.mute === undefined) change.muted = false;
  }
  if (!Object.keys(change).length) fail("gain_db(dB, +는 크게 -는 작게) 또는 mute를 주세요.");
  const what = change.muted ? "소리를 껐어요" : change.gain === undefined ? "소리를 켰어요" : `음량을 ${change.gain > 0 ? "+" : ""}${change.gain}dB로 했어요`;
  // 클립 하나만: 나눠 둔 클립을 이웃과 합치지 않는다 (사람이 나눈 자리를 지킨다)
  if (args.clip !== undefined && args.clip !== null && args.clip !== "") {
    const clip = clipArg(project, args.clip);
    const clips = project.clips.map((item) => (item.id === clip.id ? { ...item, ...(change.gain !== undefined ? { gain: r3(change.gain) } : {}), ...(change.muted !== undefined ? { muted: change.muted } : {}) } : item));
    const range = { start: clip.start, end: clip.end };
    return { project: { ...project, clips }, text: `클립 ${clip.index + 1}(${span(clip.start, clip.end)})의 ${what}.`, marks: [range], focus: range, label: "음량" };
  }
  const { from, to, total } = rangeArgs(project, args);
  const next = setAudio(project, from, to, change);
  const whole = from <= 0.001 && to >= total - 0.001;
  return { project: next, text: `${whole ? "영상 전체" : span(from, to)}의 ${what}.`, marks: [{ start: from, end: to }], focus: { start: from, end: to }, label: "음량" };
};

const setLoudness = (state, args) => {
  const { project } = state;
  const normalize = args.normalize === undefined ? true : !!args.normalize;
  const target = args.target_lufs !== undefined ? Math.min(-8, Math.max(-30, Number(args.target_lufs))) : project.audio.target;
  return {
    project: { ...project, audio: { normalize, target } },
    text: normalize ? `내보낼 때 소리를 ${target} LUFS로 고르게 맞춰요 (유튜브는 -14).` : "소리 고르게 맞추기를 껐어요.",
    label: "소리 고르게",
  };
};

const TURN_WORDS = { 90: "시계 방향으로 90°", 180: "180°", 270: "반시계 방향으로 90°" };

/**
 * 화면 돌리기: 옆으로 누워 찍힌 영상을 세운다. 클립이 아니라 원본에 적는다 — 나눈 클립이 모두 같은 파일이라 함께 서야 하고,
 * 자막·대본 시간과도 상관없다. 결과 화면의 가로·세로는 첫 영상을 따르므로(outputFor) 그 영상을 90° 돌리면 화면도 바뀐다.
 * degrees: 시계 방향 각도(90 기본, -90, 180). clip(번호)을 주면 그 클립의 원본만, 없으면 모든 원본.
 */
const rotateVideo = (state, args) => {
  const { project } = state;
  const degrees = args.degrees === undefined || args.degrees === null || args.degrees === "" ? 90 : Number(args.degrees);
  if (!Number.isFinite(degrees) || degrees % 90 || degrees % 360 === 0) fail("degrees는 시계 방향 각도 90, 180, -90(반시계 방향) 중 하나예요.");
  const by = ((degrees % 360) + 360) % 360;
  const one = args.clip !== undefined && args.clip !== null && args.clip !== "" ? clipArg(project, args.clip).media : null;
  const used = new Set(project.clips.map((clip) => clip.media));
  const media = project.media.map((item) => {
    if (one ? item.id !== one : !used.has(item.id)) return item;
    const { turn: _before, ...rest } = item;
    const turn = (turnOf(item) + by) % 360;
    return turn ? { ...rest, turn } : rest;
  });
  const lead = project.media.find((item) => used.has(item.id)).id;
  const { width, height, fps } = project.output;
  const swap = by % 180 === 90 && (!one || one === lead) && width !== height;
  const output = swap ? { width: height, height: width, fps } : project.output;
  const characters = new Map((state.characters || []).map((item) => [item.id, item]));
  const aspectOf = (item) => {
    const character = item.kind === "character" ? characters.get(item.character) : null;
    return character ? character.width / character.height : item.kind === "text" ? textAspect(item.text) : 1;
  };
  const overlays = swap ? project.overlays.map((item) => refitOverlay(item, project.output, output, aspectOf(item))) : project.overlays;
  const what = one ? `'${mediaLabel(project, one)}'` : used.size > 1 ? `영상 ${used.size}개` : "영상";
  const size = swap ? ` 결과 화면은 ${output.width}×${output.height}(${output.width > output.height ? "가로" : "세로"})예요.` : by % 180 === 90 ? ` 결과 화면은 ${output.width}×${output.height} 그대로예요 (남는 곳은 검게).` : "";
  const laid = layout(project);
  const marks = laid.filter((clip) => !one || clip.media === one).map(({ start, end }) => ({ start, end }));
  return { project: { ...project, media, output, overlays }, text: `${what}을(를) ${TURN_WORDS[by]} 돌렸어요.${size}`, marks, label: "화면 돌리기" };
};

/** 클립 순서 바꾸기: clip(번호)을 to(새 번호) 자리로. 자막·캐릭터는 원본에 붙어 있어 클립과 함께 옮겨진다 */
const moveClipCommand = (state, args) => {
  const { project } = state;
  const clip = clipArg(project, args.clip);
  const count = project.clips.length;
  const to = Number(args.to);
  if (!Number.isInteger(to) || to < 1 || to > count) fail(`to는 옮길 자리 번호(1~${count})예요.`);
  if (to === clip.index + 1) return { text: `클립 ${to}은(는) 이미 그 자리에 있어요.` };
  const next = moveClip(project, clip.id, to - 1);
  const placed = layout(next)[to - 1];
  const range = { start: placed.start, end: placed.end };
  return { project: next, text: `클립 ${clip.index + 1}(${sec(clip.end - clip.start)})을(를) ${to}번째 자리로 옮겼어요. 이제 ${span(range.start, range.end)}에 있어요.`, marks: [range], focus: range, label: "클립 옮기기" };
};

/**
 * 원본 구간을 클립으로 끼워 넣기 (복제·붙여넣기·잘라 낸 곳 되살리기).
 * items: [{ media(원본 번호나 이름), start, end(원본 시간), gain_db?, mute? }], at: 넣을 결과 영상 시각(없으면 맨 끝)
 */
const insertClipsCommand = (state, args) => {
  const { project } = state;
  const items = Array.isArray(args.items) ? requireObjects(args.items) : [];
  if (!items.length) fail("items에 [{ media, start, end }](원본 영상 시간)를 주세요.");
  const pieces = items.map((item, index) => {
    const media = mediaById(project, item.media) || project.media.find((entry) => entry.name === item.media) || (project.media.length === 1 && item.media === undefined ? project.media[0] : null);
    if (!media) fail(`items[${index}].media '${item.media}'은(는) 이 프로젝트의 원본이 아니에요. read_project의 원본 영상(m1 등)을 주세요.`);
    const start = Math.max(0, time(item.start, `items[${index}].start`));
    const end = Math.min(media.duration, time(item.end, `items[${index}].end`));
    if (end - start < 0.04) fail(`items[${index}]의 구간이 너무 짧거나 원본 밖이에요 (원본 길이 ${t(media.duration)}).`);
    const gain = item.gain_db !== undefined ? Number(item.gain_db) : item.gain;
    return { media: media.id, in: start, out: end, ...(Number(gain) ? { gain: Math.max(-30, Math.min(20, Number(gain))) } : {}), ...(item.mute || item.muted ? { muted: true } : {}) };
  });
  const total = totalDuration(project);
  const at = optionalTime(args.at, "at", total);
  if (at > total + 0.001) fail(`at ${t(at)}이(가) 영상 길이 ${t(total)}를 넘어요.`);
  const { project: next, start, end } = insertClips(project, pieces, at);
  const range = { start, end };
  return {
    project: next,
    text: `원본 ${pieces.map((piece) => `${mediaLabel(project, piece.media)} ${span(piece.in, piece.out)}`).join(", ")}을(를) ${t(start)}에 넣었어요 (${sec(end - start)}). 영상 길이 ${t(total)} → ${t(totalDuration(next))}.`,
    marks: [range],
    focus: range,
    label: "클립 넣기",
  };
};

const makeSubtitles = (state, args) => {
  const { project } = state;
  const list = Object.values(state.transcripts || {}).filter((item) => item && project.clips.some((clip) => clip.media === item.media));
  if (!list.length) fail("대본이 없어요. transcribe로 음성 인식을 먼저 해 주세요.");
  const maxChars = Math.max(6, Math.min(60, Number(args.max_chars ?? 20)));
  const from = optionalTime(args.from, "from", 0);
  const to = optionalTime(args.to, "to", Infinity);
  // clean(기본 true): 음성 인식이 지어낸 자막(되풀이·너무 짧은 조각·감탄사뿐)을 거르고, 짧은 글이 오래 보이면 끝을 당긴다
  const clean = args.clean !== false;
  const built = list.map((transcript) => subtitlesFromTranscript(project, transcript, { maxChars, keepPunctuation: !!args.keep_punctuation, from, to, clean }));
  const cues = built.flatMap((item) => item.cues);
  const cleaning = { removed: built.flatMap((item) => item.removed), trimmed: built.flatMap((item) => item.trimmed) };
  if (!cues.length) fail("그 범위에 말소리 대본이 없어요.");
  const laid = layout(project);
  const at = (cue) => {
    const pieces = visiblePieces(laid, cue);
    return pieces.length ? t(pieces[0].start) : "잘림";
  };
  const examples = cleaning.removed.slice(0, 12).map(({ cue, reason }) => `  - ${at(cue)} "${cue.text}" (${reason})`);
  const cleanNote = cleaning.removed.length || cleaning.trimmed.length
    ? `\n걸러 냈어요 (${describeCleaning(cleaning)}). 말이었으면 add_subtitles로 다시 넣고, 거르지 않으려면 clean: false.\n${examples.join("\n")}${cleaning.removed.length > examples.length ? `\n  … 그 밖에 ${cleaning.removed.length - examples.length}개` : ""}`
    : "";
  const replace = args.replace !== false;
  const kept = replace
    ? project.subtitles.filter((cue) => {
        const pieces = visiblePieces(laid, cue);
        return pieces.length && !piecesOverlap(pieces, from, to);
      })
    : project.subtitles;
  const { subtitles, added } = addCues(kept, cues);
  const removed = project.subtitles.length - kept.length;
  const marks = added.flatMap((cue) => visiblePieces(laid, cue));
  return {
    project: { ...project, subtitles },
    text: `대본으로 자막 ${added.length}개를 만들었어요 (한 자막 ${maxChars}자 안)${removed ? `. 있던 자막 ${removed}개는 바꿨어요` : ""}. list_subtitles로 보고 edit_subtitles로 고칠 수 있어요.${cleanNote}`,
    marks,
    focus: marks[0] ? { start: marks[0].start, end: marks[0].end } : null,
    label: "자막 만들기",
  };
};

const addSubtitles = (state, args) => {
  const { project } = state;
  const items = Array.isArray(args.items) ? requireObjects(args.items) : [];
  if (!items.length) fail("items에 [{ start, end, text }]를 주세요 (결과 영상 시간).");
  items.forEach((item, index) => {
    if (!String(item.text ?? "").trim()) fail(`${index + 1}번째 자막의 글자가 비었어요.`);
  });
  let cues;
  try {
    cues = cuesFromOutput(project, items);
  } catch (error) {
    fail(error.message);
  }
  if (!cues.length) fail("그 시간에 영상이 없어요.");
  const { subtitles, added } = addCues(project.subtitles, cues);
  const laid = layout(project);
  const marks = added.flatMap((cue) => visiblePieces(laid, cue));
  return { project: { ...project, subtitles }, text: `자막 ${added.length}개를 넣었어요: ${added.map((cue) => `[${cue.id}]`).join(" ")}`, marks, focus: marks[0] || null, label: "자막 넣기" };
};

const editSubtitles = (state, args) => {
  const { project } = state;
  const items = Array.isArray(args.items) ? requireObjects(args.items) : [];
  if (!items.length) fail("items에 [{ id, text?, start?, end? }]를 주세요.");
  items.forEach((item, index) => {
    if (item.text !== undefined && !String(item.text).trim()) fail(`${index + 1}번째 자막의 글자가 비었어요. 자막을 없애려면 delete_subtitles를 써 주세요.`);
  });
  const laid = layout(project);
  let subtitles = [...project.subtitles];
  const marks = [];
  for (const item of items) {
    const index = subtitles.findIndex((cue) => cue.id === Number(item.id));
    if (index < 0) fail(`자막 [${item.id}]이(가) 없어요. list_subtitles로 번호를 확인해 주세요.`);
    let cue = { ...subtitles[index] };
    if (item.text !== undefined) cue.text = String(item.text);
    if (item.start !== undefined || item.end !== undefined) {
      const pieces = visiblePieces(laid, cue);
      // 하나만 주면 다른 끝은 지금 보이는 그 자리(조각)의 끝을 쓴다 (여러 곳에 보이면 준 시각에 가까운 조각)
      const here = item.start !== undefined ? pieceNear(pieces, optionalTime(item.start, "start", 0), "start") : item.end !== undefined ? pieceNear(pieces, optionalTime(item.end, "end", 0), "end") : pieces[0];
      const start = optionalTime(item.start, "start", here?.start ?? 0);
      const end = optionalTime(item.end, "end", here?.end ?? start + 2);
      if (end <= start) fail(`자막 [${cue.id}]의 끝이 시작보다 앞이에요.`);
      const anchor = anchorRange(project, start, end);
      cue = { ...cue, media: anchor.media, start: r3(anchor.start), end: r3(anchor.end) };
    }
    subtitles[index] = cue;
    marks.push(...visiblePieces(laid, cue));
  }
  subtitles = subtitles.sort((a, b) => a.media.localeCompare(b.media) || a.start - b.start);
  return { project: { ...project, subtitles }, text: `자막 ${items.length}개를 고쳤어요.`, marks, focus: marks[0] || null, label: "자막 고치기" };
};

const replaceInSubtitles = (state, args) => {
  const { project } = state;
  const find = String(args.find ?? "");
  if (!find) fail("find에 찾을 글을 주세요.");
  const laid = layout(project);
  let ids = null;
  if (Array.isArray(args.ids) && args.ids.length) ids = new Set(args.ids.map(Number));
  else if (args.from !== undefined || args.to !== undefined) {
    const { from, to } = rangeArgs(project, args);
    ids = new Set(
      project.subtitles
        .filter((cue) => {
          const pieces = visiblePieces(laid, cue);
          return pieces.length && piecesOverlap(pieces, from, to);
        })
        .map((cue) => cue.id)
    );
  }
  let result;
  try {
    result = replaceInCues(project.subtitles, { find, replace: String(args.replace ?? ""), regex: !!args.regex, wholeWord: !!args.whole_word, ignoreCase: !!args.ignore_case, ids });
  } catch (error) {
    fail(error.message);
  }
  const emptiedNote = result.emptied.length
    ? `\n글이 모두 사라질 자막 ${result.emptied.length}개(${result.emptied.slice(0, 10).map((item) => `[${item.id}]`).join(" ")})는 그대로 뒀어요. 없애려면 delete_subtitles를 써 주세요.`
    : "";
  if (!result.changed.length) return { text: result.emptied.length ? `바꾸면 글이 빈 자막만 있어서 바꾸지 않았어요.${emptiedNote}` : `'${find}'이(가) 들어간 자막이 없어요.` };
  const lines = result.changed.slice(0, 20).map((item) => `  [${item.id}] ${item.before} → ${item.after}`);
  const marks = result.changed.flatMap((item) => visiblePieces(laid, result.subtitles.find((cue) => cue.id === item.id)));
  return {
    project: { ...project, subtitles: result.subtitles },
    text: `자막 ${result.changed.length}개에서 '${find}' → '${args.replace ?? ""}'로 바꿨어요.\n${lines.join("\n")}${result.changed.length > lines.length ? `\n  … 그 밖에 ${result.changed.length - lines.length}개` : ""}${emptiedNote}`,
    marks,
    focus: marks[0] || null,
    label: "자막 찾아 바꾸기",
  };
};

/**
 * 자막 하나를 둘로: at(결과 영상 시각)에서 시간을, split_at(글자 번호)에서 글을 나눈다.
 * 하나만 주면 다른 하나는 비율로 맞추고(글은 가까운 띄어쓰기), 둘 다 없으면 가운데서 나눈다.
 */
const splitSubtitle = (state, args) => {
  const { project } = state;
  const cue = project.subtitles.find((item) => item.id === Number(args.id));
  if (!cue) fail(`자막 [${args.id}]이(가) 없어요. list_subtitles로 번호를 확인해 주세요.`);
  const laid = layout(project);
  const length = cue.text.length;
  if (length < 2) fail(`자막 [${cue.id}]은(는) 글이 너무 짧아 나눌 수 없어요.`);
  let split = null;
  if (args.at !== undefined && args.at !== null && args.at !== "") {
    const at = time(args.at, "at");
    const where = locate(project, at, laid);
    if (!where || where.clip.media !== cue.media || where.src <= cue.start || where.src >= cue.end) fail(`${t(at)}에는 자막 [${cue.id}]이(가) 보이지 않아요. 자막이 보이는 시각을 주세요.`);
    split = where.src;
  }
  const hasIndex = args.split_at !== undefined && args.split_at !== null && args.split_at !== "";
  const index = hasIndex ? Math.round(Number(args.split_at)) : textSplitIndex(cue.text, split === null ? length / 2 : ((split - cue.start) / (cue.end - cue.start)) * length);
  if (!Number.isInteger(index) || index < 1 || index >= length) fail(`split_at은 1~${length - 1} 사이 글자 번호예요.`);
  if (split === null) split = cue.start + ((cue.end - cue.start) * index) / length;
  let result;
  try {
    result = splitCue(project.subtitles, cue.id, split, index);
  } catch (error) {
    fail(error.message);
  }
  const marks = [...visiblePieces(laid, result.first), ...visiblePieces(laid, result.second)];
  return {
    project: { ...project, subtitles: result.subtitles },
    text: `자막 [${cue.id}]을(를) 나눴어요: [${result.first.id}] "${result.first.text}" / [${result.second.id}] "${result.second.text}"`,
    marks,
    focus: marks[0] || null,
    label: "자막 나누기",
  };
};

/** 자막 여럿을 하나로 (같은 원본에 붙은 것끼리). 글은 띄어 이어 붙인다 */
const mergeSubtitles = (state, args) => {
  const { project } = state;
  const ids = (Array.isArray(args.ids) ? args.ids : []).map(Number);
  for (const id of ids) if (!project.subtitles.some((cue) => cue.id === id)) fail(`자막 [${id}]이(가) 없어요. list_subtitles로 번호를 확인해 주세요.`);
  let result;
  try {
    result = mergeCues(project.subtitles, ids, layout(project));
  } catch (error) {
    fail(error.message);
  }
  const marks = visiblePieces(layout(project), result.merged);
  return {
    project: { ...project, subtitles: result.subtitles },
    text: `자막 ${ids.length}개를 [${result.merged.id}] "${result.merged.text}"(으)로 합쳤어요.`,
    marks,
    focus: marks[0] || null,
    label: "자막 합치기",
  };
};

const deleteSubtitles = (state, args) => {
  const { project } = state;
  const laid = layout(project);
  let remove;
  const notes = [];
  if (args.all) remove = new Set(project.subtitles.map((cue) => cue.id));
  else if (Array.isArray(args.ids) && args.ids.length) remove = new Set(args.ids.map(Number));
  else if (args.from !== undefined || args.to !== undefined) {
    const { from, to } = rangeArgs(project, args);
    // 보이는 자리 하나가 구간 안에 다 들어오면 지운다. 자막은 원본에 붙어 있어서 다른 자리(복제한 클립)에서도 함께 사라진다
    const inside = (piece) => piece.start >= from - 0.01 && piece.end <= to + 0.01;
    remove = new Set();
    const straddle = [];
    for (const cue of project.subtitles) {
      const pieces = visiblePieces(laid, cue);
      if (pieces.some(inside)) remove.add(cue.id);
      else if (piecesOverlap(pieces, from + 0.01, to - 0.01)) straddle.push(cue);
    }
    if (straddle.length) notes.push(`구간 경계에 걸친 자막 ${straddle.map((cue) => `[${cue.id}]`).join(" ")}은(는) 남겼어요 (지우려면 ids로 주세요).`);
  } else fail("지울 자막을 주세요: ids, from·to, 또는 all: true.");
  // 다른 자리(복제한 클립)에서도 함께 사라진 것은 runCommand가 덧붙인다
  const subtitles = project.subtitles.filter((cue) => !remove.has(cue.id));
  return { project: { ...project, subtitles }, text: [`자막 ${project.subtitles.length - subtitles.length}개를 지웠어요.`, ...notes].join("\n"), label: "자막 지우기" };
};

const setSubtitleStyle = (state, args) => {
  const { project } = state;
  let style = { ...project.subtitleStyle };
  if (args.preset !== undefined) {
    if (!SUBTITLE_PRESETS[args.preset]) fail(`preset은 ${Object.keys(SUBTITLE_PRESETS).join(", ")} 중 하나예요.`);
    const { label: _label, ...preset } = SUBTITLE_PRESETS[args.preset];
    style = { ...style, ...preset, preset: args.preset };
  }
  if (args.size !== undefined) style.size = Number(args.size) > 1 ? Number(args.size) / 100 : Number(args.size);
  if (args.position !== undefined) style.position = args.position;
  if (args.margin !== undefined) style.margin = Number(args.margin) > 1 ? Number(args.margin) / 100 : Number(args.margin);
  for (const [key, label] of [
    ["color", "color"],
    ["outline_color", "outline_color"],
    ["box_color", "box_color"],
  ]) {
    const value = colorArg(args[key], label);
    if (value) style[{ color: "color", outline_color: "outlineColor", box_color: "boxColor" }[key]] = value;
  }
  if (args.box !== undefined) style.box = !!args.box;
  if (args.outline !== undefined) style.outline = Number(args.outline) > 1 ? Number(args.outline) / 100 : Number(args.outline);
  if (args.bold !== undefined) style.weight = args.bold ? 800 : 500;
  const next = normalizeStyle(style);
  return { project: { ...project, subtitleStyle: next }, text: `자막 모양을 바꿨어요: ${SUBTITLE_PRESETS[next.preset]?.label || next.preset}, 크기 ${(next.size * 100).toFixed(1)}%, ${next.position}.`, label: "자막 모양" };
};

const addOverlay = (state, args, kind) => {
  const { project } = state;
  const total = totalDuration(project);
  const start = Math.max(0, time(args.start ?? 0, "start"));
  if (start >= total) fail(`start ${t(start)}가 영상 길이 ${t(total)}를 넘어요.`);
  const end = Math.min(total, args.end !== undefined ? time(args.end, "end") : start + Number(args.duration ?? (kind === "text" ? 3 : 4)));
  if (end <= start) fail("end가 start보다 앞이에요.");
  const frameAspect = project.output.width / project.output.height;
  let overlay;
  if (kind === "character") {
    const character = needCharacter(state.characters || [], args.character);
    const aspect = character.width / character.height;
    overlay = { kind, character: character.id, ...placement(args, DEFAULT_CHARACTER, aspect, frameAspect), anim: animArg(args.animation, DEFAULT_CHARACTER.anim), flip: !!args.flip };
  } else {
    const text = String(args.text ?? "").trim();
    if (!text) fail("text에 넣을 글자를 주세요.");
    // 글자 상자는 글 길이로 너비를 어림한다 (화면이 실제 크기로 다시 잰다)
    const aspect = Math.max(1, Math.min(14, text.split("\n").reduce((max, line) => Math.max(max, line.length), 0) * 0.62 + 0.8));
    const box = args.box === undefined ? DEFAULT_TEXT.box : !!args.box;
    overlay = {
      kind,
      text,
      ...placement(args, DEFAULT_TEXT, aspect, frameAspect, null, (size) => textBoxHeight(text, size, box)),
      anim: animArg(args.animation, DEFAULT_TEXT.anim),
      color: colorArg(args.color, "color") || DEFAULT_TEXT.color,
      box,
      boxColor: colorArg(args.box_color, "box_color") || DEFAULT_TEXT.boxColor,
    };
  }
  const anchor = anchorRange(project, start, end);
  const item = { id: nextId(project.overlays), media: anchor.media, start: r3(anchor.start), end: r3(anchor.end), ...overlay };
  const laid = layout(project);
  const marks = visiblePieces(laid, item);
  return {
    project: { ...project, overlays: [...project.overlays, item] },
    text: `넣었어요: ${describeOverlay(project, item, state.characters || [], laid)}`,
    marks,
    focus: { start, end },
    label: kind === "character" ? "캐릭터 넣기" : "글자 넣기",
  };
};

const updateOverlay = (state, args) => {
  const { project } = state;
  const index = project.overlays.findIndex((item) => item.id === Number(args.id));
  if (index < 0) fail(`[${args.id}] 캐릭터·글자가 없어요. read_project로 번호를 확인해 주세요.`);
  const laid = layout(project);
  let item = { ...project.overlays[index] };
  const frameAspect = project.output.width / project.output.height;
  if (args.start !== undefined || args.end !== undefined) {
    const pieces = visiblePieces(laid, item);
    const here = args.start !== undefined ? pieceNear(pieces, optionalTime(args.start, "start", 0), "start") : args.end !== undefined ? pieceNear(pieces, optionalTime(args.end, "end", 0), "end") : pieces[0];
    const start = optionalTime(args.start, "start", here?.start ?? 0);
    const end = optionalTime(args.end, "end", here?.end ?? start + 3);
    if (end <= start) fail("end가 start보다 앞이에요.");
    const anchor = anchorRange(project, start, end);
    item = { ...item, media: anchor.media, start: r3(anchor.start), end: r3(anchor.end) };
  }
  if (item.kind === "character" && args.character !== undefined) item.character = needCharacter(state.characters || [], args.character).id;
  const character = item.kind === "character" ? (state.characters || []).find((entry) => entry.id === item.character) : null;
  const aspect = character ? character.width / character.height : textAspect(args.text ?? item.text);
  item = { ...item, ...placement(args, item.kind === "character" ? DEFAULT_CHARACTER : DEFAULT_TEXT, aspect, frameAspect, item, item.kind === "text" ? (size) => textBoxHeight(args.text ?? item.text, size, args.box ?? item.box) : undefined) };
  if (args.animation !== undefined) item.anim = animArg(args.animation, item.anim);
  if (args.flip !== undefined) item.flip = !!args.flip;
  if (item.kind === "text") {
    if (args.text !== undefined) item.text = String(args.text);
    if (args.color !== undefined) item.color = colorArg(args.color, "color");
    if (args.box !== undefined) item.box = !!args.box;
    if (args.box_color !== undefined) item.boxColor = colorArg(args.box_color, "box_color");
  }
  const overlays = [...project.overlays];
  overlays[index] = item;
  const marks = visiblePieces(laid, item);
  return { project: { ...project, overlays }, text: `고쳤어요: ${describeOverlay(project, item, state.characters || [], laid)}`, marks, focus: marks[0] || null, label: "캐릭터·글자 고치기" };
};

/** 장표 자리: full 화면 가득, side 오른쪽에 크게(왼쪽에 말하는 사람이 보이게) */
export const SLIDE_LAYOUTS = {
  full: { label: "화면 가득", size: 1, position: "center" },
  side: { label: "오른쪽에 크게", size: 0.62, position: "right" },
};

/**
 * 장표 넣기: 앱이 그린 장표(캐릭터 목록의 slide-…)를 말에 맞춰 차례로 얹는다.
 * slides: [{ character: 장표 id, start, end? }] — end를 비우면 다음 장표가 나올 때까지(마지막은 영상 끝까지).
 * 장표는 이미 넣은 캐릭터·글자 아래에 깔린다 (자막은 늘 맨 위).
 */
const addSlides = (state, args) => {
  const { project } = state;
  const total = totalDuration(project);
  const layoutName = args.layout ?? "full";
  const preset = SLIDE_LAYOUTS[layoutName];
  if (!preset) fail(`layout은 ${Object.keys(SLIDE_LAYOUTS).join(", ")} 중 하나예요.`);
  const list = Array.isArray(args.slides) ? args.slides : [];
  if (!list.length) fail("slides에 넣을 장표를 주세요.");
  const items = list
    .map((slide, index) => {
      const character = (state.characters || []).find((item) => item.id === slide.character && item.slide);
      if (!character) fail(`${index + 1}번째 장표(${slide.character})를 찾지 못했어요.`);
      return { character, start: Math.max(0, time(slide.start ?? 0, "start")), end: slide.end !== undefined ? time(slide.end, "end") : null };
    })
    .sort((a, b) => a.start - b.start);
  const frameAspect = project.output.width / project.output.height;
  const anim = animArg(args.animation, "fade");
  let id = nextId(project.overlays);
  const added = [];
  const marks = [];
  const laid = layout(project);
  items.forEach((item, index) => {
    if (item.start >= total) fail(`${index + 1}번째 장표의 start ${t(item.start)}가 영상 길이 ${t(total)}를 넘어요.`);
    const end = Math.min(total, item.end ?? items[index + 1]?.start ?? total);
    if (end <= item.start) fail(`${index + 1}번째 장표의 끝(${t(end)})이 시작(${t(item.start)})보다 앞이에요.`);
    const aspect = item.character.width / item.character.height;
    const place = placement({ size: args.size, position: args.position ?? preset.position, x: args.x, y: args.y }, { size: preset.size, position: preset.position }, aspect, frameAspect);
    const anchor = anchorRange(project, item.start, end);
    const overlay = { id, media: anchor.media, start: r3(anchor.start), end: r3(anchor.end), kind: "character", character: item.character.id, ...place, anim, flip: false };
    id += 1;
    added.push(overlay);
    marks.push(...visiblePieces(laid, overlay));
  });
  const next = { ...project, overlays: [...added, ...project.overlays] };
  const lines = added.map((overlay) => describeOverlay(next, overlay, state.characters || [], laid));
  return {
    project: next,
    text: `장표 ${added.length}장을 ${preset.label}(으)로 넣었어요:\n${lines.join("\n")}\n고칠 때는 update_overlay(번호), 지울 때는 remove_overlays를 쓰세요.`,
    marks,
    focus: marks[0] || null,
    label: "장표 넣기",
  };
};

const removeOverlays = (state, args) => {
  const { project } = state;
  const ids = new Set((Array.isArray(args.ids) ? args.ids : args.id !== undefined ? [args.id] : []).map(Number));
  if (args.all) project.overlays.forEach((item) => ids.add(item.id));
  if (!ids.size) fail("ids에 지울 번호를 주세요 (read_project의 캐릭터·글자 번호).");
  const overlays = project.overlays.filter((item) => !ids.has(item.id));
  if (overlays.length === project.overlays.length) fail("그 번호의 캐릭터·글자가 없어요.");
  return { project: { ...project, overlays }, text: `${project.overlays.length - overlays.length}개를 지웠어요.`, label: "캐릭터·글자 지우기" };
};

export const READ_COMMANDS = {
  read_project: readProject,
  read_transcript: readTranscript,
  list_subtitles: listSubtitles,
  find_silences: (state, args) => findSilencesCommand(state, args, { apply: false }),
  find_stills: (state, args) => findStillsCommand(state, args, { apply: false }),
  screen_overview: screenOverview,
  find_scenes: findScenes,
  audio_levels: audioLevels,
  list_characters: listCharacters,
};

export const EDIT_COMMANDS = {
  cut,
  remove_silence: (state, args) => findSilencesCommand(state, args, { apply: true }),
  remove_stills: (state, args) => findStillsCommand(state, args, { apply: true }),
  set_volume: setVolume,
  set_loudness: setLoudness,
  rotate_video: rotateVideo,
  move_clip: moveClipCommand,
  insert_clips: insertClipsCommand,
  make_subtitles: makeSubtitles,
  add_subtitles: addSubtitles,
  edit_subtitles: editSubtitles,
  replace_in_subtitles: replaceInSubtitles,
  split_subtitle: splitSubtitle,
  merge_subtitles: mergeSubtitles,
  delete_subtitles: deleteSubtitles,
  set_subtitle_style: setSubtitleStyle,
  add_character: (state, args) => addOverlay(state, args, "character"),
  add_text: (state, args) => addOverlay(state, args, "text"),
  update_overlay: updateOverlay,
  remove_overlays: removeOverlays,
  add_slides: addSlides,
};

export const isEditCommand = (name) => Object.hasOwn(EDIT_COMMANDS, name);

/**
 * 명령 실행
 * @returns {{ project?: object, text: string, focus?: { start, end } | null, marks?: { start, end }[], label?: string }}
 */
export const runCommand = (state, name, args = {}) => {
  const run = Object.hasOwn(READ_COMMANDS, name) ? READ_COMMANDS[name] : Object.hasOwn(EDIT_COMMANDS, name) ? EDIT_COMMANDS[name] : null;
  if (!run) fail(`알 수 없는 명령: ${name}`);
  if (!state?.project?.clips?.length) fail("프로젝트에 영상이 없어요.");
  const result = run(state, args || {});
  // 자막·캐릭터는 원본에 붙어 있다: 복제한 클립처럼 여러 곳에 보이던 것을 고치거나 지웠으면 그 자리들도 함께 바뀐 것을 알린다 (손·AI 둘 다)
  const notes = result.project && Object.hasOwn(EDIT_COMMANDS, name) && name !== "add_slides" ? sharedNotes(state.project, result.project) : [];
  if (notes.length) return { marks: [], focus: null, ...result, text: `${result.text}\n${notes.join("\n")}`, shared: [result.shared, ...notes].filter(Boolean).join(" ") };
  return { marks: [], focus: null, ...result };
};

/** 고치거나 지운 자막·캐릭터 중 결과 영상 여러 곳에 보이던 것 → 알림 줄들 */
const sharedNotes = (before, after) => {
  const laid = layout(before);
  const notes = [];
  for (const [key, label] of [
    ["subtitles", "자막"],
    ["overlays", "캐릭터·글자"],
  ]) {
    const now = new Map(after[key].map((item) => [item.id, item]));
    const changed = { 바뀌었어요: [], 사라졌어요: [] };
    for (const item of before[key]) {
      const next = now.get(item.id);
      if (next === item) continue;
      const pieces = visiblePieces(laid, item);
      if (pieces.length > 1) changed[next ? "바뀌었어요" : "사라졌어요"].push({ item, pieces });
    }
    for (const [done, list] of Object.entries(changed)) {
      if (!list.length) continue;
      if (list.length === 1) notes.push(sharedNote(list[0].pieces, `${label} [${list[0].item.id}]`, `함께 ${done}`));
      else notes.push(`${label} ${list.slice(0, 5).map(({ item }) => `[${item.id}]`).join(" ")}${list.length > 5 ? ` 외 ${list.length - 5}개` : ""}은(는) 복제한 클립처럼 같은 원본을 쓰는 여러 곳에 보여서, 그 자리들도 함께 ${done}.`);
    }
  }
  return notes;
};

/** 원본 구간을 잘랐을 때(대본으로 자르기) 그 구간이 결과 영상 여러 곳에 보였으면 알림 한 줄 */
export const sourceCutNote = (project, cuts) => {
  const laid = layout(project);
  const places = cuts.flatMap(({ media, ranges }) => ranges.flatMap((range) => visiblePieces(laid, { media, ...range }))).sort((a, b) => a.start - b.start);
  const perRange = cuts.flatMap(({ media, ranges }) => ranges.map((range) => visiblePieces(laid, { media, ...range }).length));
  if (!perRange.some((count) => count > 1)) return null;
  return `대본은 원본에 붙어 있어서, 복제한 클립처럼 같은 원본을 쓰는 다른 자리에서도 함께 잘랐어요 (모두 ${places.length}곳, 되돌리기 Ctrl+Z).`;
};

/** 화면에 보일 말 (AI 활동 표시) */
export const COMMAND_LABELS = {
  read_project: "프로젝트 보기",
  read_transcript: "대본 읽기",
  list_subtitles: "자막 보기",
  find_silences: "무음 찾기",
  find_stills: "멈춘 화면 찾기",
  screen_overview: "화면 훑어보기",
  find_scenes: "장면 바뀌는 곳 찾기",
  audio_levels: "소리 크기 재기",
  list_characters: "캐릭터 보기",
  cut: "자르기",
  remove_silence: "무음 자르기",
  remove_stills: "멈춘 화면 자르기",
  set_volume: "음량 바꾸기",
  set_loudness: "소리 고르게",
  rotate_video: "화면 돌리기",
  move_clip: "클립 옮기기",
  insert_clips: "클립 넣기",
  make_subtitles: "자막 만들기",
  add_subtitles: "자막 넣기",
  edit_subtitles: "자막 고치기",
  replace_in_subtitles: "자막 찾아 바꾸기",
  split_subtitle: "자막 나누기",
  merge_subtitles: "자막 합치기",
  delete_subtitles: "자막 지우기",
  set_subtitle_style: "자막 모양 바꾸기",
  add_character: "캐릭터 넣기",
  add_text: "글자 넣기",
  update_overlay: "캐릭터·글자 고치기",
  remove_overlays: "캐릭터·글자 지우기",
  add_slides: "장표 넣기",
  transcribe: "음성 인식",
  get_frames: "장면 보기",
  export_video: "영상 내보내기",
  export_status: "내보내기 확인",
  save: "저장",
  undo: "되돌리기",
  open: "영상 열기",
  focus: "프로젝트 보기",
  add_video: "영상 이어 붙이기",
  seek: "재생 위치 옮기기",
};

export { locate };
