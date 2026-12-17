// 미리보기: 영상(<video>) 위 캔버스에 자막·캐릭터·글자를 그린다 (내보내기와 같은 그리기 함수).
// 캐릭터·글자는 눌러서 고르고, 끌어서 옮기고, 오른쪽 아래 손잡이로 크기를 바꾼다. 빈 곳을 누르면 재생·멈춤.
// 자막을 누르면 그 자막을 고르고, 두 번 누르면 자막 패널에서 고친다. 오른쪽 클릭은 고른 것에 할 일 메뉴.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { turnOf } from "../../video/project.js";
import { visibleCues } from "../../video/subtitles.js";
import { Player } from "../lib/player.js";
import { boxOf, subtitleBox } from "../lib/draw.js";
import { cuesAt, drawScene, overlaysAt } from "../lib/render.js";
import Icon from "./Icon.jsx";

const HANDLE = 14;

const Preview = ({ project, laid, clock, characters, selected, onSelectOverlay, onChangeOverlay, onPlayer, onPlaying, onRate, onMediaError, onToggle, onSelectCue, onEditCue, onContextMenu }) => {
  const wrapRef = useRef(null);
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const [stage, setStage] = useState({ width: 640, height: 360 });
  const [playing, setPlaying] = useState(false);
  const [mediaId, setMediaId] = useState(null); // 지금 <video>에 걸린 원본
  const dragRef = useRef(null);
  const [draft, setDraft] = useState(null);
  const { width: W, height: H } = project.output;
  const cues = useMemo(() => visibleCues(project, laid), [project, laid]);
  const shown = useMemo(() => (draft ? { ...project, overlays: project.overlays.map((item) => (item.id === draft.id ? { ...item, ...draft.change } : item)) } : project), [project, draft]);

  // 화면 비율에 맞춘 무대 크기
  useLayoutEffect(() => {
    const el = wrapRef.current;
    const fit = () => {
      const rect = el.getBoundingClientRect();
      const scale = Math.min(rect.width / W, rect.height / H);
      setStage({ width: Math.max(80, Math.floor(W * scale)), height: Math.max(45, Math.floor(H * scale)) });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(el);
    return () => observer.disconnect();
  }, [W, H]);

  // 재생기
  useEffect(() => {
    const player = new Player(videoRef.current, {
      onTime: (t) => clock.set(t),
      onPlaying: (value) => {
        clock.playing = value;
        setPlaying(value);
        onPlaying?.(value);
      },
      onMediaError,
      onRate: (rate) => onRate?.(rate),
      onMedia: setMediaId,
    });
    onPlayer(player);
    return () => {
      player.destroy();
      onPlayer(null);
    };
    // 탭마다 한 번
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 그리기
  const drawRef = useRef(() => {});
  drawRef.current = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const cw = Math.round(stage.width * dpr);
    const ch = Math.round(stage.height * dpr);
    if (canvas.width !== cw || canvas.height !== ch) {
      canvas.width = cw;
      canvas.height = ch;
    }
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, cw, ch);
    const context = { characters, outH: H, laid, cues, still: !clock.playing };
    drawScene(ctx, shown, clock.t, cw, ch, context);
    const active = selected && shown.overlays.find((item) => item.id === selected.id);
    if (active && overlaysAt(shown, clock.t, laid).some(({ overlay }) => overlay.id === active.id)) {
      const box = boxOf(active, cw, ch, context);
      ctx.save();
      ctx.strokeStyle = "#2e6ff2";
      ctx.lineWidth = 2 * dpr;
      ctx.setLineDash([6 * dpr, 4 * dpr]);
      ctx.strokeRect(box.x, box.y, box.w, box.h);
      ctx.setLineDash([]);
      ctx.fillStyle = "#2e6ff2";
      ctx.fillRect(box.x + box.w - HANDLE * dpr * 0.5, box.y + box.h - HANDLE * dpr * 0.5, HANDLE * dpr, HANDLE * dpr);
      ctx.restore();
    }
  };
  useEffect(() => clock.subscribe(() => drawRef.current()), [clock]);
  useEffect(() => {
    drawRef.current();
  });

  const pointAt = (event) => {
    const rect = canvasRef.current.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  };

  const hitTest = (point) => {
    const context = { characters, outH: H, laid, cues };
    const visible = overlaysAt(project, clock.t, laid);
    for (let i = visible.length - 1; i >= 0; i -= 1) {
      const { overlay } = visible[i];
      const box = boxOf(overlay, stage.width, stage.height, context);
      if (selected?.id === overlay.id && Math.abs(point.x - (box.x + box.w)) <= HANDLE && Math.abs(point.y - (box.y + box.h)) <= HANDLE) return { overlay, box, mode: "resize" };
      if (point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h) return { overlay, box, mode: "move" };
    }
    return null;
  };

  /** 그 자리에 보이는 자막 (지금 시각): { id } 또는 null */
  const cueHit = (point) => {
    const here = cues.filter((cue) => clock.t >= cue.start - 1e-4 && clock.t < cue.end);
    if (!here.length) return null;
    const ctx = canvasRef.current.getContext("2d");
    const box = subtitleBox(ctx, cuesAt(cues, clock.t), project.subtitleStyle, stage.width, stage.height);
    if (!box || point.x < box.x || point.x > box.x + box.w || point.y < box.y || point.y > box.y + box.h) return null;
    // 여러 줄이면 누른 높이에 가까운 자막
    const index = Math.min(here.length - 1, Math.floor(((point.y - box.y) / box.h) * here.length));
    return here[index];
  };

  const onPointerDown = (event) => {
    if (event.button !== 0) return;
    const point = pointAt(event);
    const hit = hitTest(point);
    if (!hit) {
      onSelectOverlay(null);
      const cue = cueHit(point);
      if (cue) {
        onSelectCue?.(cue.id);
        dragRef.current = { mode: "cue", start: point };
        return;
      }
      dragRef.current = { mode: "click", start: point };
      return;
    }
    onSelectOverlay(hit.overlay.id);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { ...hit, start: point, origin: { x: hit.overlay.x, y: hit.overlay.y, size: hit.overlay.size } };
  };

  const onPointerMove = (event) => {
    const drag = dragRef.current;
    const point = pointAt(event);
    if (!drag) {
      const hit = hitTest(point);
      canvasRef.current.style.cursor = hit ? (hit.mode === "resize" ? "nwse-resize" : "move") : cueHit(point) ? "text" : "pointer";
      return;
    }
    if (drag.mode === "click" || drag.mode === "cue") return;
    const dx = (point.x - drag.start.x) / stage.width;
    const dy = (point.y - drag.start.y) / stage.height;
    if (drag.mode === "move") {
      setDraft({ id: drag.overlay.id, change: { x: Math.min(1, Math.max(0, drag.origin.x + dx)), y: Math.min(1, Math.max(0, drag.origin.y + dy)) } });
    } else {
      // 오른쪽 아래 손잡이: 가운데를 지키며 크기를 바꾼다
      const grow = ((point.y - drag.start.y) * 2) / stage.height;
      setDraft({ id: drag.overlay.id, change: { size: Math.min(1, Math.max(0.03, drag.origin.size + grow)) } });
    }
  };

  const onPointerUp = (event) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.mode === "cue") return;
    if (drag.mode === "click") {
      const point = pointAt(event);
      if (Math.hypot(point.x - drag.start.x, point.y - drag.start.y) < 4) onToggle?.();
      return;
    }
    if (draft) {
      const round = (value) => Math.round(value * 1000) / 1000;
      onChangeOverlay(draft.id, Object.fromEntries(Object.entries(draft.change).map(([key, value]) => [key, round(value)])), drag.mode === "move" ? "캐릭터·글자 옮기기" : "캐릭터·글자 크기");
      setDraft(null);
    }
  };

  const onDoubleClick = (event) => {
    const cue = cueHit(pointAt(event));
    if (cue) onEditCue?.(cue.id);
  };

  const onMenu = (event) => {
    const point = pointAt(event);
    const hit = hitTest(point);
    if (hit) {
      event.preventDefault();
      onSelectOverlay(hit.overlay.id);
      onContextMenu?.({ kind: "overlay", id: hit.overlay.id }, event.clientX, event.clientY);
      return;
    }
    const cue = cueHit(point);
    if (cue) {
      event.preventDefault();
      onSelectCue?.(cue.id);
      onContextMenu?.({ kind: "subtitle", id: cue.id }, event.clientX, event.clientY);
    }
  };

  // 돌린 원본: <video>를 돌리고, 옆으로 세운 것은 너비·높이를 바꿔 무대 안에 맞춘다 (object-fit이 돌리기 전 비율로 맞춘다)
  const turn = turnOf(project.media.find((item) => item.id === mediaId));
  const sideways = turn % 180 === 90;
  const videoStyle = turn
    ? { inset: "auto", left: "50%", top: "50%", width: sideways ? stage.height : stage.width, height: sideways ? stage.width : stage.height, transform: `translate(-50%, -50%) rotate(${turn}deg)` }
    : undefined;

  return (
    <div className="preview">
      <div className="preview-wrap" ref={wrapRef}>
        <div className="stage" style={{ width: stage.width, height: stage.height }}>
          <video ref={videoRef} className="stage-video" style={videoStyle} playsInline />
          <canvas ref={canvasRef} className="stage-canvas" style={{ width: stage.width, height: stage.height }} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onDoubleClick={onDoubleClick} onContextMenu={onMenu} />
          {!playing && (
            <button type="button" className="stage-play" onClick={() => onToggle?.()} aria-label="재생 (Space)" title="재생 (Space)">
              <Icon name="play" size="26px" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default Preview;
