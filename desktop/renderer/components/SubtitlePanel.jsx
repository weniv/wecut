// 자막 패널: 자막 모양(프리셋·크기·자리·색), 찾아 바꾸기, 자막 목록(고치기·나누기·합치기). 글을 고치면 바로 영상에 보인다.
// 편집은 모두 AI와 같은 명령(set_subtitle_style·edit_subtitles·split_subtitle·merge_subtitles·replace_in_subtitles)으로 한다 (Editor.jsx).
import { useEffect, useMemo, useRef, useState } from "react";
import { SUBTITLE_PRESETS } from "../../video/subtitles.js";
import { visiblePieces } from "../../video/timeline.js";
import { formatTime } from "../../video/time.js";
import { useGesture } from "../lib/gesture.js";
import Icon from "./Icon.jsx";

/** 한글 조합 중 Enter는 조합을 끝내는 글쇠다 (Windows Chromium은 조합이 끝난 뒤 Enter를 한 번 더 보낸다) */
const composing = (event) => event.nativeEvent?.isComposing || event.keyCode === 229;

const CueRow = ({ cue, start, end, selected, autoFocus, onSelect, onChange, onDelete, onEdited, onSplit, onMerge, onContextMenu }) => {
  const [text, setText] = useState(cue.text);
  const ref = useRef(null);
  const caret = useRef(null);
  // cue가 바뀌면 칸을 맞춘다 (나누기처럼 고친 글을 넣고 바로 나눠, 글은 처음과 같아도 자막이 바뀐 경우도)
  useEffect(() => setText(cue.text), [cue]);
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView({ block: "nearest" });
  }, [selected]);
  useEffect(() => {
    if (autoFocus) {
      const area = ref.current?.querySelector("textarea");
      area?.focus();
      area?.select();
      onEdited();
    }
  }, [autoFocus, onEdited]);
  const commit = () => {
    if (text === cue.text) return;
    // 글을 모두 지운 채로는 넣지 않는다: 원래 글로 되돌린다 (자막을 없애려면 지우기 단추)
    if (!text.trim()) return setText(cue.text);
    onChange(cue.id, { text });
  };
  return (
    <li
      ref={ref}
      className={`cue${selected ? " is-selected" : ""}${start === null ? " is-cut" : ""}`}
      onContextMenu={(event) => {
        event.preventDefault();
        onContextMenu?.({ kind: "subtitle", id: cue.id }, event.clientX, event.clientY);
      }}
    >
      <button type="button" className="cue-time" onClick={() => onSelect(cue.id, start ?? undefined)} title="이 자리로 가기">
        {start === null ? "잘림" : `${formatTime(start, 1)}`}
        {end !== null && <small>{(end - start).toFixed(1)}초</small>}
      </button>
      <textarea
        value={text}
        rows={Math.min(3, text.split("\n").length)}
        onChange={(event) => setText(event.target.value)}
        onFocus={() => onSelect(cue.id)}
        onBlur={commit}
        onSelect={(event) => {
          caret.current = event.currentTarget.selectionStart === event.currentTarget.selectionEnd ? event.currentTarget.selectionStart : null;
        }}
        onKeyDown={(event) => {
          if (composing(event)) return;
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            commit();
            event.currentTarget.blur();
          }
          if (event.key === "Escape") {
            setText(cue.text);
            event.currentTarget.blur();
          }
        }}
        aria-label="자막 글"
      />
      <span className="cue-tools">
        {selected && start !== null && (
          <>
            <button
              type="button"
              className="icon-button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => (document.activeElement === ref.current?.querySelector("textarea") ? onSplit(cue.id, caret.current, text.trim() ? text : null) : onSplit(cue.id, null, text.trim() ? text : null))}
              title="나누기: 재생 위치에서 (글은 글자 칸의 커서 자리, 없으면 가까운 띄어쓰기)"
              aria-label="자막 나누기"
            >
              <Icon name="scissors" size="15px" />
            </button>
            <button type="button" className="icon-button" onClick={() => onMerge(cue.id)} title="다음 자막과 합치기" aria-label="다음 자막과 합치기">
              <Icon name="arrows-up-down" size="15px" />
            </button>
          </>
        )}
        <button type="button" className="icon-button" onClick={() => onDelete(cue.id)} title="자막 지우기" aria-label="자막 지우기">
          <Icon name="trash" size="16px" />
        </button>
      </span>
    </li>
  );
};

/** 찾아 바꾸기 (replace_in_subtitles와 같은 명령) */
const FindReplace = ({ subtitles, focusSignal, onReplace, onClose }) => {
  const [find, setFind] = useState("");
  const [replace, setReplace] = useState("");
  const [whole, setWhole] = useState(false);
  const findRef = useRef(null);
  useEffect(() => {
    findRef.current?.focus();
    findRef.current?.select();
  }, [focusSignal]);
  const count = useMemo(() => (find ? subtitles.filter((cue) => cue.text.includes(find)).length : 0), [find, subtitles]);
  const run = () => find && onReplace({ find, replace, whole_word: whole });
  const keys = (event) => {
    if (composing(event)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      run();
    }
    if (event.key === "Escape") onClose();
  };
  return (
    <section className="panel-card find-card" aria-label="자막 찾아 바꾸기">
      <label className="field">
        <span>찾을 글 {find ? `(자막 ${count}개에 있어요)` : ""}</span>
        <input ref={findRef} type="text" value={find} onChange={(event) => setFind(event.target.value)} onKeyDown={keys} placeholder="예: 헬크" />
      </label>
      <label className="field">
        <span>바꿀 글 (비우면 지워요)</span>
        <input type="text" value={replace} onChange={(event) => setReplace(event.target.value)} onKeyDown={keys} placeholder="예: 헐크" />
      </label>
      <div className="field-row">
        <label className="field check">
          <input type="checkbox" checked={whole} onChange={(event) => setWhole(event.target.checked)} />
          <span>낱말 전체가 같을 때만</span>
        </label>
        <button type="button" className="button small primary" disabled={!find} onClick={run}>
          모두 바꾸기
        </button>
        <button type="button" className="icon-button" onClick={onClose} aria-label="찾아 바꾸기 닫기" title="닫기 (Esc)">
          <Icon name="x-mark" size="15px" />
        </button>
      </div>
    </section>
  );
};

