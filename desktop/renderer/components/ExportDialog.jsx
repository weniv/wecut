// 영상 내보내기 창: 화질 고르기 → 저장할 곳 → 진행률 → 다 되면 폴더 열기.
import { useEffect, useState } from "react";
import { formatTime } from "../../video/time.js";
import { totalDuration } from "../../video/timeline.js";
import { formatRemaining } from "../../video/eta.js";
import Icon from "./Icon.jsx";

const web = !!window.wnv?.web;

const QUALITIES = [
  ["high", "높게", "파일이 커요. 보관·재편집용"],
  ["normal", "보통 (권장)", "유튜브·강의 올리기에 알맞아요"],
  ["small", "작게", "메신저로 보내기 좋아요"],
];

// 웹판은 이 브라우저 안에서 만든다 (measure: 소리 크기 재기, save: 만든 영상 저장하기)
const PHASE_TEXT = {
  prepare: "자막과 글자를 그리고 있어요…",
  measure: "소리 크기를 재고 있어요…",
  save: "만든 영상을 저장하고 있어요…",
};

const ExportDialog = ({ state, project, onClose, onStart, onCancel, onShow, onLoudness }) => {
  const [quality, setQuality] = useState(state.quality || "normal");
  const running = state.running;
  const percent = Math.round((state.ratio || 0) * 100);
  const total = totalDuration(project);

  // Esc로 닫기: 창이 떠 있는 동안은 뒤쪽 편집 글쇠가 아니라 창이 Esc를 받는다
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== "Escape" || event.isComposing || running) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose, running]);

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && !running && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label="영상 내보내기">
        <header className="dialog-head">
          <Icon name="arrow-up-tray" size="20px" />
          <h2>영상 내보내기</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="닫기" title={running ? "닫아도 내보내기는 계속돼요" : "닫기"}>
            <Icon name="x-mark" size="18px" />
          </button>
        </header>
        <p className="dialog-summary">
          MP4 (H.264 · AAC) · {project.output.width}×{project.output.height} · {project.output.fps}fps · 길이 {formatTime(total)}
          {project.subtitles.length ? ` · 자막 ${project.subtitles.length}개` : ""}
          {project.overlays.length ? ` · 캐릭터·글자 ${project.overlays.length}개` : ""}
          {project.audio.normalize ? ` · 소리 고르게(${project.audio.target} LUFS)` : ""}
        </p>
        {!running && !state.result && (
          <>
            <fieldset className="choice-list">
              <legend>화질</legend>
              {QUALITIES.map(([value, label, note]) => (
                <label key={value} className={quality === value ? "is-on" : ""}>
                  <input type="radio" name="quality" value={value} checked={quality === value} onChange={() => setQuality(value)} />
                  <strong>{label}</strong>
                  <span>{note}</span>
                </label>
              ))}
            </fieldset>
            <label className="field check loudness-check" title="말소리 크기가 들쭉날쭉하면 켜요. 내보낼 때 전체 소리 크기를 고르게 맞춰요 (실행 취소할 수 있어요)">
              <input type="checkbox" checked={!!project.audio.normalize} onChange={(event) => onLoudness?.(event.target.checked)} />
              <span>
                소리 고르게 맞추기 ({project.audio.target ?? -14} LUFS, 유튜브 기준)
              </span>
            </label>
            {state.error && <p className="panel-error">{state.error}</p>}
            {state.cancelled && <p className="panel-note">내보내기를 그만뒀어요.</p>}
            <div className="dialog-actions">
              <button type="button" className="button" onClick={onClose}>
                닫기
              </button>
              <button type="button" className="button primary" onClick={() => onStart(quality)}>
                <Icon name="arrow-up-tray" size="16px" />
                {web && !window.top.showSaveFilePicker ? "내보내고 내려받기" : "저장할 곳 고르고 내보내기"}
              </button>
            </div>
          </>
        )}
        {running && (
          <>
            <p className="panel-lead">{PHASE_TEXT[state.phase] || `영상을 만들고 있어요… ${percent}%`}</p>
            <div className="progress large">
              <div className="progress-bar" style={{ width: `${state.phase === "prepare" ? 2 : state.phase === "save" ? 100 : percent}%` }} />
            </div>
            <p className="panel-note">
              {state.output}
              {state.remaining != null ? ` · 남은 시간 ${formatRemaining(state.remaining)}` : state.phase === "encode" && !state.ratio ? " · 준비하는 중 (남은 시간은 곧 보여요)" : ""}
            </p>
            <div className="dialog-actions">
              <button type="button" className="button danger" onClick={onCancel}>
                그만두기
              </button>
            </div>
          </>
        )}
        {!running && state.result && (
          <>
            <p className="panel-lead">
              <Icon name="check" size="18px" />
              다 만들었어요 ({Math.round(state.result.seconds)}초 걸림)
            </p>
            <p className="panel-note">{state.result.path}</p>
            <div className="dialog-actions">
              <button type="button" className="button" onClick={onClose}>
                닫기
              </button>
              {!web && (
                <button type="button" className="button primary" onClick={() => onShow(state.result.path)}>
                  <Icon name="folder-open" size="16px" />
                  폴더에서 보기
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
};

export default ExportDialog;
