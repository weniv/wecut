// 타임라인: 눈금 · 영상(장면 그림 + 소리 파형) · 자막 · 캐릭터·글자 줄. 시간은 결과 영상(출력) 기준이다.
//
// 영상 줄을 끌면 구간을 고른다(Delete·2로 자르기). 클립을 누르면 클립만 고르고 재생 위치는 그대로 둔다.
// 클립 끝을 끌면 다듬는다. 자막·캐릭터 막대는 끌어서 옮기고, 양끝을 끌어 길이를 바꾼다(눌러도 재생 위치는 그대로).
// 재생 위치는 눈금을 누르거나 끌거나, 눈금 줄의 빨간 머리를 잡고 끌어 옮긴다(영상·자막 줄을 지나는 선은 잡히지 않는다:
// 편집점에 재생 위치가 있어도 클립 끝 다듬기와 그 자리에서 시작하는 구간 끌기가 된다). Ctrl+휠은 확대.
// 끌면 재생 위치·클립 경계·자막과 캐릭터의 끝에 달라붙는다(Alt를 누르고 끌면 안 붙는다).
// 고른 클립 위의 손잡이를 끌면 클립 순서를 바꾼다(놓일 자리를 막대로 보인다). 오른쪽 클릭은 그 자리에 할 일 메뉴.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { snapTo, visiblePieces } from "../../video/timeline.js";
import { LEVEL_RATE } from "../../video/levels.js";
import { turnOf } from "../../video/project.js";
import { formatTime } from "../../video/time.js";

const LABEL_WIDTH = 76;
const RULER = 24;
const VIDEO_H = 76;
const ROW_H = 30;
const EDGE = 6;
/** 이만큼(화면 점) 가까우면 달라붙는다 */
const SNAP_PX = 8;
const thumbCache = new Map();

const thumbImage = (url) => {
  let image = thumbCache.get(url);
  if (!image) {
    image = new Image();
    image.src = url;
    thumbCache.set(url, image);
  }
  return image;
};

/** 돌린 원본의 장면 그림: 돌려서 칸을 채운다 (넘치는 곳은 잘라 낸다, 비율은 지킨다) */
const drawTurned = (ctx, image, turn, x, y, w, h) => {
  const sideways = turn % 180 === 90;
  const scale = Math.max(w / (sideways ? image.naturalHeight : image.naturalWidth), h / (sideways ? image.naturalWidth : image.naturalHeight));
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.translate(x + w / 2, y + h / 2);
  ctx.rotate((turn * Math.PI) / 180);
  ctx.scale(scale, scale);
  ctx.drawImage(image, -image.naturalWidth / 2, -image.naturalHeight / 2);
  ctx.restore();
};

const tickStep = (pxPerSec) => {
  const steps = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
  return steps.find((step) => step * pxPerSec >= 70) || 1200;
};

