// 프로젝트 하나의 편집 화면: 도구 막대 · 미리보기 · 옆 패널(대본·자막·캐릭터·AI) · 타임라인 · 상태 줄.
// 편집은 모두 "새 프로젝트 만들기 → commit"으로 하므로 실행 취소 한 단계가 된다. AI(MCP)가 보낸 부탁(ai:request)도 같은 길로 간다.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { addMedia, serializeProject, turnOf } from "../video/project.js";
import { levelsFromBytes } from "../video/levels.js";
import { brightnessFromBytes, motionFromBytes } from "../video/motion.js";
import { cutOutputRanges, cutSourceRanges, editPoints, layout, locate, longestSource, nextId, outputToSource, pieceNear, piecesOf, setAudio, splitAt, totalDuration, trimClip, visiblePieces } from "../video/timeline.js";
import { addCues, describeCleaning, parseSrtWithSkips, cuesFromOutput, subtitlesFromTranscript, toSrt } from "../video/subtitles.js";
import { snapToFrames } from "../video/exportPlan.js";
import { expandRange, replaceSegments, segmentCutRanges } from "../video/transcript.js";
import { createEta, formatRemaining, overallRatio } from "../video/eta.js";
import { COMMAND_LABELS, CommandError, EDIT_COMMANDS, READ_COMMANDS, runCommand, sourceCutNote } from "../video/commands.js";
import { formatTime, parseTime, r3 } from "../video/time.js";
import { DEFAULT_CHARACTER, DEFAULT_TEXT, overlayAsArgs, positionOf, textBoxHeight } from "../video/overlays.js";
import { createClock, useClockTime } from "./lib/clock.js";
import { composeFrame, composeFramePng, composeSheet, exportOverlays, renderSubtitleFrames } from "./lib/render.js";
import { MOD } from "./lib/shortcuts.js";
import Toolbar from "./components/Toolbar.jsx";
import Preview from "./components/Preview.jsx";
import Timeline from "./components/Timeline.jsx";
import Inspector from "./components/Inspector.jsx";
import TranscriptPanel from "./components/TranscriptPanel.jsx";
import SubtitlePanel from "./components/SubtitlePanel.jsx";
import CharacterPanel from "./components/CharacterPanel.jsx";
import AiPanel from "./components/AiPanel.jsx";
import ExportDialog from "./components/ExportDialog.jsx";
import SilenceDialog from "./components/SilenceDialog.jsx";
import Icon from "./components/Icon.jsx";
import ContextMenu from "./components/ContextMenu.jsx";
import ShortcutsDialog from "./components/ShortcutsDialog.jsx";
import { blockedByModal } from "./lib/modal.js";

const api = window.wnv;
const MAX_HISTORY = 120;

const historyReducer = (state, action) => {
  switch (action.type) {
    case "commit":
      if (action.project === state.project) return state;
      // 같은 몸짓(막대·색 고르기를 한 번 끄는 동안)의 편집은 실행 취소 한 단계로 합친다
      if (action.merge && action.merge === state.merge) return { ...state, project: action.project, future: [] };
      return { ...state, project: action.project, past: [...state.past.slice(-MAX_HISTORY + 1), { project: state.project, label: action.label }], future: [], merge: action.merge || null };
    case "replace":
      return { ...state, project: action.project, merge: null };
    case "undo": {
      let { project, past, future } = state;
      let count = 0;
      for (let i = 0; i < action.steps && past.length; i += 1) {
        const last = past.at(-1);
        future = [{ project, label: last.label }, ...future];
        project = last.project;
        past = past.slice(0, -1);
        count += 1;
      }
      return { ...state, project, past, future, lastCount: count, merge: null };
    }
    case "redo": {
      if (!state.future.length) return state;
      const [next, ...future] = state.future;
      return { ...state, project: next.project, past: [...state.past, { project: state.project, label: next.label }], future, merge: null };
    }
    case "saved":
      return { ...state, saved: action.project ?? state.project };
    default:
      return state;
  }
};

const fileName = (filePath) => String(filePath || "").split(/[\\/]/).pop();
const stripExt = (name) => name.replace(/\.[^.]+$/, "");
const errorPayload = (error) => ({ error: { message: error?.message || String(error), code: error?.name === "CommandError" ? "COMMAND" : error?.code || "APP" } });
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const withTimeout = (promise, seconds) => Promise.race([promise.then((value) => ({ done: true, value })), sleep(Math.max(0, seconds) * 1000).then(() => ({ done: false }))]);

/** get_frames의 region → 화면 비율 상자 { x, y, w, h } (없으면 null) */
const REGIONS = {
  "top-left": [0, 0], top: [0.25, 0], "top-right": [0.5, 0],
  left: [0, 0.25], center: [0.25, 0.25], right: [0.5, 0.25],
  "bottom-left": [0, 0.5], bottom: [0.25, 0.5], "bottom-right": [0.5, 0.5],
};
const regionBox = (region) => {
  if (!region) return null;
  if (typeof region === "string") {
    const spot = REGIONS[region];
    if (!spot) throw new Error(`region은 ${Object.keys(REGIONS).join(", ")} 또는 { x, y, width, height }(0~1)예요.`);
    return { x: spot[0], y: spot[1], w: 0.5, h: 0.5 };
  }
  const clamp = (value, low, high) => Math.min(high, Math.max(low, Number(value)));
  const w = clamp(region.width ?? region.w ?? 0.5, 0.05, 1);
  const h = clamp(region.height ?? region.h ?? 0.5, 0.05, 1);
  return { x: clamp(region.x ?? 0, 0, 1 - w), y: clamp(region.y ?? 0, 0, 1 - h), w, h };
};

const bytesToBase64 = (bytes) => {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let binary = "";
  for (let i = 0; i < view.length; i += 0x8000) binary += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(binary);
};

/** 화면의 캐릭터·글자 필드 이름 → update_overlay 인자 이름 */
const OVERLAY_ARGS = { anim: "animation", boxColor: "box_color" };

/** 복사한 것을 시스템 클립보드 글로 실을 때의 머리 (다른 탭·창에 붙여 넣을 수 있게) */
const CLIPBOARD_MARK = "wecut-clipboard:";
const CLIPBOARD_KEY = "wecut-clipboard";

/** 출력 구간 → 그 장면에 붙일 원본 구간 (첫 조각) */
// 원본 여럿·순서를 바꾼 클립 경계에 걸치면 가장 긴 조각 (첫 조각이 경계의 부스러기일 수 있다)
const anchor = (project, start, end) => longestSource(project, start, end);

/** 글을 치는 칸(자막·글자·찾기·숫자)인가 */
const isTextField = (el) => !!el?.closest?.("input:not([type=range]):not([type=checkbox]):not([type=radio]):not([type=color]), textarea, [contenteditable='true']");

/**
 * @param {{ initial: { project, transcripts, filePath, name, missing }, payload, onReady }} props
 */
