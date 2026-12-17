// 미리보기와 타임라인 사이 막대: 재생 단추·시간·배속, 고른 것(구간·클립·자막·캐릭터)에 할 일, 타임라인 확대.
import { useEffect, useState } from "react";
import { formatTime } from "../../video/time.js";
import { useClockTime } from "../lib/clock.js";
import { useGesture } from "../lib/gesture.js";
import { RATES } from "../lib/rates.js";
import Icon from "./Icon.jsx";

/** dB 숫자 칸: 치는 동안은 그대로 두고 Enter·초점 잃을 때 바꾼다 */
const GainInput = ({ value, onCommit }) => {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const number = Math.round(Number(text));
    if (Number.isFinite(number) && number !== value) onCommit(Math.max(-30, Math.min(20, number)));
    else setText(String(value));
  };
  return (
    <input
      type="number"
      className="gain-input"
      min="-30"
      max="20"
      step="1"
      value={text}
      aria-label="음량 dB"
      onChange={(event) => setText(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") event.currentTarget.blur();
        if (event.key === "Escape") {
          setText(String(value));
          event.currentTarget.blur();
        }
      }}
    />
  );
};

const Inspector = ({ project, laid, selection, clock, total, playing, rate = 1, onRate, onTurn, onToggle, onSeek, onCut, onAudio, onClear, onAddSubtitle, onSilence, onZoom, onFit }) => {
  const t = useClockTime(clock, 80);
  const gesture = useGesture();
  const clip = selection?.kind === "clip" ? laid.find((item) => item.id === selection.id) : null;
  const range = selection?.kind === "range" ? selection : clip ? { start: clip.start, end: clip.end } : null;
  // 구간이면 그 가운데 클립의 음량을 보여 준다
  const middle = selection?.kind === "range" ? laid.find((item) => (selection.start + selection.end) / 2 >= item.start && (selection.start + selection.end) / 2 < item.end) : clip;
  const gain = middle ? middle.gain || 0 : 0;
  const muted = middle ? !!middle.muted : false;

  return (
    <div className="inspector">
      <div className="transport">
        <button type="button" className="icon-button" onClick={() => onSeek(0)} title="처음으로 (Home)" aria-label="처음으로">
          <Icon name="backward" size="18px" />
        </button>
        <button type="button" className="play-button" onClick={onToggle} title="재생 / 멈춤 (Space)" aria-label={playing ? "멈춤" : "재생"}>
          <Icon name={playing ? "pause" : "play"} size="20px" />
        </button>
        <span className="transport-time">
          <strong>{formatTime(t)}</strong> / {formatTime(total)}
        </span>
        <label className={`rate-select${rate === 1 ? "" : " is-changed"}`} title="미리 보기 배속 (Shift+< 느리게, Shift+> 빠르게, K 멈추고 1배). 내보낸 영상의 빠르기는 그대로예요.">
          <select value={rate} aria-label="미리 보기 배속" onChange={(event) => onRate(Number(event.target.value))}>
            {RATES.map((value) => (
              <option key={value} value={value}>
                {value}배
              </option>
            ))}
          </select>
          {rate !== 1 && <span>미리 보기만</span>}
        </label>
        <button type="button" className="button small turn-button" onClick={onTurn} title="화면을 오른쪽으로 90° 돌리기 (옆으로 누운 영상 세우기, 왼쪽으로는 편집 메뉴). 내보낸 영상에도 적용돼요.">
          <Icon name="arrow-path" size="15px" />
          돌리기
        </button>
      </div>
      <div className="selection-tools">
        {range ? (
          <>
            <span className="selection-label">
              {clip ? `클립 ${clip.index + 1}` : "고른 구간"} {formatTime(range.start)}–{formatTime(range.end)} ({(range.end - range.start).toFixed(1)}초)
            </span>
            <button type="button" className="button small danger" onClick={onCut} title="잘라 내기 (Delete)">
              <Icon name="scissors" size="15px" />
              잘라 내기
            </button>
            <span className="volume-tools" title={clip ? "이 클립의 음량 (dB, 원래 소리 0)" : "고른 구간의 음량 (dB, 원래 소리 0)"}>
              <Icon name={muted ? "speaker-x-mark" : "speaker-wave"} size="16px" />
              <input
                type="range"
                className="gain-range"
                min="-30"
                max="20"
                step="1"
                value={gain}
                aria-label="음량 막대 (dB)"
                {...gesture.props}
                onChange={(event) => onAudio({ gain: Number(event.target.value), muted: false }, "음량", gesture.key("gain"))}
              />
              <GainInput value={gain} onCommit={(value) => onAudio({ gain: value, muted: false }, "음량")} />
              <span className="gain-value">{muted ? "dB · 끔" : "dB"}</span>
              <button type="button" className="button small" onClick={() => onAudio({ muted: !muted }, muted ? "소리 켜기" : "소리 끄기")}>
                {muted ? "소리 켜기" : "소리 끄기"}
              </button>
              {(gain || muted) && (
                <button type="button" className="button small" onClick={() => onAudio({ gain: 0, muted: false }, "음량 되돌리기")}>
                  원래대로
                </button>
              )}
            </span>
            <button type="button" className="button small" onClick={onAddSubtitle}>
              <Icon name="chat-bubble-bottom-center-text" size="15px" />
              자막 넣기
            </button>
            <button type="button" className="icon-button" onClick={onClear} title="고른 것 풀기 (Esc)" aria-label="고른 것 풀기">
              <Icon name="x-mark" size="16px" />
            </button>
          </>
        ) : selection ? (
          <span className="selection-label">
            {selection.kind === "subtitle" ? "자막" : "캐릭터·글자"}를 골랐어요 — Delete로 지우고, 끌어서 옮기고, 끝을 끌어 길이를 바꿔요.
            <button type="button" className="button small danger" onClick={onCut}>
              <Icon name="trash" size="15px" />
              지우기
            </button>
          </span>
        ) : (
          <span className="selection-hint">
            타임라인의 영상 줄을 끌어 구간을 고르면 잘라 내거나 음량을 바꿀 수 있어요.
            <button type="button" className="button small" onClick={onSilence}>
              <Icon name="speaker-x-mark" size="15px" />
              무음 자르기
            </button>
          </span>
        )}
      </div>
      <div className="zoom-tools">
        <button type="button" className="icon-button" onClick={() => onZoom(1 / 1.5)} title="타임라인 축소 (Ctrl+-)" aria-label="축소">
          <Icon name="magnifying-glass-minus" size="17px" />
        </button>
        <button type="button" className="icon-button" onClick={onFit} title="전체 보기 (Ctrl+0)" aria-label="전체 보기">
          <Icon name="arrows-right-left" size="17px" />
        </button>
        <button type="button" className="icon-button" onClick={() => onZoom(1.5)} title="타임라인 확대 (Ctrl+=)" aria-label="확대">
          <Icon name="magnifying-glass-plus" size="17px" />
        </button>
      </div>
    </div>
  );
};

export default Inspector;