const SubtitlePanel = ({ project, laid, selectedId, editId, onEdited, onSelect, onChange, onDelete, onStyle, onMake, onAdd, onSplit, onMerge, onReplace, findOpen = 0, onContextMenu, hasTranscript }) => {
  const style = project.subtitleStyle;
  const gesture = useGesture();
  const [finding, setFinding] = useState(false);
  useEffect(() => {
    if (findOpen) setFinding(true);
  }, [findOpen]);
  const rows = useMemo(
    () =>
      project.subtitles
        .map((cue) => {
          const pieces = visiblePieces(laid, cue);
          // 길이는 첫 조각의 길이 (순서를 바꾸거나 복제한 클립에서 여러 곳에 보이면 첫 자리~끝 자리 사이가 길이가 아니다)
          return { cue, start: pieces[0]?.start ?? null, end: pieces[0]?.end ?? null };
        })
        .sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity)),
    [project.subtitles, laid]
  );
  // set_subtitle_style의 인자로 넘긴다. 막대·색은 한 번 끄는 동안 실행 취소 한 단계 (gesture)
  const setStyle = (args, merge = null) => onStyle(args, merge);

  return (
    <div className="subtitle-panel">
      <div className="panel-actions">
        <button type="button" className="button small" onClick={onMake} disabled={!hasTranscript} title={hasTranscript ? "대본으로 자막을 새로 만들어요" : "먼저 대본을 만들어 주세요"}>
          <Icon name="sparkles" size="15px" />
          대본으로 만들기
        </button>
        <button type="button" className="button small" onClick={onAdd} title="재생 위치에 자막 넣기 (T)">
          <Icon name="plus" size="15px" />
          자막 넣기
        </button>
        <button type="button" className={`button small${finding ? " is-on" : ""}`} onClick={() => setFinding((value) => !value)} title="여러 자막의 같은 낱말을 한 번에 바꿔요" disabled={!project.subtitles.length}>
          <Icon name="magnifying-glass" size="15px" />
          찾아 바꾸기
        </button>
      </div>
      {finding && <FindReplace subtitles={project.subtitles} focusSignal={findOpen} onReplace={onReplace} onClose={() => setFinding(false)} />}
      <section className="panel-card style-card">
        <label className="field">
          <span>모양</span>
          <select
            value={style.preset}
            onChange={(event) => setStyle({ preset: event.target.value })}
          >
            {Object.entries(SUBTITLE_PRESETS).map(([key, preset]) => (
              <option key={key} value={key}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>크기 {(style.size * 100).toFixed(1)}%</span>
          <input type="range" min="2.5" max="11" step="0.1" value={style.size * 100} {...gesture.props} onChange={(event) => setStyle({ size: Number(event.target.value) }, gesture.key("size"))} />
        </label>
        <div className="field-row">
          <label className="field">
            <span>자리</span>
            <select value={style.position} onChange={(event) => setStyle({ position: event.target.value })}>
              <option value="bottom">아래</option>
              <option value="middle">가운데</option>
              <option value="top">위</option>
            </select>
          </label>
          <label className="field color">
            <span>글자</span>
            <input type="color" value={style.color} {...gesture.props} onChange={(event) => setStyle({ color: event.target.value }, gesture.key("color"))} />
          </label>
          <label className="field color">
            <span>{style.box ? "상자" : "테두리"}</span>
            <input
              type="color"
              value={style.box ? style.boxColor : style.outlineColor}
              {...gesture.props}
              onChange={(event) => setStyle(style.box ? { box_color: event.target.value } : { outline_color: event.target.value }, gesture.key("frame-color"))}
            />
          </label>
        </div>
      </section>
      {rows.length ? (
        <ul className="cue-list">
          {rows.map(({ cue, start, end }) => (
            <CueRow
              key={cue.id}
              cue={cue}
              start={start}
              end={end}
              selected={cue.id === selectedId}
              autoFocus={cue.id === editId}
              onSelect={onSelect}
              onChange={onChange}
              onDelete={onDelete}
              onEdited={onEdited}
              onSplit={onSplit}
              onMerge={onMerge}
              onContextMenu={onContextMenu}
            />
          ))}
        </ul>
      ) : (
        <p className="panel-note">자막이 없어요. 대본으로 만들거나, 재생 위치에서 T를 눌러 넣어요. SRT 파일은 메뉴 파일 → 자막 파일 가져오기로 넣어요.</p>
      )}
    </div>
  );
};

export default SubtitlePanel;