const Editor = ({ initial, payload, onReady }) => {
  // 되살린 편집(복구 파일)은 저장하지 않은 편집으로 연다
  const [history, dispatch] = useReducer(historyReducer, { project: initial.project, past: [], future: [], saved: initial.recoveredAt ? null : initial.project });
  const { project } = history;
  const projectRef = useRef(project);
  projectRef.current = project;
  const [filePath, setFilePath] = useState(initial.filePath || null);
  const [title, setTitle] = useState(initial.name || "새 프로젝트");
  const [transcripts, setTranscripts] = useState(() => {
    const entries = Object.entries(initial.transcripts || {}).map(([id, value]) => [id, { ...value, media: id }]);
    return Object.fromEntries(entries);
  });
  const transcriptsRef = useRef(transcripts);
  transcriptsRef.current = transcripts;
  const [transcriptsSaved, setTranscriptsSaved] = useState(transcripts);
  // 소리 크기·그림은 파일 경로로 둔다 (영상 번호는 되돌리기 뒤 다른 영상에 다시 쓰일 수 있다)
  const [levelsByPath, setLevelsByPath] = useState({});
  const [thumbsByPath, setThumbsByPath] = useState({});
  const levels = useMemo(() => Object.fromEntries(project.media.filter((item) => levelsByPath[item.path]).map((item) => [item.id, levelsByPath[item.path]])), [project.media, levelsByPath]);
  const thumbs = useMemo(() => Object.fromEntries(project.media.filter((item) => thumbsByPath[item.path]).map((item) => [item.id, thumbsByPath[item.path]])), [project.media, thumbsByPath]);
  const levelsRef = useRef(levels);
  levelsRef.current = levels;
  const levelsByPathRef = useRef(levelsByPath);
  levelsByPathRef.current = levelsByPath;
  // 화면 움직임은 멈춘 화면을 찾을 때만 잰다 (영상을 모두 풀어야 해서 열 때마다 재지 않는다)
  const [motionByPath, setMotionByPath] = useState({});
  const motion = useMemo(() => Object.fromEntries(project.media.filter((item) => motionByPath[item.path]).map((item) => [item.id, motionByPath[item.path].motion])), [project.media, motionByPath]);
  const brightness = useMemo(() => Object.fromEntries(project.media.filter((item) => motionByPath[item.path]).map((item) => [item.id, motionByPath[item.path].brightness])), [project.media, motionByPath]);
  const motionRef = useRef(motion);
  motionRef.current = motion;
  const brightnessRef = useRef(brightness);
  brightnessRef.current = brightness;
  const motionJobs = useRef(new Map());
  const [characters, setCharacters] = useState(new Map());
  const charactersRef = useRef(characters);
  charactersRef.current = characters;
  const [selection, setSelection] = useState(null);
  const selectionRef = useRef(selection);
  selectionRef.current = selection;
  const [menu, setMenu] = useState(null); // 오른쪽 클릭 메뉴 { x, y, target }
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [rate, setRate] = useState(1); // 미리 보기 배속
  const [findOpen, setFindOpen] = useState(0); // 자막 찾아 바꾸기 칸 열기 (늘 때마다 연다)
  const [marks, setMarks] = useState([]);
  const [panel, setPanel] = useState("transcript");
  const [pxPerSec, setPxPerSec] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [notice, setNotice] = useState(null);
  const [missing, setMissing] = useState(initial.missing || []);
  const [notes, setNotes] = useState(initial.notes || []);
  const [stt, setStt] = useState(null); // { phase, percent, message }
  const sttRef = useRef(stt);
  sttRef.current = stt;
  const [sttStatus, setSttStatus] = useState(null);
  const [exportState, setExportState] = useState(null); // { open, running, ratio, output, result, error }
  const [silenceOpen, setSilenceOpen] = useState(false);
  const [aiLog, setAiLog] = useState([]);
  const [aiBusy, setAiBusy] = useState(null);
  const [aiConnected, setAiConnected] = useState(!!payload.aiConnected);
  const [aiFolders, setAiFolders] = useState(payload.aiFolders || []);
  const [sttModel, setSttModel] = useState(payload.sttModel || "large-v3-turbo");
  const [editCue, setEditCue] = useState(null);
  const clock = useMemo(() => createClock(), []);
  const playerRef = useRef(null);
  const busyTimer = useRef(0);
  const sttJob = useRef(null);
  // 지금 인식하는 영상들 (전체 진행률·남은 시간): { items: [{ path, duration }], eta }
  const sttPlan = useRef(null);
  const exportJob = useRef({ running: false, ratio: 0, output: null, result: null, error: null, promise: null });
  const titleRef = useRef(title);
  titleRef.current = title;
  const filePathRef = useRef(filePath);
  filePathRef.current = filePath;

  const laid = useMemo(() => layout(project), [project]);
  const total = useMemo(() => totalDuration(project), [project]);
  const dirty = (history.saved !== project) || transcripts !== transcriptsSaved;

  useEffect(() => {
    api.setDirty(dirty);
  }, [dirty]);

  // 복구 파일: 저장하지 않은 편집을 멈춘 지 4초 뒤(계속 고치면 30초마다) 적어 둔다. 앱이 멈추거나 꺼져도 다음에 켜면 되살린다.
  const recoveryWrite = useRef({ timer: 0, last: 0 });
  useEffect(() => {
    const slot = recoveryWrite.current;
    clearTimeout(slot.timer);
    if (!dirty || !api.recovery) return undefined;
    const write = () => {
      slot.last = Date.now();
      api.recovery.write({ text: serializeProject(projectRef.current, transcriptsRef.current, filePathRef.current), title: titleRef.current }).catch(() => {});
    };
    if (Date.now() - slot.last > 30000 && slot.last) write();
    else slot.timer = setTimeout(write, slot.last ? 4000 : 1500);
    return () => clearTimeout(slot.timer);
  }, [dirty, project, transcripts]);

  const flash = useCallback((message, kind = "info") => setNotice({ message, kind, id: Date.now() }), []);
  useEffect(() => {
    if (initial.recoveredAt) flash("저장하지 않았던 편집을 되살렸어요. 저장해 주세요 (Ctrl+S).");
  }, [initial.recoveredAt, flash]);
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(null), notice.kind === "error" ? 7000 : 2800);
    return () => clearTimeout(timer);
  }, [notice]);

  const showMarks = useCallback((ranges) => {
    if (!ranges?.length) return;
    const id = Date.now() + Math.random();
    setMarks((current) => [...current, ...ranges.slice(0, 400).map((range, index) => ({ ...range, id: `${id}-${index}` }))]);
    setTimeout(() => setMarks((current) => current.filter((mark) => !String(mark.id).startsWith(String(id)))), 2600);
  }, []);

  // 바로 다음 부탁(AI가 연달아 보낸 편집)이 새 프로젝트를 보도록 ref도 곧바로 고친다
  // merge: 같은 열쇠로 잇달아 들어온 편집(막대 한 번 끌기)은 실행 취소 한 단계로 합친다 (lib/gesture.js)
  const commit = useCallback((next, label, merge = null) => {
    if (next === projectRef.current) return;
    projectRef.current = next;
    dispatch({ type: "commit", project: next, label, merge });
  }, []);

  // 손 편집도 AI와 같은 명령(desktop/video/commands.js)으로 한다. 바뀐 프로젝트는 실행 취소 한 단계, 안 되면 까닭을 알린다
  const stateRef = useRef(null);
  const sharedShown = useRef(null);
  const runEdit = useCallback(
    (name, args, { label, merge = null, announce = false } = {}) => {
      try {
        const result = runCommand(stateRef.current(), name, args);
        if (result.project) commit(result.project, label || result.label || COMMAND_LABELS[name], merge);
        if (announce && result.text) flash(result.text.split("\n")[0]);
        else if (result.shared && (!merge || merge !== sharedShown.current)) flash(result.shared);
        if (merge) sharedShown.current = merge;
        return result;
      } catch (error) {
        flash(error instanceof CommandError ? error.message : `${COMMAND_LABELS[name] || name}: ${error.message}`, "error");
        return null;
      }
    },
    [commit, flash]
  );

  // ── 원본 영상 자료: 소리 크기·그림 ──
  const mediaKey = project.media.map((item) => item.path).join("|");
  useEffect(() => {
    let alive = true;
    api.setMediaPaths(projectRef.current.media.map((item) => item.path));
    for (const item of projectRef.current.media) {
      if (!levelsByPathRef.current[item.path]) {
        api.media
          .levels(item)
          .then((bytes) => alive && setLevelsByPath((current) => ({ ...current, [item.path]: levelsFromBytes(bytes) })))
          .catch(() => alive && setLevelsByPath((current) => ({ ...current, [item.path]: new Float32Array(0) })));
      }
      api.media.thumbs(item).then((info) => alive && info && setThumbsByPath((current) => ({ ...current, [item.path]: info })));
    }
    return () => {
      alive = false;
    };
  }, [mediaKey]);

  /** 프로젝트의 모든 원본 영상의 화면 움직임·밝기 (이미 잰 것은 바로). 메인이 한 번에 하나씩, 부탁한 차례로 잰다 */
  const ensureMotion = useCallback(
    () =>
      Promise.all(
        projectRef.current.media.map((item) => {
          if (!motionJobs.current.has(item.path)) {
            const job = api.media
              .motion(item)
              .then((bytes) => ({ motion: motionFromBytes(bytes), brightness: brightnessFromBytes(bytes) }))
              .catch(() => ({ motion: new Float32Array(0), brightness: new Float32Array(0) }))
              .then((values) => {
                setMotionByPath((current) => ({ ...current, [item.path]: values }));
                motionRef.current = { ...motionRef.current, [item.id]: values.motion };
                brightnessRef.current = { ...brightnessRef.current, [item.id]: values.brightness };
                return values;
              });
            job.done = false;
            job.then(() => (job.done = true));
            motionJobs.current.set(item.path, job);
          }
          return motionJobs.current.get(item.path);
        })
      ),
    []
  );
  /** 화면 분석이 끝난 원본 수 */
  const motionProgress = () => {
    const media = projectRef.current.media;
    return { done: media.filter((item) => motionJobs.current.get(item.path)?.done).length, total: media.length };
  };

  /**
   * 프로젝트가 쓰는 캐릭터(장표 포함)의 그림을 읽어 둔다. 앱에 든 그림이 수백 장이라 목록만 먼저 읽고, 그림은 쓰는 것만 읽는다.
   * 장면을 그림으로 만들기 전에는 이것을 기다린다 (안 기다리면 캐릭터가 빠진 장면이 나간다).
   */
  const imageJobs = useRef(new Map());
  const ensureImages = useCallback(async (target) => {
    const used = [...new Set(target.overlays.filter((item) => item.kind === "character").map((item) => item.character))];
    await Promise.all(
      used.map((id) => {
        const entry = charactersRef.current.get(id);
        if (!entry || entry.image || entry.broken) return null;
        if (!imageJobs.current.has(entry.url)) {
          const job = new Promise((resolve) => {
            const image = new Image();
            image.crossOrigin = "anonymous";
            image.onload = () => resolve({ image });
            image.onerror = () => resolve({ image: null, broken: true });
            image.src = entry.url;
          }).then((loaded) => {
            imageJobs.current.delete(entry.url);
            const now = charactersRef.current.get(id);
            if (now?.url !== entry.url) return;
            const map = new Map(charactersRef.current).set(id, { ...now, ...loaded });
            charactersRef.current = map;
            setCharacters(map);
          });
          imageJobs.current.set(entry.url, job);
        }
        return imageJobs.current.get(entry.url);
      })
    );
  }, []);

  /** 캐릭터(장표 포함) 목록을 다시 읽는다. 이미 읽은 그림은 다시 받지 않는다 */
  const reloadCharacters = useCallback(async () => {
    const list = await api.characters();
    const known = charactersRef.current;
    const map = new Map(list.map((item) => {
      const loaded = known.get(item.id);
      return [item.id, loaded?.image && loaded.url === item.url ? { ...item, image: loaded.image } : item];
    }));
    charactersRef.current = map;
    setCharacters(map);
    return map;
  }, []);

  useEffect(() => {
    reloadCharacters();
    return api.on("characters:changed", () => reloadCharacters());
  }, [reloadCharacters]);

  useEffect(() => {
    ensureImages(project);
  }, [ensureImages, project.overlays, characters]);

  useEffect(() => {
    api.stt.status().then(setSttStatus);
  }, [stt?.phase]);

  // ── 재생 ──
  useEffect(() => {
    playerRef.current?.setProject(project);
  }, [project]);

  const onPlayer = useCallback(
    (player) => {
      playerRef.current = player;
      if (player) {
        player.setProject(projectRef.current);
        onReady?.();
      }
    },
    [onReady]
  );

  const seek = useCallback((t) => playerRef.current?.seek(Math.max(0, Math.min(totalDuration(projectRef.current), t))), []);
  const togglePlay = useCallback(() => playerRef.current?.toggle(), []);

  // ── 저장 ──
  const save = useCallback(
    async ({ saveAs = false, target = null } = {}) => {
      const suggested = stripExt(titleRef.current || "프로젝트");
      // 쓰는 동안 AI가 편집해도, 실제로 저장한 판만 '저장됨'으로 친다
      const snapshot = projectRef.current;
      const transcriptsSnapshot = transcriptsRef.current;
      const text = serializeProject(snapshot, transcriptsSnapshot, target || (saveAs ? null : filePathRef.current));
      let result = await api.save({ text, saveAs, target, suggestedName: suggested });
      if (!result) return null;
      if (result.error) {
        flash(result.error, "error");
        return result;
      }
      // 처음 저장한 경로 기준 상대 경로로 다시 적는다
      if (!filePathRef.current || saveAs || target) {
        const again = serializeProject(snapshot, transcriptsSnapshot, result.filePath);
        if (again !== text) result = (await api.save({ text: again, target: result.filePath })) || result;
      }
      dispatch({ type: "saved", project: snapshot });
      setTranscriptsSaved(transcriptsSnapshot);
      setFilePath(result.filePath);
      setTitle(stripExt(result.name));
      flash(`저장했어요: ${result.name}`);
      return result;
    },
    [flash]
  );

  useEffect(
    () =>
      api.on("app:close-request", async () => {
        const result = await save();
        api.answerClose(!!result && !result.error);
      }),
    [save]
  );

  // ── 음성 인식 ──
  useEffect(
    () =>
      api.on("stt:progress", (progress) => {
        if (!projectRef.current.media.some((item) => item.path.toLowerCase() === String(progress.path).toLowerCase())) return;
        if (progress.phase === "done") return setStt(null);
        // 여러 영상을 차례로 인식하면 영상마다 0%부터 다시 시작한다: 전체 기준 진행률과 (몇 번째/몇 개)를 함께 보인다
        const plan = sttPlan.current;
        const index = plan ? plan.items.findIndex((item) => item.path.toLowerCase() === String(progress.path).toLowerCase()) : -1;
        const count = plan?.items.length || 1;
        const ratio = progress.phase === "recognize" ? (progress.percent || 0) / 100 : 0;
        const overall = plan && index >= 0 ? overallRatio(plan.items, index, ratio) : ratio;
        const remaining = progress.phase === "recognize" && plan ? plan.eta.update(overall) : null;
        setStt({ ...progress, index: index >= 0 ? index + 1 : 1, count, overall: Math.round(overall * 100), remaining });
      }),
    []
  );

  /**
   * 대본이 없는 원본을 모두 인식한다.
   * @param {string} model
   * @param {{ vocabulary?: string, force?: boolean, range?: { start: number, end: number } }} options
   *   vocabulary: 단어장(고유명사·용어). force: 대본이 있어도 다시. range: 결과 영상 시간 이 구간만 다시 인식해 대본의 그 부분을 바꾼다.
   */
  const transcribe = useCallback(
    (model = sttModel, { vocabulary, force = false, range = null } = {}) => {
      if (sttJob.current) return sttJob.current;
      const current = projectRef.current;
      const words = vocabulary === undefined ? current.vocabulary || "" : String(vocabulary).trim();
      if (vocabulary !== undefined && words !== (current.vocabulary || "")) {
        const { vocabulary: _old, ...rest } = current;
        commit(words ? { ...rest, vocabulary: words } : rest, "단어장");
      }
      // 구간 다시 인식: 결과 영상 구간 → 원본 조각들 (대본이 있는 영상만)
      // 같은 원본의 조각(사이를 잘라 낸 곳)은 하나로 묶고, 걸친 옛 문장까지 넓혀 한 번에 다시 인식한다
      const pieces = range
        ? Object.values(
            outputToSource(current, range.start, range.end)
              .filter((piece) => transcriptsRef.current[piece.media])
              .reduce((byMedia, piece) => {
                const seen = byMedia[piece.media];
                byMedia[piece.media] = seen ? { ...seen, start: Math.min(seen.start, piece.start), end: Math.max(seen.end, piece.end) } : { ...piece };
                return byMedia;
              }, {})
          ).map((piece) => ({ ...piece, ...expandRange(transcriptsRef.current[piece.media], piece.start, piece.end) }))
        : null;
      const targets = range
        ? pieces.map((piece) => ({ item: current.media.find((media) => media.id === piece.media), piece }))
        : current.media.filter((item) => item.hasAudio && (force || !transcriptsRef.current[item.id])).map((item) => ({ item, piece: null }));
      if (!targets.length) return Promise.resolve({ count: 0, replaced: 0 });
      sttPlan.current = { items: targets.map(({ item, piece }) => ({ path: item.path, duration: piece ? piece.end - piece.start : item.duration })), eta: createEta() };
      setStt({ phase: "audio", percent: 0, index: 1, count: targets.length, overall: 0 });
      const job = (async () => {
        let count = 0;
        let replaced = 0;
        for (const { item, piece } of targets) {
          const result = await api.stt.transcribe({ path: item.path, model, vocabulary: words, force, ...(piece ? { range: { start: piece.start, end: piece.end } } : {}) });
          if (result.error) throw new Error(result.error);
          let transcript = { media: item.id, ...result.transcript };
          if (piece) {
            const merged = replaceSegments(transcriptsRef.current[item.id], result.transcript.segments, piece.start, piece.end);
            transcript = { ...merged.transcript, media: item.id };
            replaced += merged.added;
          }
          const next = { ...transcriptsRef.current, [item.id]: transcript };
          transcriptsRef.current = next;
          setTranscripts(next);
          count += 1;
        }
        return { count, replaced };
      })();
      sttJob.current = job;
      job
        .then(({ count }) => {
          if (count) {
            flash(range ? "그 구간을 다시 인식했어요." : "대본을 만들었어요. 옆 '대본'에서 말을 골라 자를 수 있어요.");
            setPanel("transcript");
          }
        })
        .catch((error) => {
          setStt({ phase: "error", percent: 0, message: error.message });
          flash(error.message, "error");
        })
        .finally(() => {
          sttJob.current = null;
          sttPlan.current = null;
          setStt((value) => (value?.phase === "error" ? value : null));
        });
      return job;
    },
    [flash, sttModel, commit]
  );

  // ── 내보내기 ──
  const startExport = useCallback(
    async ({ output, quality }) => {
      const job = exportJob.current;
      if (job.running) throw new Error("이미 내보내는 중이에요.");
      // 컷 자리를 장면 경계에 맞춰야 자막·캐릭터 시간이 내보낸 영상과 어긋나지 않는다
      const snapshot = snapToFrames(projectRef.current);
      job.running = true;
      job.cancelled = false;
      job.ratio = 0;
      job.remaining = null;
      // 남은 시간: 준비(자막 그리기·인코더 깨우기)로 처음 진행률이 느린 것을 빼고, 진행률이 움직인 뒤의 빠르기로 잰다
      job.eta = createEta();
      job.output = output;
      job.result = null;
      job.error = null;
      setExportState((current) => ({ ...(current || {}), open: true, running: true, ratio: 0, output, result: null, error: null, phase: "prepare" }));
      job.promise = (async () => {
        try {
          const subtitleFrames = await renderSubtitleFrames(snapshot);
          const overlays = await exportOverlays(snapshot, charactersRef.current);
          if (job.cancelled) throw Object.assign(new Error("내보내기를 그만뒀어요."), { code: "CANCELLED" });
          setExportState((current) => ({ ...current, phase: "encode" }));
          const result = await api.exporter.start({ project: snapshot, output, quality, subtitleFrames, overlays });
          if (result.error) throw Object.assign(new Error(result.error), { code: result.code });
          job.result = result;
          setExportState((current) => ({ ...current, running: false, ratio: 1, result }));
          return result;
        } catch (error) {
          job.error = error.message;
          setExportState((current) => ({ ...current, running: false, error: error.code === "CANCELLED" ? null : error.message, cancelled: error.code === "CANCELLED" }));
          throw error;
        } finally {
          job.running = false;
        }
      })();
      job.promise.catch(() => {});
      return job.promise;
    },
    []
  );

  useEffect(
    () =>
      api.on("export:progress", ({ ratio, elapsed, phase }) => {
        const job = exportJob.current;
        job.ratio = ratio;
        job.remaining = job.eta ? job.eta.update(ratio) : null;
        // 웹판은 단계(올리기·기다리기·만들기·받기)도 알린다
        setExportState((current) => (current ? { ...current, ratio, elapsed, remaining: job.remaining, ...(phase ? { phase } : {}) } : current));
      }),
    []
  );

  const openExport = useCallback(() => {
    setExportState((current) => (current?.running ? { ...current, open: true } : { open: true, running: false, ratio: 0, quality: payload.exportQuality || "normal" }));
  }, [payload.exportQuality]);

  // ── 편집 동작 (화면) ──
  // 잘라 낸 뒤 재생 위치는 보던 그림에 그대로 둔다: 뒤에 있었으면 잘린 길이만큼 당기고, 잘린 곳 안이었으면 이음매로.
  const keepPlayhead = useCallback(
    (start, end) => {
      const t = clock.t;
      if (t >= end) seek(t - (end - start));
      else if (t > start) seek(start);
    },
    [clock, seek]
  );

  const deleteSelection = useCallback(() => {
    const current = projectRef.current;
    if (!selection) return;
    if (selection.kind === "range") {
      const next = cutOutputRanges(current, [{ start: selection.start, end: selection.end }]);
      if (totalDuration(next) < 0.05) return flash("영상이 모두 잘려요.", "error");
      commit(next, "자르기");
      keepPlayhead(selection.start, selection.end);
    } else if (selection.kind === "clip") {
      const clip = layout(current).find((item) => item.id === selection.id);
      if (!clip) return;
      if (current.clips.length === 1) return flash("마지막 클립은 지울 수 없어요.", "error");
      commit(cutOutputRanges(current, [{ start: clip.start, end: clip.end }]), "클립 지우기");
      keepPlayhead(clip.start, clip.end);
    } else if (selection.kind === "subtitle") {
      runEdit("delete_subtitles", { ids: [selection.id] });
    } else if (selection.kind === "overlay") {
      runEdit("remove_overlays", { ids: [selection.id] });
    }
    setSelection(null);
  }, [selection, commit, keepPlayhead, flash, runEdit]);

  /** 2: 고른 영상 블록(클립·구간)을 지우고 뒤를 당겨 붙인다. 자막·캐릭터는 건드리지 않는다. */
  const rippleDelete = useCallback(() => {
    if (selection?.kind === "clip" || selection?.kind === "range") return deleteSelection();
    return flash("지울 영상 블록을 먼저 눌러 고르세요.", "error");
  }, [selection, deleteSelection, flash]);

  const split = useCallback(() => {
    const next = splitAt(projectRef.current, clock.t);
    if (next.clips.length !== projectRef.current.clips.length) commit(next, "나누기");
  }, [clock, commit]);

  const addSubtitleAt = useCallback(
    (t = clock.t, text = "자막") => {
      const current = projectRef.current;
      const end = Math.min(totalDuration(current), t + 2);
      if (end - t < 0.2) return;
      const piece = anchor(current, t, end);
      if (!piece) return;
      const { subtitles, added } = addCues(current.subtitles, [{ ...piece, text }]);
      commit({ ...current, subtitles }, "자막 넣기");
      setSelection({ kind: "subtitle", id: added[0].id });
      setPanel("subtitles");
      setEditCue(added[0].id);
    },
    [clock, commit]
  );

  const addOverlay = useCallback(
    (kind, value) => {
      const current = projectRef.current;
      const t = clock.t;
      const end = Math.min(totalDuration(current), t + (kind === "text" ? 3 : 4));
      const piece = anchor(current, t, end);
      if (!piece) return;
      const frameAspect = current.output.width / current.output.height;
      let item;
      if (kind === "character") {
        const character = charactersRef.current.get(value);
        const spot = positionOf(DEFAULT_CHARACTER.position, DEFAULT_CHARACTER.size, character ? character.width / character.height : 1, frameAspect);
        item = { kind, character: value, size: DEFAULT_CHARACTER.size, ...spot, anim: DEFAULT_CHARACTER.anim, flip: false };
      } else {
        const text = value || "제목을 쓰세요";
        const spot = positionOf(DEFAULT_TEXT.position, DEFAULT_TEXT.size, 6, frameAspect, textBoxHeight(text, DEFAULT_TEXT.size));
        item = { kind, text, size: DEFAULT_TEXT.size, ...spot, anim: DEFAULT_TEXT.anim, color: DEFAULT_TEXT.color, box: true, boxColor: DEFAULT_TEXT.boxColor };
      }
      const overlay = { id: nextId(current.overlays), media: piece.media, start: r3(piece.start), end: r3(piece.end), ...item };
      commit({ ...current, overlays: [...current.overlays, overlay] }, kind === "character" ? "캐릭터 넣기" : "글자 넣기");
      setSelection({ kind: "overlay", id: overlay.id });
    },
    [clock, commit]
  );

  /** 캐릭터·글자 고치기 (update_overlay와 같은 문). change는 화면의 이름(anim, boxColor 등)으로 받는다 */
  const updateOverlay = useCallback(
    (id, change, label = "캐릭터·글자 고치기", merge = null) => {
      const args = Object.fromEntries(Object.entries(change).map(([key, value]) => [OVERLAY_ARGS[key] || key, value]));
      runEdit("update_overlay", { id, ...args }, { label, merge });
    },
    [runEdit]
  );

  const updateCue = useCallback((id, change, label = "자막 고치기") => runEdit("edit_subtitles", { items: [{ id, ...change }] }, { label }), [runEdit]);

  /** 타임라인에서 끌어 옮긴 자막·캐릭터 (출력 시간) */
  const moveItem = useCallback(
    (kind, id, start, end) => {
      const from = Math.max(0, start);
      const to = Math.min(totalDuration(projectRef.current), end);
      if (to - from < 0.1) return;
      if (kind === "subtitle") updateCue(id, { start: from, end: to }, "자막 옮기기");
      else updateOverlay(id, { start: from, end: to }, "캐릭터·글자 옮기기");
    },
    [updateCue, updateOverlay]
  );

  const trim = useCallback(
    (clipId, edge, value) => {
      const current = projectRef.current;
      const clip = current.clips.find((item) => item.id === clipId);
      const info = current.media.find((item) => item.id === clip?.media);
      if (!clip || !info) return;
      commit(trimClip(current, clipId, edge, value, info.duration), "클립 다듬기");
    },
    [commit]
  );

  /** 음량 (set_volume과 같은 문): 고른 클립이면 그 클립만, 고른 구간이면 그 구간, 없으면 전체. change { gain?, muted? } */
  const setRangeAudio = useCallback(
    (change, label, merge = null) => {
      const args = { ...(change.gain !== undefined ? { gain_db: change.gain } : {}), ...(change.muted !== undefined ? { mute: change.muted } : {}) };
      const current = projectRef.current;
      if (selection?.kind === "clip") {
        const clip = layout(current).find((item) => item.id === selection.id);
        if (clip) runEdit("set_volume", { clip: clip.index + 1, ...args }, { label, merge });
      } else if (selection?.kind === "range") runEdit("set_volume", { start: selection.start, end: selection.end, ...args }, { label, merge });
      else runEdit("set_volume", args, { label, merge });
    },
    [selection, runEdit]
  );

  // ── 복사·붙여넣기·복제 ──
  // 복사한 것: { kind: "clips" | "subtitles" | "overlays", items, length }. 클립은 원본 파일 경로를 함께 적어 다른 탭에서도 같은 원본을 찾는다.
  const clipboardRef = useRef(null);

  /** 고른 것 → 복사할 것 (없으면 null) */
  const copyOf = useCallback((target) => {
    const current = projectRef.current;
    const laidNow = layout(current);
    const pathOf = (id) => current.media.find((item) => item.id === id)?.path;
    const clipsIn = (start, end) => {
      const items = piecesOf(current, start, end, laidNow).map((piece) => ({ ...piece, path: pathOf(piece.media) }));
      return items.length ? { kind: "clips", items, length: items.reduce((sum, item) => sum + item.out - item.in, 0) } : null;
    };
    if (target?.kind === "range") return clipsIn(target.start, target.end);
    if (target?.kind === "clip") {
      const clip = laidNow.find((item) => item.id === target.id);
      return clip ? clipsIn(clip.start, clip.end) : null;
    }
    // 자막·캐릭터는 고른 그 조각(누른 자리, 모르면 재생 위치에 가까운 조각) 하나의 길이로 잰다.
    // 같은 원본이 순서를 바꾸거나 복제한 클립에서 여러 번 보이면 첫 조각~끝 조각 사이 전체가 길이가 되면 안 된다.
    const one = (item) => pieceNear(item ? visiblePieces(laidNow, item) : [], target.at ?? clock.t);
    if (target?.kind === "subtitle") {
      const cue = current.subtitles.find((item) => item.id === target.id);
      const piece = one(cue);
      return piece ? { kind: "subtitles", items: [{ text: cue.text, offset: 0, length: piece.end - piece.start, from: piece.start }], length: piece.end - piece.start } : null;
    }
    if (target?.kind === "overlay") {
      const overlay = current.overlays.find((item) => item.id === target.id);
      const piece = one(overlay);
      return piece ? { kind: "overlays", items: [{ ...overlayAsArgs(overlay), offset: 0, length: piece.end - piece.start, from: piece.start }], length: piece.end - piece.start } : null;
    }
    return null;
  }, [clock]);

  const storeClipboard = useCallback((data) => {
    clipboardRef.current = data;
    try {
      localStorage.setItem(CLIPBOARD_KEY, JSON.stringify(data));
    } catch {
      // 저장 공간을 못 쓰면 이 탭 안에서만 붙여 넣는다
    }
    return `${CLIPBOARD_MARK}${JSON.stringify(data)}`;
  }, []);

  const storedClipboard = () => {
    if (clipboardRef.current) return clipboardRef.current;
    try {
      return JSON.parse(localStorage.getItem(CLIPBOARD_KEY) || "null");
    } catch {
      return null;
    }
  };

  /** 메뉴·오른쪽 클릭의 복사 (Ctrl+C는 copy 이벤트가 같은 일을 한다) */
  const copySelection = useCallback(
    (target = selectionRef.current) => {
      const data = copyOf(target);
      if (!data) return flash("복사할 것을 먼저 고르세요 (클립·구간·자막·캐릭터).", "error");
      const text = storeClipboard(data);
      navigator.clipboard?.writeText(text).catch(() => {});
      flash(`복사했어요 (${{ clips: "영상", subtitles: "자막", overlays: "캐릭터·글자" }[data.kind]}). ${MOD}+V로 재생 위치에 붙여 넣어요.`);
      return data;
    },
    [copyOf, storeClipboard, flash]
  );

  /** 붙여넣기: 복사한 것을 출력 시각 at에 (클립은 끼워 넣고, 자막·캐릭터는 그 시각부터 얹는다) */
  const pasteData = useCallback(
    (data, at = clock.t, label = "붙여넣기") => {
      if (!data?.items?.length) return flash("붙여 넣을 것이 없어요. 먼저 복사해 주세요.", "error");
      const current = projectRef.current;
      const total = totalDuration(current);
      if (data.kind === "clips") {
        const same = (a, b) => String(a || "").toLowerCase() === String(b || "").toLowerCase();
        const items = data.items.map((item) => {
          const media = current.media.find((entry) => same(entry.path, item.path)) || current.media.find((entry) => entry.id === item.media && !item.path);
          return media ? { media: media.id, start: item.in, end: item.out, ...(item.gain ? { gain_db: item.gain } : {}), ...(item.muted ? { mute: true } : {}) } : null;
        });
        if (items.some((item) => !item)) return flash("다른 영상의 클립이에요. 먼저 그 영상을 이 프로젝트에 이어 붙여 주세요 (파일 → 영상 이어 붙이기).", "error");
        const result = runEdit("insert_clips", { items, at }, { label });
        if (result?.focus) {
          const placed = layout(projectRef.current).find((clip) => Math.abs(clip.start - result.focus.start) < 1e-6);
          if (placed) setSelection({ kind: "clip", id: placed.id });
          showMarks([result.focus]);
        }
        return result;
      }
      if (at >= total - 0.1) return flash("영상 끝에는 붙일 수 없어요. 재생 위치를 앞으로 옮겨 주세요.", "error");
      if (data.kind === "subtitles") {
        const items = data.items.map((item) => ({ start: at + item.offset, end: Math.min(total, at + item.offset + item.length), text: item.text })).filter((item) => item.end - item.start > 0.1);
        const before = new Set(current.subtitles.map((cue) => cue.id));
        const result = runEdit("add_subtitles", { items }, { label });
        const added = projectRef.current.subtitles.find((cue) => !before.has(cue.id));
        if (added) setSelection({ kind: "subtitle", id: added.id });
        return result;
      }
      if (data.kind === "overlays") {
        // 여러 개를 한 번에 붙여도 실행 취소 한 단계: 같은 merge 열쇠
        const merge = `paste-${Date.now()}-${Math.random()}`;
        let result = null;
        for (const item of data.items) {
          result = runEdit(item.kind === "character" ? "add_character" : "add_text", { ...item.args, start: at + item.offset, end: Math.min(total, at + item.offset + item.length) }, { label, merge });
          if (!result) break;
        }
        const added = projectRef.current.overlays.at(-1);
        if (result && added) setSelection({ kind: "overlay", id: added.id });
        return result;
      }
      return null;
    },
    [clock, runEdit, flash, showMarks]
  );

  /** 복제: 고른 것 바로 뒤에 같은 것을 하나 더 */
  const duplicateSelection = useCallback(
    (target = selectionRef.current) => {
      const data = copyOf(target);
      if (!data) return flash("복제할 것을 먼저 고르세요 (클립·구간·자막·캐릭터).", "error");
      const laidNow = layout(projectRef.current);
      const end =
        target.kind === "range" ? target.end : target.kind === "clip" ? laidNow.find((clip) => clip.id === target.id)?.end : data.items[0].from + data.length;
      return pasteData(data, end, "복제");
    },
    [copyOf, pasteData, flash]
  );

  /** 잘라내기: 복사하고 지운다 (영상은 지우고 이어 붙인다) */
  const cutSelection = useCallback(() => {
    if (copySelection()) deleteSelection();
  }, [copySelection, deleteSelection]);

  // Ctrl+C·X·V: 메뉴(데스크톱 Electron의 복사·붙여넣기 역할)와 브라우저가 보내는 copy·cut·paste 이벤트로 받는다.
  // 글을 치는 칸이나 대본에서 글을 골라 둔 때는 보통 복사·붙여넣기를 그대로 둔다.
  useEffect(() => {
    const typing = (event) => event.target?.closest?.("input, textarea, select, [contenteditable='true']") || !window.getSelection()?.isCollapsed;
    const onCopy = (event) => {
      if (typing(event) || !selectionRef.current) return;
      const data = copyOf(selectionRef.current);
      if (!data) return;
      event.preventDefault();
      event.clipboardData?.setData("text/plain", storeClipboard(data));
      if (event.type === "cut") deleteRef.current();
      else flash(`복사했어요. ${MOD}+V로 재생 위치에 붙여 넣어요.`);
    };
    const onPaste = (event) => {
      if (typing(event)) return;
      const text = event.clipboardData?.getData("text/plain") || "";
      let data = null;
      if (text.startsWith(CLIPBOARD_MARK)) {
        try {
          data = JSON.parse(text.slice(CLIPBOARD_MARK.length));
        } catch {
          data = null;
        }
      } else if (!text) data = storedClipboard();
      if (!data) return;
      event.preventDefault();
      pasteData(data);
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCopy);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCopy);
      document.removeEventListener("paste", onPaste);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [copyOf, storeClipboard, pasteData, flash]);
  const deleteRef = useRef(deleteSelection);
  deleteRef.current = deleteSelection;

  /** 고른 클립을 앞(-1)·뒤(+1)로 한 칸 (move_clip과 같은 문) */
  const moveSelectedClip = useCallback(
    (step, target = selectionRef.current) => {
      if (target?.kind !== "clip") return flash("옮길 클립을 먼저 눌러 고르세요.", "error");
      const laidNow = layout(projectRef.current);
      const clip = laidNow.find((item) => item.id === target.id);
      if (!clip) return null;
      const to = clip.index + 1 + step;
      if (to < 1 || to > laidNow.length) return flash(step < 0 ? "이미 맨 앞 클립이에요." : "이미 맨 끝 클립이에요.", "error");
      const result = runEdit("move_clip", { clip: clip.index + 1, to });
      if (result?.focus) showMarks([result.focus]);
      return result;
    },
    [runEdit, flash, showMarks]
  );

  /** 클립을 to번째(1부터) 자리로 (손잡이를 끌어 놓았을 때) */
  const moveClipTo = useCallback(
    (clipId, to) => {
      const laidNow = layout(projectRef.current);
      const clip = laidNow.find((item) => item.id === clipId);
      if (!clip || to === clip.index + 1) return;
      const result = runEdit("move_clip", { clip: clip.index + 1, to });
      if (result?.focus) showMarks([result.focus]);
    },
    [runEdit, showMarks]
  );

  /** I·O: 고른 구간의 시작·끝을 재생 위치로 (구간이 없으면 처음·끝까지로 만든다) */
  const markRange = useCallback(
    (edge) => {
      const t = clock.t;
      const total = totalDuration(projectRef.current);
      const range = selectionRef.current?.kind === "range" ? selectionRef.current : null;
      const start = edge === "in" ? t : range && range.start < t - 0.05 ? range.start : 0;
      const end = edge === "out" ? t : range && range.end > t + 0.05 ? range.end : total;
      if (end - start < 0.05) return flash(edge === "in" ? "구간 시작은 끝보다 앞이어야 해요." : "구간 끝은 시작보다 뒤여야 해요.", "error");
      return setSelection({ kind: "range", start, end });
    },
    [clock, flash]
  );

  /** 화면 돌리기 (시계 방향 각도): 고른 클립, 없으면 재생 위치에 보이는 클립의 원본 영상 */
  const turnVideo = useCallback(
    (degrees, target = null) => {
      const laidNow = layout(projectRef.current);
      const picked = selectionRef.current?.kind === "clip" ? laidNow.find((item) => item.id === selectionRef.current.id) : null;
      const clip = target || picked || locate(projectRef.current, clock.t, laidNow)?.clip || laidNow[0];
      if (clip) runEdit("rotate_video", { clip: laidNow.findIndex((item) => item.id === clip.id) + 1, degrees }, { announce: true });
    },
    [clock, runEdit]
  );

  /** ↑·↓: 이전·다음 편집점 (클립 경계) */
  const jumpEdit = useCallback(
    (step) => {
      const points = editPoints(projectRef.current);
      const t = clock.t;
      const target = step < 0 ? [...points].reverse().find((point) => point < t - 0.01) : points.find((point) => point > t + 0.01);
      if (target !== undefined) seek(target);
    },
    [clock, seek]
  );

  /** 지금 장면을 그림(PNG, 결과 영상 크기)으로 저장 — 자막·캐릭터가 얹힌, 내보낸 영상의 그 장면과 같은 모습 */
  const saveFrame = useCallback(async () => {
    const current = projectRef.current;
    const t = Math.min(clock.t, Math.max(0, totalDuration(current) - 0.01));
    const where = locate(current, t);
    const media = current.media.find((item) => item.id === where?.clip.media);
    let bytes = null;
    try {
      bytes = media ? await api.media.frame({ path: media.path, time: where.src, width: current.output.width, turn: turnOf(media) }) : null;
    } catch {
      bytes = null;
    }
    if (!bytes) return flash("이 장면의 그림을 꺼내지 못했어요.", "error");
    await ensureImages(current);
    const png = await composeFramePng(current, t, bytes, { characters: charactersRef.current });
    const saved = await api.image.save({ bytes: png, suggestedName: `${stripExt(titleRef.current || "장면")} ${formatTime(t, 1).replace(/:/g, "-")}` });
    if (saved) flash(`장면을 그림으로 저장했어요: ${fileName(saved)}`);
    return saved;
  }, [clock, flash]);

  // ── 자막 나누기·합치기 ──
  /** 자막 나누기: 재생 위치가 자막 안이면 그 시각에서, 글은 caret(글자 번호)이 있으면 거기서 */
  // text: 자막 칸에서 고치던 글 (아직 넣지 않았으면 먼저 넣고 나눈다. 둘이 실행 취소 한 단계)
  const splitCueAt = useCallback(
    (id, caret = null, text = null) => {
      const merge = `split-${id}-${Date.now()}-${Math.random()}`;
      if (text !== null && text !== projectRef.current.subtitles.find((item) => item.id === id)?.text) {
        if (!runEdit("edit_subtitles", { items: [{ id, text }] }, { label: "자막 나누기", merge })) return null;
      }
      const current = projectRef.current;
      const cue = current.subtitles.find((item) => item.id === id);
      if (!cue) return null;
      const t = clock.t;
      const inside = visiblePieces(layout(current), cue).some((piece) => t > piece.start + 0.05 && t < piece.end - 0.05);
      const args = { id, ...(inside ? { at: t } : {}), ...(caret > 0 && caret < cue.text.length ? { split_at: caret } : {}) };
      const result = runEdit("split_subtitle", args, { merge });
      if (result?.project) setSelection({ kind: "subtitle", id });
      return result;
    },
    [clock, runEdit]
  );

  /** 다음 자막과 합치기 (결과 영상에서 보이는 순서로 바로 다음) */
  const mergeCueNext = useCallback(
    (id, at = selectionRef.current?.id === id ? selectionRef.current.at : undefined) => {
      const current = projectRef.current;
      const laidNow = layout(current);
      const cue = current.subtitles.find((item) => item.id === id);
      const piece = pieceNear(cue ? visiblePieces(laidNow, cue) : [], at ?? clock.t);
      if (!piece) return flash("이 자막은 잘려서 보이지 않아요.", "error");
      // 원본 순서가 아니라 화면 순서로 바로 뒤에 보이는 자막. 원본에서 떨어져 있으면 merge_subtitles가 합치지 않고 까닭을 알린다
      const next = current.subtitles
        .filter((item) => item.id !== id)
        .flatMap((item) => visiblePieces(laidNow, item).map((other) => ({ cue: item, start: other.start })))
        .filter((row) => row.start >= piece.start + 0.01)
        .sort((a, b) => a.start - b.start)[0];
      if (!next) return flash("뒤에 합칠 자막이 없어요.", "error");
      const result = runEdit("merge_subtitles", { ids: [id, next.cue.id] });
      if (result?.project) setSelection({ kind: "subtitle", id: projectRef.current.subtitles.some((item) => item.id === id) ? id : next.cue.id });
      return result;
    },
    [clock, runEdit, flash]
  );

  // 방금 초점이 빠져나간 글 칸과 그때 고른 자리 (웹판 메뉴의 잘라내기·복사·붙여넣기가 쓴다)
  // 시간에 기대지 않는다: 편집 화면 안을 누르지 않았는데 초점이 빠진 칸(웹판의 바깥 틀 메뉴를 누름)만 적고,
  // 사람이 편집 화면 안에서 무엇이든 누르거나 글쇠를 치거나 다른 것을 고르면 바로 지운다.
  const lastField = useRef(null);
  useEffect(() => {
    // 편집 화면 안에서 누르거나 글쇠를 치면 그 뒤의 focusout은 "화면 안에서 떠난 것"이다 (메뉴로 나간 것이 아님)
    let actedInside = false;
    const acted = () => {
      lastField.current = null;
      actedInside = true;
      setTimeout(() => {
        actedInside = false;
      }, 0);
    };
    const clear = () => {
      lastField.current = null;
    };
    const onFocusOut = (event) => {
      const el = event.target;
      if (!isTextField(el) || actedInside) return;
      lastField.current = { el, start: el.selectionStart ?? 0, end: el.selectionEnd ?? 0 };
    };
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("focusin", clear, true);
    document.addEventListener("pointerdown", acted, true);
    document.addEventListener("keydown", acted, true);
    return () => {
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("focusin", clear, true);
      document.removeEventListener("pointerdown", acted, true);
      document.removeEventListener("keydown", acted, true);
    };
  }, []);
  useEffect(() => {
    lastField.current = null;
  }, [selection]);

  /** 메뉴에서 부를 때: 자막 칸에서 고치던 글이 있으면 먼저 넣는다 (칸을 놓으면 onBlur가 넣는다). 칸의 커서 자리를 돌려준다 */
  const flushEditing = () => {
    const el = document.activeElement;
    if (!isTextField(el)) {
      // 웹판 메뉴: 칸은 이미 빠져나오며 넣었다. 그때 커서 자리만 쓴다
      const recent = lastField.current;
      return recent?.el.isConnected && recent.start === recent.end ? recent.start : null;
    }
    const caret = el.selectionStart === el.selectionEnd ? el.selectionStart : null;
    el.blur();
    return caret;
  };

  /**
   * 메뉴의 잘라내기·복사·붙여넣기 (웹판은 메뉴가 바깥 틀에 있어 copy 이벤트가 오지 않는다).
   * 글 칸에 초점이 있거나 글이 골라져 있으면 데스크톱(Electron 역할)처럼 그 글에만 한다. 타임라인 것을 지우지 않는다.
   */
  const clipboardMenu = async (action) => {
    // 웹판은 바깥 틀의 메뉴를 누르는 순간 글 칸에서 초점이 빠진다(document.activeElement가 body로). 방금 빠져나온 글 칸이면 그 칸으로 친다
    const recent = lastField.current?.el.isConnected && !isTextField(document.activeElement) ? lastField.current : null;
    lastField.current = null;
    const el = recent ? recent.el : document.activeElement;
    const textSelected = !window.getSelection()?.isCollapsed;
    if (isTextField(el) || textSelected) {
      if (isTextField(el)) {
        el.focus();
        if (recent) el.setSelectionRange?.(recent.start, recent.end);
      }
      if (action === "paste") {
        let text = null;
        try {
          text = await navigator.clipboard.readText();
        } catch {
          text = null;
        }
        if (text === null || !isTextField(el)) return flash(`글 칸에 붙여 넣을 때는 ${MOD}+V를 눌러 주세요.`, "error");
        // 붙여 넣는 글이 우리 클립보드(타임라인 것)면 글 칸에는 넣지 않는다
        if (text.startsWith(CLIPBOARD_MARK)) return flash("복사한 것은 타임라인 것이라 글 칸에는 붙일 수 없어요.", "error");
        document.execCommand("insertText", false, text);
        return null;
      }
      if (action === "cut" && !isTextField(el)) return flash("대본 글은 잘라낼 수 없어요. 복사만 돼요.", "error");
      if (!document.execCommand(action)) flash(`글을 ${action === "cut" ? "잘라 내려면" : "복사하려면"} ${MOD}+${action === "cut" ? "X" : "C"}를 눌러 주세요.`, "error");
      return null;
    }
    if (action === "copy") return copySelection();
    if (action === "cut") return cutSelection();
    return pasteData(storedClipboard());
  };

  /** 대본에서 고른 낱말 자르기: [{ media, start, end }] 원본 구간 */
  const cutSource = useCallback(
    (ranges, label = "말 자르기") => {
      let next = projectRef.current;
      for (const range of ranges) next = cutSourceRanges(next, range.media, [range]);
      if (totalDuration(next) < 0.05) return flash("영상이 모두 잘려요.", "error");
      const shared = sourceCutNote(projectRef.current, ranges.map((range) => ({ media: range.media, ranges: [range] })));
      commit(next, label);
      if (shared) flash(shared);
    },
    [commit, flash]
  );

  const cutSegments = useCallback(
    (media, ids) => {
      const transcript = transcriptsRef.current[media];
      if (!transcript) return;
      const ranges = segmentCutRanges(transcript, ids);
      const next = cutSourceRanges(projectRef.current, media, ranges);
      if (totalDuration(next) < 0.05) return flash("영상이 모두 잘려요.", "error");
      const shared = sourceCutNote(projectRef.current, [{ media, ranges }]);
      commit(next, "문장 자르기");
      if (shared) flash(shared);
    },
    [commit, flash]
  );

  const makeSubtitles = useCallback(() => {
    const current = projectRef.current;
    const list = Object.values(transcriptsRef.current).filter(Boolean);
    if (!list.length) {
      flash("먼저 대본을 만들어 주세요 (음성 인식).", "error");
      return;
    }
    // 음성 인식이 지어낸 자막(되풀이·너무 짧은 조각·감탄사뿐)은 거른다
    const built = list.map((transcript) => subtitlesFromTranscript(current, transcript, { maxChars: 20 }));
    const { subtitles } = addCues([], built.flatMap((item) => item.cues));
    const cleaning = { removed: built.flatMap((item) => item.removed), trimmed: built.flatMap((item) => item.trimmed) };
    const note = describeCleaning(cleaning);
    commit({ ...current, subtitles }, "자막 만들기");
    setPanel("subtitles");
    flash(`자막 ${subtitles.length}개를 만들었어요.${note ? ` 소리를 잘못 받아 적은 것 같은 자막은 걸렀어요 (${note}).` : ""}`);
  }, [commit, flash]);

  const addVideos = useCallback(
    async (infos, at = "end") => {
      let next = projectRef.current;
      // 되돌리기로 빠진 영상의 대본이 남아 있으면, 같은 번호를 받을 새 영상에 붙지 않게 먼저 지운다
      const present = new Set(next.media.map((item) => item.id));
      const stale = Object.keys(transcriptsRef.current).filter((id) => !present.has(id));
      if (stale.length) {
        const kept = Object.fromEntries(Object.entries(transcriptsRef.current).filter(([id]) => present.has(id)));
        transcriptsRef.current = kept;
        setTranscripts(kept);
      }
      for (const info of infos) next = addMedia(next, info, at === "start" ? 0 : next.clips.length).project;
      if (next !== projectRef.current) commit(next, "영상 이어 붙이기");
      return next;
    },
    [commit]
  );

  // ── 메뉴·단축키 ──
  const zoom = useCallback((factor) => setPxPerSec((current) => Math.max(2, Math.min(400, (current || 20) * factor))), []);

  const runMenu = useCallback(
    async (command) => {
      // 내보내기·무음 자르기 같은 창이 떠 있으면 뒤쪽 편집은 하지 않는다 (창에 가려 안 보이는 편집 방지)
      if (blockedByModal(command, document)) return null;
      const player = playerRef.current;
      switch (command) {
        case "save":
          return save();
        case "saveAs":
          return save({ saveAs: true });
        case "addVideo": {
          const infos = await api.pickVideos();
          if (infos?.length) await addVideos(infos);
          return null;
        }
        case "export":
          return openExport();
        case "subtitles:exportSrt": {
          if (!projectRef.current.subtitles.length) return flash("자막이 없어요.", "error");
          const saved = await api.srt.save({ text: toSrt(projectRef.current), suggestedName: stripExt(titleRef.current) });
          if (saved) flash(`자막 파일을 저장했어요: ${fileName(saved)}`);
          return null;
        }
        case "subtitles:importSrt": {
          const text = await api.srt.open();
          if (!text) return null;
          const { items, skipped } = parseSrtWithSkips(text);
          if (!items.length) return flash(skipped ? "글이 있는 자막이 없어요." : "자막을 읽지 못했어요.", "error");
          const current = projectRef.current;
          const { subtitles, added } = addCues(current.subtitles, cuesFromOutput(current, items));
          commit({ ...current, subtitles }, "자막 가져오기");
          setPanel("subtitles");
          return flash(`자막 ${added.length}개를 가져왔어요.${skipped ? ` 글이 없는 ${skipped}개는 건너뛰었어요.` : ""}`);
        }
        case "edit:undo":
          return dispatch({ type: "undo", steps: 1 });
        case "edit:redo":
          return dispatch({ type: "redo" });
        case "edit:split":
          return split();
        case "edit:delete":
          return deleteSelection();
        case "edit:rippleDelete":
          return rippleDelete();
        case "edit:silence":
          return setSilenceOpen(true);
        case "edit:deselect":
          return setSelection(null);
        case "subtitles:transcribe":
          setPanel("transcript");
          return transcribe();
        case "subtitles:make":
          return makeSubtitles();
        case "subtitles:add":
          return addSubtitleAt();
        case "subtitles:style":
          return setPanel("subtitles");
        case "subtitles:clear":
          if (projectRef.current.subtitles.length) commit({ ...projectRef.current, subtitles: [] }, "자막 모두 지우기");
          return null;
        case "panel:characters":
          return setPanel("characters");
        case "overlay:text":
          setPanel("characters");
          return addOverlay("text");
        case "player:toggle":
          return togglePlay();
        case "player:pause":
          return player?.pause();
        case "player:start":
          return seek(0);
        case "player:end":
          return seek(totalDuration(projectRef.current));
        case "player:nextFrame":
          return seek(clock.t + 1 / projectRef.current.output.fps);
        case "player:prevFrame":
          return seek(clock.t - 1 / projectRef.current.output.fps);
        case "player:forward":
          return seek(clock.t + 1);
        case "player:back":
          return seek(clock.t - 1);
        // J·K·L: L은 재생(고른 배속 그대로), 재생 중에 다시 누르면 1.5배·2배 (미리 보기만). K는 멈추고 1배로. J는 1초 뒤로
        case "player:faster":
          if (!player) return null;
          if (!player.playing) return player.play();
          return player.setRate(player.rate < 1.5 ? 1.5 : Math.max(2, player.rate));
        case "player:rateUp":
          return player?.stepRate(1);
        case "player:rateDown":
          return player?.stepRate(-1);
        case "player:stop":
          player?.pause();
          return player?.setRate(1);
        case "player:rewind":
          return seek(clock.t - 1);
        case "player:normalSpeed":
          return player?.setRate(1);
        case "player:prevEdit":
          return jumpEdit(-1);
        case "player:nextEdit":
          return jumpEdit(1);
        case "mark:in":
          return markRange("in");
        case "mark:out":
          return markRange("out");
        case "clip:turnRight":
          return turnVideo(90);
        case "clip:turnLeft":
          return turnVideo(-90);
        case "clip:earlier":
          return moveSelectedClip(-1);
        case "clip:later":
          return moveSelectedClip(1);
        case "edit:copy":
          return clipboardMenu("copy");
        case "edit:cut":
          return clipboardMenu("cut");
        case "edit:paste":
          return clipboardMenu("paste");
        case "edit:duplicate":
          return duplicateSelection();
        case "frame:save":
          return saveFrame();
        case "subtitles:split": {
          if (selectionRef.current?.kind !== "subtitle") return flash("나눌 자막을 먼저 고르세요.", "error");
          const caret = flushEditing();
          return splitCueAt(selectionRef.current.id, caret);
        }
        case "subtitles:merge":
          if (selectionRef.current?.kind !== "subtitle") return flash("합칠 자막을 먼저 고르세요.", "error");
          flushEditing();
          return mergeCueNext(selectionRef.current.id);
        case "subtitles:find":
          setPanel("subtitles");
          return setFindOpen((value) => value + 1);
        case "timeline:zoomIn":
          return zoom(1.5);
        case "timeline:zoomOut":
          return zoom(1 / 1.5);
        case "timeline:fit":
          return setPxPerSec(null);
        case "ai:log":
          return setPanel("ai");
        case "help:shortcuts":
          return setShortcutsOpen(true);
        default:
          return null;
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [save, addVideos, openExport, flash, commit, split, deleteSelection, rippleDelete, transcribe, makeSubtitles, addSubtitleAt, addOverlay, togglePlay, seek, clock, zoom, jumpEdit, markRange, moveSelectedClip, copySelection, cutSelection, pasteData, duplicateSelection, saveFrame, splitCueAt, mergeCueNext]
  );

  useEffect(() => api.on("menu:command", (command) => runMenu(command)), [runMenu]);
  // 메인 프로세스가 알리는 짧은 말 (Claude Code를 새 창에서 열었어요 등)
  useEffect(() => api.on("app:notice", ({ message, kind }) => flash(message, kind === "error" ? "error" : "info")), [flash]);

  useEffect(() => {
    const onKey = (event) => {
      const target = event.target;
      // 한글 조합 중인 글쇠는 편집 명령으로 받지 않는다. 글 칸·오른쪽 클릭 메뉴 안의 글쇠도 그쪽에 맡긴다.
      // 글자 단축키는 event.code로 본다: 한/영이 '한'이어도 L·K·J·I·O·S·T가 듣는다
      if (event.isComposing) return;
      if (target.closest?.("input, textarea, select, [contenteditable='true'], [role='menu']")) return;
      // 열린 창이 있으면 창이 글쇠를 맡는다 (Esc로 닫기는 각 창이 처리)
      const ctrl = event.ctrlKey || event.metaKey;
      const plain = !ctrl && !event.altKey;
      const key = event.key;
      const letter = event.code?.startsWith("Key") ? event.code.slice(3).toLowerCase() : /^[a-z]$/i.test(key) ? key.toLowerCase() : "";
      let command = null;
      if (ctrl && event.shiftKey && key === "ArrowLeft") command = "clip:earlier";
      else if (ctrl && event.shiftKey && key === "ArrowRight") command = "clip:later";
      else if (ctrl && !event.shiftKey && !event.altKey && letter === "d") command = "edit:duplicate";
      else if (plain && !event.shiftKey && letter === "l") command = "player:faster";
      else if (plain && !event.shiftKey && letter === "k") command = "player:stop";
      else if (plain && !event.shiftKey && letter === "j") command = "player:rewind";
      // 배속: Shift+> 빠르게, Shift+< 느리게 (한/영과 상관없이 글쇠 자리로 본다)
      else if (plain && event.shiftKey && event.code === "Period") command = "player:rateUp";
      else if (plain && event.shiftKey && event.code === "Comma") command = "player:rateDown";
      else if (plain && !event.shiftKey && letter === "i") command = "mark:in";
      else if (plain && !event.shiftKey && letter === "o") command = "mark:out";
      else if (plain && !event.shiftKey && key === "ArrowUp") command = "player:prevEdit";
      else if (plain && !event.shiftKey && key === "ArrowDown") command = "player:nextEdit";
      else if (key === " " && !ctrl) command = "player:toggle";
      else if ((key === "1" || letter === "s") && !ctrl && !event.altKey) command = "edit:split";
      else if (key === "2" && !ctrl && !event.altKey) command = "edit:rippleDelete";
      else if ((key === "Delete" || key === "Backspace") && !ctrl) command = "edit:delete";
      else if (ctrl && !event.shiftKey && (key === "z" || key === "Z")) command = "edit:undo";
      else if (ctrl && (key === "y" || key === "Y" || (event.shiftKey && (key === "z" || key === "Z")))) command = "edit:redo";
      else if (key === "Home") command = "player:start";
      else if (key === "End") command = "player:end";
      else if (key === "ArrowRight") command = event.shiftKey ? "player:forward" : "player:nextFrame";
      else if (key === "ArrowLeft") command = event.shiftKey ? "player:back" : "player:prevFrame";
      else if (letter === "t" && !ctrl && !event.altKey) command = "subtitles:add";
      else if (key === "Escape") command = "edit:deselect";
      if (!command) return;
      // 열린 창이 있으면 창이 글쇠를 맡는다 (메뉴 명령과 같은 기준: 저장·내보내기 계열은 통과)
      if (blockedByModal(command, document)) return;
      event.preventDefault();
      runMenu(command);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runMenu]);

  // 막대·체크·목록·색을 마우스로 바꾼 뒤에는 초점을 놓는다: 그래야 Space·←·→가 막대 값 대신 재생·이동에 쓰인다.
  // 글쇠로 옮겨 온 경우(Tab)는 그대로 두어 키보드로 값을 바꿀 수 있게 한다.
  useEffect(() => {
    let pointed = null;
    const onDown = (event) => {
      pointed = event.target;
    };
    const onKeyDown = () => {
      pointed = null;
    };
    const onChange = (event) => {
      const el = event.target;
      if (el === pointed && el.matches?.("input[type=range], input[type=checkbox], input[type=radio], input[type=color], select")) el.blur();
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("change", onChange, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("change", onChange, true);
    };
  }, []);

  // ── AI 부탁 ──
  const addLog = useCallback((entry) => setAiLog((log) => [...log.slice(-199), { id: `${Date.now()}-${Math.random()}`, at: new Date(), ...entry }]), []);
  const markBusy = useCallback((label) => {
    setAiBusy({ label });
    clearTimeout(busyTimer.current);
    busyTimer.current = setTimeout(() => setAiBusy(null), 2500);
  }, []);

  useEffect(() => api.on("ai:activity", ({ method, command }) => markBusy(COMMAND_LABELS[command] || COMMAND_LABELS[method] || command || method)), [markBusy]);
  useEffect(
    () =>
      api.on("ai:settings", (settings) => {
        if (settings.aiFolders) setAiFolders(settings.aiFolders);
        if (settings.aiConnected !== undefined) setAiConnected(settings.aiConnected);
        if (settings.sttModel) setSttModel(settings.sttModel);
      }),
    []
  );

  const aiState = () => ({
    project: projectRef.current,
    transcripts: transcriptsRef.current,
    levels: levelsRef.current,
    motion: motionRef.current,
    brightness: brightnessRef.current,
    characters: [...charactersRef.current.values()],
    title: titleRef.current,
    dirty: projectRef.current !== history.saved,
  });
  stateRef.current = aiState;

  /** 앱에서만 할 수 있는 AI 부탁 (음성 인식·장면·저장·내보내기 등) */
  const aiSpecial = async (command, args) => {
    const current = projectRef.current;
    switch (command) {
      case "transcribe": {
        if (args.model && args.model !== sttModel) setSttModel(args.model);
        const vocabulary = args.vocabulary === undefined ? undefined : Array.isArray(args.vocabulary) ? args.vocabulary.join(", ") : String(args.vocabulary);
        const total = totalDuration(current);
        const hasRange = args.from !== undefined || args.to !== undefined;
        const range = hasRange ? { start: args.from !== undefined ? parseTime(args.from) : 0, end: args.to !== undefined ? parseTime(args.to) : total } : null;
        if (range && !(range.end > range.start)) throw new Error("to가 from보다 뒤여야 해요.");
        if (range && !Object.keys(transcriptsRef.current).length) throw new Error("구간 다시 인식은 대본이 있을 때 해요. 먼저 from·to 없이 transcribe를 부르세요.");
        // 단어장을 새로 주면 대본 전체를 그 단어장으로 다시 만든다 (구간을 주면 그 구간만)
        const force = !!args.redo || (vocabulary !== undefined && !range && vocabulary.trim() !== (current.vocabulary || ""));
        const missingAudio = current.media.filter((item) => item.hasAudio && !transcriptsRef.current[item.id]);
        // 다른 음성 인식이 돌고 있으면 구간·단어장·다시 하기는 그 뒤에 해야 한다 (지금 것을 기다리면 부탁이 묻힌다)
        if (sttJob.current && (range || force || vocabulary !== undefined)) {
          const now = sttRef.current;
          return { text: `지금 다른 음성 인식이 진행 중이에요 (${now?.count > 1 ? `영상 ${now.index}/${now.count}, ` : ""}전체 ${now?.overall ?? now?.percent ?? 0}%). 끝난 뒤(transcribe를 옵션 없이 불러 기다릴 수 있어요) 다시 부탁해 주세요.` };
        }
        if (!sttJob.current && !range && !force && !missingAudio.length) {
          return { text: "대본이 이미 있어요. read_transcript로 읽으세요. (단어장을 바꿔 다시 하려면 vocabulary, 일부만 다시 하려면 from·to, 통째로 다시 하려면 redo: true)" };
        }
        const job = transcribe(args.model || sttModel, { vocabulary, force, range });
        const waited = await withTimeout(job, Math.min(600, args.wait_seconds ?? 80));
        if (waited.done) {
          const list = Object.values(transcriptsRef.current);
          const sentences = list.reduce((sum, item) => sum + item.segments.length, 0);
          if (range) {
            return {
              text: `${formatTime(range.start)}–${formatTime(range.end)}을(를) 다시 인식해 대본의 그 부분을 바꿨어요 (새 문장 ${waited.value?.replaced ?? 0}개, 전체 ${sentences}개 — 문장 번호가 바뀌었으니 read_transcript로 다시 읽으세요).`,
            };
          }
          const tracks = [...new Set(list.map((item) => item.track).filter(Boolean))];
          return { text: `대본을 만들었어요 (문장 ${sentences}개${projectRef.current.vocabulary ? ", 단어장 사용" : ""}${tracks.length ? `, '${tracks.join("·")}' 소리 트랙만 들음 — 게임·음악 소리는 빼고` : ""}). read_transcript로 읽으세요.` };
        }
        const now = sttRef.current;
        const phase = { download: "음성 인식 모델 내려받는 중", audio: "소리 꺼내는 중", recognize: "말을 글로 바꾸는 중" }[now?.phase] || "음성 인식 중";
        const parts = [
          now?.count > 1 ? `영상 ${now.index}/${now.count}` : null,
          `전체 ${now?.overall ?? 0}%`,
          now?.remaining != null ? `남은 시간 ${formatRemaining(now.remaining)}` : null,
          now?.device ? (now.device.gpu ? `그래픽 카드(${now.device.name})로 인식` : "CPU로 인식") : null,
        ].filter(Boolean);
        return { text: `${phase}이에요 (${parts.join(", ")}). 영상 길이 ${formatTime(total)}. 잠시 뒤 transcribe를 다시 부르면 이어서 기다려요 (wait_seconds를 크게 주면 한 번에 오래 기다려요).` };
      }
      case "get_frames": {
        const total = totalDuration(current);
        const from = args.from !== undefined ? parseTime(args.from) : 0;
        const to = args.to !== undefined ? parseTime(args.to) : total;
        // sheet: 여러 장면을 바둑판 한 장으로 (긴 영상 전체를 훑어볼 때)
        const sheet = !!args.sheet;
        const limit = sheet ? 36 : 8;
        let times = Array.isArray(args.times) && args.times.length ? args.times.map((value) => parseTime(value)) : null;
        if (!times) {
          const count = Math.max(1, Math.min(limit, Number(args.count) || (sheet ? 16 : 4)));
          times = Array.from({ length: count }, (_, index) => from + ((to - from) * (index + 0.5)) / count);
        }
        times = times.slice(0, limit).map((value) => Math.max(0, Math.min(total - 0.01, value)));
        const width = sheet ? Math.max(160, Math.min(480, Number(args.width) || 320)) : Math.max(240, Math.min(1280, Number(args.width) || 640));
        // region: 화면 일부를 원본 해상도로 크게 (4K 화면을 320px로 줄이면 게임 안 글자·메뉴를 읽을 수 없다)
        const region = regionBox(args.region);
        if (region && api.web) throw new Error("장면 일부 크게 보기는 PC 설치형에서 돼요.");
        if (region) {
          const zoomWidth = Math.max(320, Math.min(1600, Number(args.width) || 1280));
          const zoomed = [];
          for (const t of times.slice(0, 8)) {
            const where = locate(current, t, layout(current));
            const media = current.media.find((item) => item.id === where?.clip.media);
            if (!media) continue;
            const bytes = await api.media.frame({ path: media.path, time: where.src, width: zoomWidth, crop: region, turn: turnOf(media) });
            zoomed.push({ data: bytesToBase64(bytes), mimeType: "image/jpeg" });
          }
          seek(times[0]);
          const pct = (value) => Math.round(value * 100);
          return {
            text: `장면 ${zoomed.length}장의 일부를 크게 봐요 (화면 왼쪽 ${pct(region.x)}%·위 ${pct(region.y)}%부터 너비 ${pct(region.w)}%·높이 ${pct(region.h)}%, 원본 화면만 — 자막·캐릭터 없이). 결과 영상 시각: ${times.slice(0, 8).map((value) => formatTime(value)).join(", ")}`,
            images: zoomed,
          };
        }
        const images = [];
        const laidNow = layout(current);
        await ensureImages(current);
        for (const t of times) {
          const where = locate(current, t, laidNow);
          const media = current.media.find((item) => item.id === where?.clip.media);
          let bytes = null;
          try {
            bytes = media ? await api.media.frame({ path: media.path, time: where.src, width: Math.min(width * 1.5, 1600), turn: turnOf(media) }) : null;
          } catch {
            bytes = null;
          }
          images.push({ data: await composeFrame(current, t, bytes, width, { characters: charactersRef.current, laid: laidNow }), mimeType: "image/jpeg" });
        }
        seek(times[0]);
        if (sheet) {
          const columns = times.length <= 9 ? 3 : times.length <= 16 ? 4 : 6;
          const data = await composeSheet(images.map((image, index) => ({ data: image.data, label: formatTime(times[index], 1) })), columns, width);
          return {
            text: `장면 ${times.length}장을 한 장에 모았어요 (왼쪽 위부터 ${columns}칸씩, 칸마다 결과 영상 시각). 자막·캐릭터가 얹힌 모습이에요.`,
            images: [{ data, mimeType: "image/jpeg" }],
          };
        }
        return { text: `장면 ${images.length}장 (결과 영상 시각: ${times.map((value) => formatTime(value)).join(", ")}). 자막·캐릭터가 얹힌 모습이에요.`, images };
      }
      case "add_video": {
        const probed = await api.media.probe(args.path);
        if (probed.error) throw new Error(probed.error);
        const before = totalDuration(current);
        const next = await addVideos([probed.info], args.at === "start" ? "start" : "end");
        const start = args.at === "start" ? 0 : before;
        showMarks([{ start, end: start + probed.info.duration }]);
        return { text: `'${probed.info.name}'(${formatTime(probed.info.duration)})을 ${args.at === "start" ? "맨 앞" : "맨 끝"}에 붙였어요. 영상 길이 ${formatTime(before)} → ${formatTime(totalDuration(next))}.` };
      }
      case "seek": {
        const t = parseTime(args.time);
        seek(t);
        if (args.play) setTimeout(() => playerRef.current?.play(), 200);
        return { text: `재생 위치를 ${formatTime(t)}로 옮겼어요${args.play ? " (재생)" : ""}.` };
      }
      case "undo": {
        const steps = Math.max(1, Math.min(50, Number(args.steps) || 1));
        const available = history.past.length;
        dispatch({ type: "undo", steps });
        return { text: available ? `${Math.min(steps, available)}번 되돌렸어요.` : "되돌릴 편집이 없어요." };
      }
      case "save": {
        const result = await save({ target: args.path || null });
        if (!result) throw new Error("저장을 취소했어요.");
        if (result.error) throw new Error(result.error);
        return { text: `프로젝트를 저장했어요: ${result.filePath}` };
      }
      case "export_video": {
        if (!exportJob.current.running) {
          setExportState({ open: true, running: true, ratio: 0, output: args.path, quality: args.quality || "normal" });
          startExport({ output: args.path, quality: args.quality || "normal" }).catch(() => {});
        }
        return exportStatus(args.wait_seconds ?? 80);
      }
      case "export_status":
        return exportStatus(args.wait_seconds ?? 0);
      default:
        return null;
    }
  };

  const exportStatus = async (wait) => {
    const job = exportJob.current;
    if (job.running && job.promise) await withTimeout(job.promise.catch(() => {}), Math.min(600, wait));
    if (job.running) {
      const left = job.remaining != null ? `, 남은 시간 ${formatRemaining(job.remaining)}` : job.ratio > 0 ? "" : ", 준비 중이라 남은 시간은 곧 알 수 있어요";
      return { text: `내보내는 중이에요: ${Math.round(job.ratio * 100)}%${left} (${job.output}). 잠시 뒤 export_status로 확인하세요 (wait_seconds를 크게 주면 한 번에 오래 기다려요).` };
    }
    if (job.error) return { text: `내보내지 못했어요: ${job.error}` };
    if (job.result) return { text: `영상을 내보냈어요: ${job.result.path} (${Math.round(job.result.seconds)}초 걸림, 인코더 ${job.result.encoder})` };
    return { text: "내보낸 적이 없어요." };
  };

  const aiHandler = useRef(null);
  aiHandler.current = async ({ id, method, params }) => {
    const command = params?.command;
    const args = params?.args || {};
    const label = COMMAND_LABELS[command] || command;
    if (method !== "run") {
      api.answerAi(id, { error: { message: `알 수 없는 부탁: ${method}`, code: "METHOD" } });
      return;
    }
    // AI가 이 탭을 다루기 시작하면 화면 분석을 미리 시작한다 (말소리 없는 영상은 멈춘 화면 찾기·화면 훑어보기에 쓴다)
    ensureMotion();
    try {
      const special = Object.hasOwn(READ_COMMANDS, command) || Object.hasOwn(EDIT_COMMANDS, command) ? null : await aiSpecial(command, args);
      if (special) {
        addLog({ kind: ["get_frames", "export_status"].includes(command) ? "read" : "edit", label, text: special.text.split("\n")[0] });
        api.answerAi(id, { result: special });
        return;
      }
      if (["find_stills", "remove_stills", "screen_overview", "find_scenes"].includes(command)) {
        const waited = await withTimeout(ensureMotion(), 85);
        if (!waited.done) {
          const { done, total } = motionProgress();
          api.answerAi(id, { result: { text: `화면을 분석하는 중이에요 (원본 ${total}개 중 ${done}개 끝남, 영상 1분에 몇 초). 잠시 뒤 같은 부탁을 다시 하면 이어서 기다려요.` } });
          return;
        }
      }
      // 장표는 앱이 방금 그린 그림이라 목록을 다시 읽은 뒤 넣는다
      if (command === "add_slides") await reloadCharacters();
      const result = runCommand(aiState(), command, args);
      if (result.project) {
        markBusy(label);
        commit(result.project, `AI: ${result.label || label}`);
        if (!playerRef.current?.playing && result.focus) seek(result.focus.start);
        showMarks(result.marks);
        addLog({ kind: "edit", label, text: result.text });
      } else {
        if (result.marks?.length) showMarks(result.marks);
        addLog({ kind: "read", label, text: "" });
      }
      api.answerAi(id, { result: { text: result.text } });
    } catch (error) {
      addLog({ kind: "edit", label, text: error.message, error: true });
      api.answerAi(id, errorPayload(error));
    } finally {
      // add_video 등으로 새로 붙은 원본도 바로 분석을 시작한다
      ensureMotion();
    }
  };
  useEffect(() => api.on("ai:request", (request) => aiHandler.current(request)), []);

  // ── 끌어다 놓기: 영상이면 이어 붙이지 않고 새 탭으로 연다 ──
  useEffect(() => {
    const onDragOver = (event) => {
      if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
    };
    const onDrop = (event) => {
      const paths = [...(event.dataTransfer?.files || [])].map((file) => api.pathForFile(file)).filter(Boolean);
      if (!paths.length) return;
      event.preventDefault();
      api.openPaths(paths);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  // 점검 스크립트(scripts/smoke.cjs)가 상태를 볼 수 있게
  useEffect(() => {
    window.__wnv = { project: () => projectRef.current, transcripts: () => transcriptsRef.current, levels: () => levelsRef.current, motion: () => motionRef.current, brightness: () => brightnessRef.current, time: () => clock.t, player: () => playerRef.current, exportState: () => exportJob.current };
  }, [clock]);

  const onMediaError = useCallback(
    async (mediaId) => {
      const media = projectRef.current.media.find((item) => item.id === mediaId);
      if (!media || media.proxyTried) return;
      media.proxyTried = true;
      flash(`'${media.name}'은(는) 바로 재생할 수 없는 형식이라 미리보기용 사본을 만들고 있어요. 내보내기는 원본으로 해요.`);
      const result = await api.media.proxy(media);
      if (result?.error) flash(result.error, "error");
      else playerRef.current?.reloadMedia(mediaId);
    },
    [flash]
  );

  const selectedOverlay = selection?.kind === "overlay" ? project.overlays.find((item) => item.id === selection.id) : null;

  // ── 오른쪽 클릭 메뉴 ──
  /** target: { kind: "clip" | "range" | "subtitle" | "overlay", ... } 또는 { kind: "empty", t } */
  const openMenu = useCallback((target, x, y) => {
    if (target.kind !== "empty") setSelection(target);
    setMenu({ x, y, target });
  }, []);
  const closeMenu = useCallback(() => setMenu(null), []);

  const menuItems = (target) => {
    const t = clock.t;
    const copied = storedClipboard();
    const paste = { label: "붙여넣기 (재생 위치에)", hint: `${MOD}+V`, disabled: !copied, onClick: () => pasteData(storedClipboard()) };
    const editing = (what) => [
      { label: "복사", hint: `${MOD}+C`, onClick: () => copySelection(what) },
      { label: "잘라내기", hint: `${MOD}+X`, onClick: () => copySelection(what) && deleteRef.current() },
      { label: "복제 (바로 뒤에)", hint: `${MOD}+D`, onClick: () => duplicateSelection(what) },
      paste,
    ];
    if (target.kind === "clip") {
      const clip = laid.find((item) => item.id === target.id);
      if (!clip) return { items: [] };
      const inside = t > clip.start + 0.04 && t < clip.end - 0.04;
      return {
        title: `클립 ${clip.index + 1} (${formatTime(clip.start)}–${formatTime(clip.end)})`,
        items: [
          { label: "재생 위치에서 나누기", hint: "1", disabled: !inside, onClick: split },
          { label: "지우고 이어 붙이기", hint: "2", danger: true, onClick: () => deleteRef.current() },
          "-",
          ...editing(target),
          "-",
          { label: "앞으로 옮기기", hint: `${MOD}+Shift+←`, disabled: clip.index === 0, onClick: () => moveSelectedClip(-1, target) },
          { label: "뒤로 옮기기", hint: `${MOD}+Shift+→`, disabled: clip.index === laid.length - 1, onClick: () => moveSelectedClip(1, target) },
          "-",
          { label: "화면을 오른쪽으로 90° 돌리기", onClick: () => turnVideo(90, clip) },
          { label: "화면을 왼쪽으로 90° 돌리기", onClick: () => turnVideo(-90, clip) },
          { label: clip.muted ? "소리 켜기" : "소리 끄기", onClick: () => runEdit("set_volume", { clip: clip.index + 1, mute: !clip.muted }, { label: clip.muted ? "소리 켜기" : "소리 끄기" }) },
          { label: "재생 위치에 자막 넣기", hint: "T", onClick: () => addSubtitleAt() },
        ],
      };
    }
    if (target.kind === "range") {
      return {
        title: `고른 구간 ${formatTime(target.start)}–${formatTime(target.end)}`,
        items: [
          { label: "지우고 이어 붙이기", hint: "2", danger: true, onClick: () => deleteRef.current() },
          "-",
          ...editing(target),
          "-",
          { label: "소리 끄기", onClick: () => runEdit("set_volume", { start: target.start, end: target.end, mute: true }, { label: "소리 끄기" }) },
          { label: "구간 시작에 자막 넣기", onClick: () => addSubtitleAt(target.start) },
          { label: "고른 것 풀기", hint: "Esc", onClick: () => setSelection(null) },
        ],
      };
    }
    if (target.kind === "subtitle") {
      const cue = project.subtitles.find((item) => item.id === target.id);
      if (!cue) return { items: [] };
      const inside = visiblePieces(laid, cue).some((piece) => t > piece.start + 0.05 && t < piece.end - 0.05);
      return {
        title: `자막 "${cue.text.length > 16 ? `${cue.text.slice(0, 16)}…` : cue.text}"`,
        items: [
          { label: "글 고치기", onClick: () => editCueNow(cue.id) },
          { label: "재생 위치에서 나누기", disabled: !inside, onClick: () => splitCueAt(cue.id) },
          { label: "다음 자막과 합치기", onClick: () => mergeCueNext(cue.id) },
          "-",
          ...editing(target),
          "-",
          { label: "지우기", hint: "Delete", danger: true, onClick: () => deleteRef.current() },
        ],
      };
    }
    if (target.kind === "overlay") {
      const overlay = project.overlays.find((item) => item.id === target.id);
      if (!overlay) return { items: [] };
      return {
        title: overlay.kind === "character" ? characters.get(overlay.character)?.name || "캐릭터" : `글자 "${overlay.text.slice(0, 16)}"`,
        items: [
          { label: "자리·크기·움직임 고치기", onClick: () => setPanel("characters") },
          "-",
          ...editing(target),
          "-",
          { label: "지우기", hint: "Delete", danger: true, onClick: () => deleteRef.current() },
        ],
      };
    }
    return {
      items: [
        paste,
        "-",
        ...(target.t !== undefined ? [{ label: "재생 위치를 여기로", onClick: () => seek(target.t) }] : []),
        { label: "재생 위치에 자막 넣기", hint: "T", onClick: () => addSubtitleAt() },
        { label: "재생 위치에 글자 넣기", onClick: () => runMenu("overlay:text") },
        { label: "지금 장면을 그림으로 저장…", onClick: saveFrame },
      ],
    };
  };

  /** 자막을 패널에서 바로 고치게 (미리보기 두 번 누르기, 메뉴의 '글 고치기') */
  const editCueNow = useCallback((id) => {
    setSelection({ kind: "subtitle", id });
    setPanel("subtitles");
    setEditCue(id);
  }, []);

  return (
    <div className={`editor${panel ? " with-panel" : ""}`}>
      <Toolbar
        canUndo={history.past.length > 0}
        canRedo={history.future.length > 0}
        onCommand={runMenu}
        hasTranscript={Object.keys(transcripts).length > 0}
        stt={stt}
        aiBusy={!!aiBusy}
        aiConnected={aiConnected}
        panel={panel}
        onPanel={(name) => setPanel((current) => (current === name ? null : name))}
        exporting={exportState?.running}
      />
      {notes.length > 0 && (
        <div className="banner is-warning" role="alert">
          <Icon name="exclamation-triangle" size="16px" />
          {notes.join(" ")}
          <button type="button" className="icon-button" onClick={() => setNotes([])} aria-label="닫기">
            <Icon name="x-mark" size="16px" />
          </button>
        </div>
      )}
      {missing.length > 0 && (
        <div className="banner is-warning" role="alert">
          <Icon name="exclamation-triangle" size="16px" />
          원본 영상을 찾지 못했어요: {missing.map(fileName).join(", ")} — {api.web ? "프로젝트를 다시 열고 그 영상을 골라 주세요." : "파일을 원래 자리에 두고 다시 열어 주세요."}
          <button type="button" className="icon-button" onClick={() => setMissing([])} aria-label="닫기">
            <Icon name="x-mark" size="16px" />
          </button>
        </div>
      )}
      <div className="workbench">
        <div className="stage-column">
          <Preview
            project={project}
            laid={laid}
            clock={clock}
            characters={characters}
            selected={selectedOverlay}
            onSelectOverlay={(id) => setSelection(id ? { kind: "overlay", id } : null)}
            onChangeOverlay={updateOverlay}
            onPlayer={onPlayer}
            onPlaying={setPlaying}
            onRate={setRate}
            onMediaError={onMediaError}
            onToggle={togglePlay}
            onSelectCue={(id) => setSelection({ kind: "subtitle", id })}
            onEditCue={editCueNow}
            onContextMenu={openMenu}
          />
          {aiBusy && (
            <div className="ai-pill" role="status">
              <span className="ai-pill-dot" aria-hidden="true" />
              AI가 {aiBusy.label} 중
            </div>
          )}
          {notice && (
            <div className={`notice is-${notice.kind}`} role="status">
              {notice.message}
            </div>
          )}
        </div>
        {panel && (
          <aside className="side-panel" aria-label="옆 패널">
            <nav className="panel-tabs" role="tablist">
              {[
                ["transcript", "대본", "document-text"],
                ["subtitles", "자막", "chat-bubble-bottom-center-text"],
                ["characters", "캐릭터", "face-smile"],
                ["ai", "AI", "sparkles"],
              ].map(([name, label, icon]) => (
                <button key={name} type="button" role="tab" aria-selected={panel === name} className={panel === name ? "is-active" : ""} onClick={() => setPanel(name)}>
                  <Icon name={icon} size="16px" />
                  {label}
                </button>
              ))}
            </nav>
            <div className="panel-body">
              {panel === "transcript" && (
                <TranscriptPanel
                  project={project}
                  laid={laid}
                  transcripts={transcripts}
                  clock={clock}
                  stt={stt}
                  sttStatus={sttStatus}
                  sttModel={sttModel}
                  onModel={(id) => {
                    setSttModel(id);
                    api.setSetting("sttModel", id);
                  }}
                  onTranscribe={(options = {}) => transcribe(sttModel, options)}
                  onCancel={() => project.media.forEach((item) => api.stt.cancel(item.path))}
                  onSeek={seek}
                  onCutWords={cutSource}
                  onCutSegments={cutSegments}
                  onMakeSubtitles={makeSubtitles}
                />
              )}
              {panel === "subtitles" && (
                <SubtitlePanel
                  project={project}
                  laid={laid}
                  clock={clock}
                  selectedId={selection?.kind === "subtitle" ? selection.id : null}
                  editId={editCue}
                  onEdited={() => setEditCue(null)}
                  onSelect={(id, start) => {
                    setSelection({ kind: "subtitle", id });
                    if (start !== undefined) seek(start);
                  }}
                  onChange={updateCue}
                  onDelete={(id) => runEdit("delete_subtitles", { ids: [id] })}
                  onStyle={(args, merge) => runEdit("set_subtitle_style", args, { merge })}
                  onMake={makeSubtitles}
                  onAdd={() => addSubtitleAt()}
                  onSplit={splitCueAt}
                  onMerge={mergeCueNext}
                  onReplace={(args) => runEdit("replace_in_subtitles", args, { announce: true })}
                  findOpen={findOpen}
                  onContextMenu={openMenu}
                  hasTranscript={Object.keys(transcripts).length > 0}
                />
              )}
              {panel === "characters" && (
                <CharacterPanel
                  project={project}
                  laid={laid}
                  characters={characters}
                  selected={selectedOverlay}
                  onAdd={(id) => addOverlay("character", id)}
                  onAddText={() => addOverlay("text")}
                  onChange={updateOverlay}
                  onDelete={(id) => {
                    runEdit("remove_overlays", { ids: [id] });
                    setSelection(null);
                  }}
                  onSeek={seek}
                  onOpenFolder={() => api.menu("openCharacterFolder")}
                />
              )}
              {panel === "ai" && <AiPanel connected={aiConnected} folders={aiFolders} log={aiLog} onConnect={(action) => api.menu(action)} onUndo={() => dispatch({ type: "undo", steps: 1 })} />}
            </div>
          </aside>
        )}
      </div>
      <Inspector
        project={project}
        laid={laid}
        selection={selection}
        clock={clock}
        total={total}
        playing={playing}
        rate={rate}
        onRate={(value) => playerRef.current?.setRate(value)}
        onTurn={() => turnVideo(90)}
        onToggle={togglePlay}
        onSeek={seek}
        onCut={deleteSelection}
        onAudio={setRangeAudio}
        onClear={() => setSelection(null)}
        onAddSubtitle={() => addSubtitleAt(selection?.kind === "range" ? selection.start : clock.t)}
        onSilence={() => setSilenceOpen(true)}
        onZoom={zoom}
        onFit={() => setPxPerSec(null)}
      />
      <Timeline
        project={project}
        laid={laid}
        total={total}
        clock={clock}
        levels={levels}
        thumbs={thumbs}
        characters={characters}
        selection={selection}
        marks={marks}
        pxPerSec={pxPerSec}
        onZoom={setPxPerSec}
        onSelect={setSelection}
        onSeek={seek}
        onTrim={trim}
        onMoveItem={moveItem}
        onMoveClip={moveClipTo}
        onContextMenu={openMenu}
        playing={playing}
      />
      <StatusBar filePath={filePath} title={title} dirty={dirty} total={total} project={project} clock={clock} aiConnected={aiConnected} aiBusy={!!aiBusy} />
      {exportState?.open && (
        <ExportDialog
          state={exportState}
          title={title}
          project={project}
          onClose={() => setExportState((current) => ({ ...current, open: false }))}
          onStart={async (quality) => {
            const output = await api.exporter.pick({ suggestedName: `${stripExt(title)} (편집)` });
            if (!output) return;
            setExportState((current) => ({ ...current, quality }));
            startExport({ output, quality }).catch(() => {});
          }}
          onCancel={() => {
            exportJob.current.cancelled = true;
            api.exporter.cancel();
          }}
          onShow={(file) => api.showInFolder(file)}
          onLoudness={(normalize) => runEdit("set_loudness", { normalize })}
        />
      )}
      {silenceOpen && (
        <SilenceDialog
          state={aiState}
          motionReady={project.media.every((item) => motionByPath[item.path])}
          onNeedMotion={ensureMotion}
          onPreview={(ranges) => showMarks(ranges)}
          onApply={(result) => {
            if (result.project) {
              commit(result.project, result.label || "무음 자르기");
              showMarks(result.marks);
              flash(result.text);
            }
            setSilenceOpen(false);
          }}
          onClose={() => setSilenceOpen(false)}
        />
      )}
      {menu && (() => {
        const { title: menuTitle, items } = menuItems(menu.target);
        return items.length ? <ContextMenu x={menu.x} y={menu.y} title={menuTitle} items={items} onClose={closeMenu} /> : null;
      })()}
      {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} />}
    </div>
  );
};

const StatusBar = ({ filePath, title, dirty, total, project, clock, aiConnected, aiBusy }) => {
  const t = useClockTime(clock, 250);
  return (
    <footer className="statusbar">
      <span className="status-path" title={filePath || title}>
        {filePath || `${title} (저장 안 함)`}
      </span>
      {dirty && <span className="status-dirty">편집 내용 있음</span>}
      <span className="status-spacer" />
      <span>
        {project.output.width}×{project.output.height} · {project.output.fps}fps
      </span>
      <span className="status-time">
        {formatTime(t, 1)} / {formatTime(total, 1)}
      </span>
      {aiBusy ? (
        <span className="status-ai is-busy">
          <Icon name="sparkles" size="14px" />
          AI 작업 중
        </span>
      ) : aiConnected ? (
        <span className="status-ai">
          <Icon name="sparkles" size="14px" />
          AI 연결됨
        </span>
      ) : null}
    </footer>
  );
};

export default Editor;
