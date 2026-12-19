// 무음 자르기 창: 얼마나 긴 무음을, 말 앞뒤 틈을 얼마나 남기고 자를지 정한다. 찾은 구간은 타임라인에 미리 칠해 보인다.
// 말소리 없이 음악만 깐 화면 녹화·게임 녹화는 "화면이 멈춘 곳"으로 바꿔, 한동안 움직이지 않는 화면을 자른다.
import { useEffect, useMemo, useState } from "react";
import { runCommand } from "../../video/commands.js";
import Icon from "./Icon.jsx";

const SilenceDialog = ({ state, motionReady, onNeedMotion, onPreview, onApply, onClose }) => {
  const [mode, setMode] = useState("silence");
  const [minSilence, setMinSilence] = useState(0.6);
  const [padding, setPadding] = useState(0.15);
  const [auto, setAuto] = useState(true);
  const [threshold, setThreshold] = useState(-40);
  const [minStill, setMinStill] = useState(1.5);
  const [keep, setKeep] = useState(0.3);
  const [stillPercent, setStillPercent] = useState(0.3);
  // 강의처럼 말하는 영상은 화면이 멈춰도 말을 하니 자르지 않는다 (대본이 있으면 말하는 곳만 남기고, 없으면 묻는다)
  const [cutSpeech, setCutSpeech] = useState(false);
  const stills = mode === "stills";
  const args = useMemo(
    () => (stills ? { min_still: minStill, keep, threshold_percent: stillPercent, keep_speech: !cutSpeech } : { min_silence: minSilence, padding, ...(auto ? {} : { threshold_db: threshold }) }),
    [stills, minStill, keep, stillPercent, cutSpeech, minSilence, padding, auto, threshold]
  );
  const waiting = stills && !motionReady;

  useEffect(() => {
    if (stills) onNeedMotion();
  }, [stills, onNeedMotion]);

  const found = useMemo(() => {
    if (waiting) return { text: "화면을 분석하는 중이에요… (영상 1분에 몇 초)", marks: [] };
    try {
      return runCommand(state(), stills ? "find_stills" : "find_silences", args);
    } catch (error) {
      return { text: error.message, marks: [] };
    }
    // state()는 열린 동안 바뀌지 않는다 (화면 분석이 끝나면 waiting이 바뀌어 다시 찾는다)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [args, waiting]);
  const count = found.marks?.length || 0;
  const speechWarning = stills && /말소리처럼 자주 끊기는 소리/.test(found.text || "");
  const seconds = (found.marks || []).reduce((sum, range) => sum + range.end - range.start, 0);

  useEffect(() => {
    const timer = setTimeout(() => onPreview(found.marks || []), 150);
    return () => clearTimeout(timer);
  }, [found, onPreview]);

  // Esc로 닫기: 창이 떠 있는 동안은 뒤쪽 편집 글쇠가 아니라 창이 Esc를 받는다
  useEffect(() => {
    const onKey = (event) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const title = stills ? "멈춘 화면 자르기" : "무음 자르기";
  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title}>
        <header className="dialog-head">
          <Icon name={stills ? "pause" : "speaker-x-mark"} size="20px" />
          <h2>{title}</h2>
          <button type="button" className="icon-button" onClick={onClose} aria-label="닫기">
            <Icon name="x-mark" size="18px" />
          </button>
        </header>
        <div className="panel-tabs dialog-tabs" role="radiogroup" aria-label="무엇을 자를까요">
          <button type="button" role="radio" aria-checked={!stills} className={stills ? "" : "is-active"} onClick={() => setMode("silence")}>
            소리 없는 곳
          </button>
          <button type="button" role="radio" aria-checked={stills} className={stills ? "is-active" : ""} onClick={() => setMode("stills")}>
            화면이 멈춘 곳
          </button>
        </div>
        {stills ? (
          <>
            <label className="field">
              <span>이보다 오래 멈춘 화면만 자르기: {minStill.toFixed(1)}초</span>
              <input type="range" min="0.5" max="10" step="0.5" value={minStill} onChange={(event) => setMinStill(Number(event.target.value))} />
            </label>
            <label className="field">
              <span>멈춘 곳 앞뒤에 남길 틈: {keep.toFixed(1)}초</span>
              <input type="range" min="0" max="2" step="0.1" value={keep} onChange={(event) => setKeep(Number(event.target.value))} />
            </label>
            <label className="field">
              <span>화면이 이만큼 덜 바뀌면 멈춘 것: {stillPercent.toFixed(1)}%</span>
              <input type="range" min="0.1" max="3" step="0.1" value={stillPercent} onChange={(event) => setStillPercent(Number(event.target.value))} />
            </label>
            {(speechWarning || cutSpeech) && (
              <>
                <p className="panel-note warn">말소리가 있는 영상 같아요. 화면이 멈춰도 말하는 곳까지 잘려요. 대본을 먼저 만들면(음성 인식) 말하는 곳은 남기고 잘라요.</p>
                <label className="field check">
                  <input type="checkbox" checked={cutSpeech} onChange={(event) => setCutSpeech(event.target.checked)} />
                  <span>말소리가 있어도 멈춘 화면을 자르기</span>
                </label>
              </>
            )}
          </>
        ) : (
          <>
            <label className="field">
              <span>이보다 긴 무음만 자르기: {minSilence.toFixed(1)}초</span>
              <input type="range" min="0.3" max="3" step="0.1" value={minSilence} onChange={(event) => setMinSilence(Number(event.target.value))} />
            </label>
            <label className="field">
              <span>말 앞뒤에 남길 틈: {padding.toFixed(2)}초</span>
              <input type="range" min="0" max="0.5" step="0.05" value={padding} onChange={(event) => setPadding(Number(event.target.value))} />
            </label>
            <label className="field check">
              <input type="checkbox" checked={auto} onChange={(event) => setAuto(event.target.checked)} />
              <span>무음 기준 소리 크기를 저절로 정하기</span>
            </label>
            {!auto && (
              <label className="field">
                <span>이보다 작은 소리는 무음: {threshold}dB</span>
                <input type="range" min="-65" max="-20" step="1" value={threshold} onChange={(event) => setThreshold(Number(event.target.value))} />
              </label>
            )}
          </>
        )}
        <p className="panel-lead">{count ? `${stills ? "멈춘 화면" : "무음"} ${count}곳, 모두 ${seconds.toFixed(1)}초를 잘라요.` : found.text.split("\n")[0]}</p>
        <p className="panel-note">
          {stills ? "음악만 깐 화면 녹화·게임 녹화에 써요. " : ""}찾은 곳은 타임라인에 파랗게 보여요. 자른 뒤에도 Ctrl+Z로 되돌릴 수 있어요.
        </p>
        <div className="dialog-actions">
          <button type="button" className="button" onClick={onClose}>
            닫기
          </button>
          <button
            type="button"
            className="button primary"
            disabled={!count || speechWarning}
            onClick={() => {
              try {
                onApply(runCommand(state(), stills ? "remove_stills" : "remove_silence", args));
              } catch (error) {
                onApply({ text: error.message });
              }
            }}
          >
            <Icon name="scissors" size="16px" />
            {count}곳 자르기
          </button>
        </div>
      </div>
    </div>
  );
};

export default SilenceDialog;