const Timeline = ({ project, laid, total, clock, levels, thumbs, characters, selection, marks, pxPerSec, onZoom, onSelect, onSeek, onTrim, onMoveItem, onMoveClip, onContextMenu, playing }) => {
  const scrollRef = useRef(null);
  const canvasRef = useRef(null);
  const playheadRef = useRef(null);
  const [view, setView] = useState({ left: 0, width: 800 });
  const [drag, setDrag] = useState(null);
  const dragRef = useRef(null);
  const fitPps = Math.max(1, (view.width - 40) / Math.max(1, total));
  const pps = pxPerSec || fitPps;
  const width = Math.max(view.width, total * pps + 40);
  const x = useCallback((t) => t * pps, [pps]);
  const timeAt = useCallback(
    (clientX, clamp = true) => {
      const rect = scrollRef.current.getBoundingClientRect();
      const t = (clientX - rect.left + scrollRef.current.scrollLeft) / pps;
      return clamp ? Math.max(0, Math.min(total, t)) : t;
    },
    [pps, total]
  );

  useLayoutEffect(() => {
    const el = scrollRef.current;
    const update = () => setView({ left: el.scrollLeft, width: el.clientWidth });
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);

  // 재생 위치 막대 (직접 옮긴다) + 재생 중이면 따라 넘긴다
  useEffect(() => {
    const move = (t) => {
      const el = playheadRef.current;
      if (el) el.style.transform = `translateX(${t * pps}px)`;
      const scroller = scrollRef.current;
      if (clock.playing && scroller) {
        const px = t * pps;
        if (px > scroller.scrollLeft + scroller.clientWidth - 40 || px < scroller.scrollLeft) scroller.scrollLeft = Math.max(0, px - 60);
      }
    };
    move(clock.t);
    return clock.subscribe(move);
  }, [clock, pps]);

  // Ctrl+휠: 마우스 자리를 중심으로 확대·축소, 그냥 휠은 가로로 넘긴다
  useEffect(() => {
    const el = scrollRef.current;
    const onWheel = (event) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const rect = el.getBoundingClientRect();
        const at = (event.clientX - rect.left + el.scrollLeft) / pps;
        const next = Math.max(fitPps * 0.5, Math.min(600, pps * (event.deltaY < 0 ? 1.25 : 0.8)));
        onZoom(next);
        requestAnimationFrame(() => {
          el.scrollLeft = Math.max(0, at * next - (event.clientX - rect.left));
        });
      } else if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) {
        el.scrollLeft += event.deltaY;
        event.preventDefault();
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [pps, fitPps, onZoom]);

  // 영상 줄 그림: 보이는 폭만큼만 그린다 (장면 그림 + 소리 파형)
  const drawVideoRow = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, view.width);
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(VIDEO_H * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${VIDEO_H}px`;
    const ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, VIDEO_H);
    const from = view.left / pps;
    const to = (view.left + w) / pps;
    const thumbH = 46;
    for (const clip of laid) {
      if (clip.end < from || clip.start > to) continue;
      const left = clip.start * pps - view.left;
      const right = clip.end * pps - view.left;
      ctx.save();
      ctx.beginPath();
      ctx.rect(Math.max(0, left), 0, Math.min(w, right) - Math.max(0, left), VIDEO_H);
      ctx.clip();
      ctx.fillStyle = "#3a3f4a";
      ctx.fillRect(left, 0, right - left, VIDEO_H);
      // 장면 그림
      const info = thumbs[clip.media];
      const turn = turnOf(project.media.find((item) => item.id === clip.media));
      if (info?.count) {
        const slot = thumbH * (16 / 9);
        const start = Math.max(left, 0);
        for (let px = Math.floor((start - left) / slot) * slot + left; px < Math.min(right, w); px += slot) {
          const src = clip.in + (px - left) / pps;
          const index = Math.min(info.count, Math.max(1, Math.floor(src / info.interval) + 1));
          // 웹판은 브라우저 안에서 만든 그림 주소(blob:)를 바로 준다
          const image = thumbImage(info.urls ? info.urls[index - 1] : `${info.base || `wnvmedia://thumb/${info.key}/`}${String(index).padStart(5, "0")}.jpg`);
          if (image.complete && image.naturalWidth) {
            if (turn) drawTurned(ctx, image, turn, px, 0, slot, thumbH);
            else ctx.drawImage(image, px, 0, slot, thumbH);
          }
          else image.onload = () => requestAnimationFrame(() => drawRef.current());
        }
      }
      // 소리 파형 (아래쪽)
      const data = levels[clip.media];
      const waveTop = thumbH;
      const waveH = VIDEO_H - thumbH;
      ctx.fillStyle = "#1f232b";
      ctx.fillRect(left, waveTop, right - left, waveH);
      if (data?.length) {
        const gain = clip.muted ? 0 : 10 ** ((clip.gain || 0) / 20);
        ctx.fillStyle = clip.muted ? "#5a606b" : clip.gain ? "#7fb0ff" : "#8fd19e";
        for (let px = Math.max(0, Math.floor(left)); px < Math.min(w, right); px += 2) {
          const s = clip.in + (px - left) / pps;
          const e = s + 2 / pps;
          let max = -100;
          for (let i = Math.floor(s * LEVEL_RATE); i <= Math.floor(e * LEVEL_RATE) && i < data.length; i += 1) if (data[i] > max) max = data[i];
          const level = Math.max(0, Math.min(1, (max + 20 * Math.log10(Math.max(gain, 1e-6)) + 60) / 60));
          const bar = Math.max(1, level * (waveH - 4));
          ctx.fillRect(px, waveTop + waveH - 2 - bar, 1.5, bar);
        }
      }
      ctx.restore();
    }
  }, [view, pps, laid, thumbs, levels, project.media]);
  const drawRef = useRef(drawVideoRow);
  drawRef.current = drawVideoRow;
  useEffect(() => {
    drawVideoRow();
  }, [drawVideoRow]);

  const ticks = useMemo(() => {
    const step = tickStep(pps);
    const out = [];
    const from = Math.floor(view.left / pps / step) * step;
    for (let t = from; t <= Math.min(total, (view.left + view.width) / pps); t += step) out.push(Math.round(t * 1000) / 1000);
    return { step, list: out };
  }, [pps, view, total]);

  // ── 달라붙기 ──
  /** 달라붙을 자리들 (출력 시간): 처음·끝, 재생 위치, 클립 경계, 자막·캐릭터의 양끝. skip은 끄는 그것의 자리라 뺀다 */
  const snapPoints = (skip = []) => {
    const points = [0, total, clock.t, ...laid.map((clip) => clip.end)];
    for (const item of [...project.subtitles, ...project.overlays]) for (const piece of visiblePieces(laid, item)) points.push(piece.start, piece.end);
    return points.filter((point) => !skip.some((value) => Math.abs(value - point) < 1e-6));
  };

  /** 클립 순서 바꾸기: t에 가장 가까운 클립 경계 번호 (0이면 맨 앞, laid.length면 맨 끝) */
  const insertIndexAt = (t) => {
    const bounds = [0, ...laid.map((clip) => clip.end)];
    let best = 0;
    bounds.forEach((bound, index) => {
      if (Math.abs(bound - t) < Math.abs(bounds[best] - t)) best = index;
    });
    return { index: best, at: bounds[best] };
  };

  /** 끄는 중인 시각 t를 달라붙는 자리에 맞춘다 → { t, snap(달라붙은 자리 또는 null) } */
  const adjust = (state, rawT, free) => {
    if (free || state.kind === "scrub") return { t: rawT, snap: null };
    const tolerance = SNAP_PX / pps;
    const delta = rawT - state.t0;
    if (state.kind === "range") {
      const snap = snapTo(rawT, snapPoints(), tolerance);
      return snap === null ? { t: rawT, snap: null } : { t: snap, snap };
    }
    if (state.kind === "trim") {
      const edge = state.edge === "out" ? state.clip.end : state.clip.start;
      const snap = snapTo(edge + delta, snapPoints([edge]), tolerance);
      return snap === null ? { t: rawT, snap: null } : { t: state.t0 + (snap - edge), snap };
    }
    if (state.kind === "item") {
      const points = snapPoints([state.start, state.end]);
      const edges = state.part === "move" ? [state.start, state.end] : [state.part === "start" ? state.start : state.end];
      let best = null;
      for (const edge of edges) {
        const snap = snapTo(edge + delta, points, tolerance);
        if (snap !== null && (best === null || Math.abs(snap - (edge + delta)) < Math.abs(best.snap - (best.edge + delta)))) best = { snap, edge };
      }
      return best ? { t: state.t0 + (best.snap - best.edge), snap: best.snap } : { t: rawT, snap: null };
    }
    return { t: rawT, snap: null };
  };

  // ── 끌기 ──
  const startDrag = (event, info) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // 끌기는 화면 전체에서 받으므로 붙잡지 못해도 된다
    }
    let t0 = timeAt(event.clientX, info.kind !== "trim");
    // 구간 고르기는 시작점도 달라붙는다
    if (info.kind === "range" && !event.altKey) t0 = snapTo(t0, snapPoints(), SNAP_PX / pps) ?? t0;
    const state = { ...info, x0: event.clientX, t0, t: t0, moved: false, snap: null };
    dragRef.current = state;
    setDrag(state);
  };

  const onPointerMove = (event) => {
    const state = dragRef.current;
    if (!state) return;
    const moved = state.moved || Math.abs(event.clientX - state.x0) > 3;
    const { t, snap } = adjust(state, timeAt(event.clientX, state.kind !== "trim"), event.altKey);
    const next = { ...state, moved, t, snap: moved ? snap : null };
    dragRef.current = next;
    setDrag(next);
    if (state.kind === "scrub") onSeek(t);
  };

  const onPointerUp = (event) => {
    const state = dragRef.current;
    dragRef.current = null;
    setDrag(null);
    if (!state) return;
    const { t } = adjust(state, timeAt(event.clientX, state.kind !== "trim"), event.altKey);
    const delta = t - state.t0;
    switch (state.kind) {
      case "reorder": {
        if (!state.moved) break;
        const { index } = insertIndexAt(timeAt(event.clientX));
        const from = state.clip.index;
        if (index !== from && index !== from + 1) onMoveClip?.(state.clip.id, index > from ? index : index + 1);
        break;
      }
      case "range":
        if (state.moved && Math.abs(delta) > 0.03) onSelect({ kind: "range", start: Math.min(state.t0, t), end: Math.max(state.t0, t) });
        else {
          // 끌지 않은 누르기는 달라붙지 않은 그 자리의 클립 (경계 옆을 누르면 이웃 클립이 골라지지 않게)
          const at = timeAt(event.clientX);
          const clip = laid.find((item) => at >= item.start && at < item.end);
          onSelect(clip ? { kind: "clip", id: clip.id } : null);
        }
        break;
      case "trim":
        if (state.moved) onTrim(state.clip.id, state.edge, state.edge === "in" ? state.clip.in + delta : state.clip.out + delta);
        break;
      case "item":
        // at: 누른 조각의 시작 (같은 원본이 여러 곳에 보이면 복사·복제가 이 조각을 쓴다)
        if (!state.moved) onSelect({ kind: state.itemKind, id: state.id, at: state.start });
        else if (state.part === "move") onMoveItem(state.itemKind, state.id, state.start + delta, state.end + delta);
        else if (state.part === "start") onMoveItem(state.itemKind, state.id, Math.min(state.start + delta, state.end - 0.1), state.end);
        else onMoveItem(state.itemKind, state.id, state.start, Math.max(state.end + delta, state.start + 0.1));
        break;
      case "scrub":
        onSeek(t);
        break;
      default:
    }
  };

  const onVideoDown = (event) => {
    const px = timeAt(event.clientX, false) * pps;
    // 클립 경계 근처: 경계 왼쪽을 누르면 앞 클립의 끝, 오른쪽을 누르면 뒤 클립의 시작을 다듬는다
    for (const clip of laid) {
      const end = clip.end * pps;
      if (Math.abs(end - px) > EDGE) continue;
      const next = laid[clip.index + 1];
      if (px >= end && next) return startDrag(event, { kind: "trim", clip: next, edge: "in" });
      return startDrag(event, { kind: "trim", clip, edge: "out" });
    }
    if (laid[0] && Math.abs(laid[0].start * pps - px) <= EDGE) return startDrag(event, { kind: "trim", clip: laid[0], edge: "in" });
    return startDrag(event, { kind: "range" });
  };

  // 오른쪽 클릭: 고른 구간 안이면 구간, 클립 위면 클립, 아니면 빈 곳 메뉴
  const onVideoMenu = (event) => {
    event.preventDefault();
    const t = timeAt(event.clientX);
    if (selection?.kind === "range" && t >= selection.start && t <= selection.end) return onContextMenu?.(selection, event.clientX, event.clientY);
    const clip = laid.find((item) => t >= item.start && t < item.end);
    return onContextMenu?.(clip ? { kind: "clip", id: clip.id } : { kind: "empty", t }, event.clientX, event.clientY);
  };
  const onEmptyMenu = (event) => {
    event.preventDefault();
    onContextMenu?.({ kind: "empty", t: timeAt(event.clientX) }, event.clientX, event.clientY);
  };

  const onVideoHover = (event) => {
    if (dragRef.current) return;
    const px = timeAt(event.clientX) * pps;
    const near = laid.some((clip) => Math.abs(clip.end * pps - px) <= EDGE || Math.abs(clip.start * pps - px) <= EDGE);
    event.currentTarget.style.cursor = near ? "ew-resize" : "text";
  };

  const itemBlocks = (kind, items, label) =>
    items.flatMap((item) =>
      visiblePieces(laid, item).map((piece, index) => {
        let { start, end } = piece;
        if (drag?.kind === "item" && drag.itemKind === kind && drag.id === item.id && drag.moved && Math.abs(drag.start - piece.start) < 1e-6) {
          const delta = drag.t - drag.t0;
          if (drag.part === "move") {
            start += delta;
            end += delta;
          } else if (drag.part === "start") start = Math.min(start + delta, end - 0.1);
          else end = Math.max(end + delta, start + 0.1);
        }
        const selected = selection?.kind === kind && selection.id === item.id;
        const info = { kind: "item", itemKind: kind, id: item.id, start: piece.start, end: piece.end };
        return (
          <div
            key={`${item.id}-${index}`}
            className={`tl-item is-${kind}${selected ? " is-selected" : ""}`}
            style={{ left: x(start), width: Math.max(4, x(end) - x(start)) }}
            title={`${label(item)} (${formatTime(piece.start)}–${formatTime(piece.end)})`}
            onPointerDown={(event) => startDrag(event, { ...info, part: "move" })}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
              onContextMenu?.({ kind, id: item.id, at: piece.start }, event.clientX, event.clientY);
            }}
          >
            <span className="tl-item-edge is-start" onPointerDown={(event) => startDrag(event, { ...info, part: "start" })} />
            <span className="tl-item-label">{label(item)}</span>
            <span className="tl-item-edge is-end" onPointerDown={(event) => startDrag(event, { ...info, part: "end" })} />
          </div>
        );
      })
    );

  const rangeSel = drag?.kind === "range" && drag.moved ? { start: Math.min(drag.t0, drag.t), end: Math.max(drag.t0, drag.t) } : selection?.kind === "range" ? selection : null;
  const trimGhost = drag?.kind === "trim" && drag.moved ? (drag.edge === "out" ? drag.clip.end + (drag.t - drag.t0) : drag.clip.start + (drag.t - drag.t0)) : null;
  const insertBar = drag?.kind === "reorder" && drag.moved ? insertIndexAt(drag.t) : null;

  return (
    <div className="timeline" onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}>
      <div className="tl-labels" style={{ width: LABEL_WIDTH }}>
        <div style={{ height: RULER }} />
        <div className="tl-label" style={{ height: VIDEO_H }}>
          영상
        </div>
        <div className="tl-label" style={{ height: ROW_H }}>
          자막
        </div>
        <div className="tl-label" style={{ height: ROW_H }}>
          캐릭터
        </div>
      </div>
      <div className="tl-scroll" ref={scrollRef}>
        <div className="tl-content" style={{ width }}>
          <div className="tl-ruler" style={{ height: RULER }} onPointerDown={(event) => startDrag(event, { kind: "scrub" })} onContextMenu={onEmptyMenu}>
            {ticks.list.map((t) => (
              <span key={t} className="tl-tick" style={{ left: x(t) }}>
                {formatTime(t, ticks.step < 1 ? 1 : 0).replace(/\.0$/, "")}
              </span>
            ))}
          </div>
          <div className="tl-video" style={{ height: VIDEO_H }} onPointerDown={onVideoDown} onPointerMove={onVideoHover} onContextMenu={onVideoMenu}>
            <canvas ref={canvasRef} className="tl-canvas" style={{ left: view.left }} />
            {laid.map((clip) => {
              const left = x(clip.start);
              const w = x(clip.end) - left;
              if (left + w < view.left - 50 || left > view.left + view.width + 50) return null;
              const selected = selection?.kind === "clip" && selection.id === clip.id;
              return (
                <div key={clip.id} className={`tl-clip${selected ? " is-selected" : ""}${drag?.kind === "reorder" && drag.clip.id === clip.id && drag.moved ? " is-moving" : ""}`} style={{ left, width: w }}>
                  {(clip.gain || clip.muted) && w > 30 ? <span className="tl-gain">{clip.muted ? "소리 끔" : `${clip.gain > 0 ? "+" : ""}${clip.gain}dB`}</span> : null}
                  {selected && laid.length > 1 && w > 28 && (
                    <button
                      type="button"
                      className="tl-grip"
                      title="끌어서 순서 바꾸기 (Ctrl+Shift+←/→로도 옮겨요)"
                      aria-label="끌어서 클립 순서 바꾸기"
                      onPointerDown={(event) => startDrag(event, { kind: "reorder", clip })}
                    >
                      <span aria-hidden="true">⠿</span> 순서
                    </button>
                  )}
                </div>
              );
            })}
            {trimGhost !== null && <div className="tl-ghost" style={{ left: x(trimGhost) }} />}
            {insertBar && <div className="tl-insert" style={{ left: x(insertBar.at) }} />}
          </div>
          <div className="tl-row" style={{ height: ROW_H }} onContextMenu={onEmptyMenu}>
            {itemBlocks("subtitle", project.subtitles, (cue) => cue.text)}
          </div>
          <div className="tl-row" style={{ height: ROW_H }} onContextMenu={onEmptyMenu}>
            {itemBlocks("overlay", project.overlays, (item) => (item.kind === "character" ? characters.get(item.character)?.name || item.character : item.text))}
          </div>
          {rangeSel && <div className="tl-selection" style={{ left: x(rangeSel.start), width: Math.max(1, x(rangeSel.end) - x(rangeSel.start)), top: RULER }} />}
          {marks.map((mark) =>
            mark.end - mark.start < 0.02 ? (
              <div key={mark.id} className="tl-mark is-point" style={{ left: x(mark.start) - 1 }} />
            ) : (
              <div key={mark.id} className="tl-mark" style={{ left: x(mark.start), width: Math.max(2, x(mark.end) - x(mark.start)) }} />
            )
          )}
          {drag?.snap != null && <div className="tl-snap" style={{ left: x(drag.snap) }} />}
          <div className={`tl-playhead${playing ? " is-playing" : ""}`} ref={playheadRef}>
            <span
              className="tl-playhead-grip"
              title="끌어서 재생 위치 옮기기"
              onPointerDown={(event) => startDrag(event, { kind: "scrub" })}
              onContextMenu={onEmptyMenu}
            />
          </div>
        </div>
      </div>
    </div>
  );
};

export default Timeline;
