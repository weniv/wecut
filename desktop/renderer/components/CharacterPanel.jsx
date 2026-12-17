// 캐릭터 패널: 위니브 프렌즈와 그림을 찾아 눌러 재생 위치에 넣는다. 고른 캐릭터·글자의 자리·크기·움직임을 고친다.
import { useEffect, useMemo, useState } from "react";
import { choosable, groupOf, groupsOf, searchCharacters, USER_GROUP } from "../../video/characters.js";
import { ANIMATIONS, POSITIONS } from "../../video/overlays.js";
import { visiblePieces } from "../../video/timeline.js";
import { formatTime } from "../../video/time.js";
import { useGesture } from "../lib/gesture.js";
import Icon from "./Icon.jsx";

const GRID = ["top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"];

// 다른 패널에 다녀와도 보던 묶음이 그대로 열린다
let lastGroup = null;

const TextField = ({ value, onCommit }) => {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <textarea
      value={text}
      rows={2}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => text !== value && onCommit(text)}
      onKeyDown={(event) => {
        // 한글 조합 중 Enter는 조합을 끝내는 글쇠다
        if (event.nativeEvent?.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
          event.currentTarget.blur();
        }
        // Esc: 고치던 글을 되돌린다 (자막 칸과 같다)
        if (event.key === "Escape") {
          event.preventDefault();
          setText(value);
          const area = event.currentTarget;
          requestAnimationFrame(() => area.blur());
        }
      }}
      aria-label="글자"
    />
  );
};

const CharacterPanel = ({ project, laid, characters, selected, onAdd, onAddText, onChange, onDelete, onSeek, onOpenFolder }) => {
  const list = useMemo(() => [...characters.values()].filter(choosable), [characters]);
  const groups = useMemo(() => groupsOf(list), [list]);
  const [picked, setPicked] = useState(lastGroup);
  const [query, setQuery] = useState("");
  const group = groups.includes(picked) ? picked : groups.find((name) => name !== USER_GROUP) || groups[0];
  // 찾는 동안에는 모든 묶음에서 찾는다
  const shown = useMemo(() => (query.trim() ? searchCharacters(list, query) : list.filter((item) => groupOf(item) === group)), [list, query, group]);
  const pickGroup = (name) => {
    lastGroup = name;
    setPicked(name);
    setQuery("");
  };
  const pieces = selected ? visiblePieces(laid, selected) : [];
  const character = selected?.kind === "character" ? characters.get(selected.character) : null;
  // 막대·색 고르기는 한 번 끄는 동안 실행 취소 한 단계
  const gesture = useGesture();

  return (
    <div className="character-panel">
      {selected && (
        <section className="panel-card overlay-card">
          <header className="overlay-head">
            <strong>{selected.kind === "character" ? character?.name || selected.character : "글자 상자"}</strong>
            <button type="button" className="link-button" onClick={() => pieces[0] && onSeek(pieces[0].start)}>
              {pieces.length ? `${formatTime(pieces[0].start, 1)}–${formatTime(pieces[0].end, 1)}${pieces.length > 1 ? ` 외 ${pieces.length - 1}곳` : ""}` : "잘려서 안 보임"}
            </button>
            <button type="button" className="icon-button" onClick={() => onDelete(selected.id)} title="지우기" aria-label="지우기">
              <Icon name="trash" size="16px" />
            </button>
          </header>
          {selected.kind === "text" && (
            <>
              <TextField value={selected.text} onCommit={(text) => onChange(selected.id, { text }, "글자 고치기")} />
              <div className="field-row">
                <label className="field color">
                  <span>글자</span>
                  <input type="color" value={selected.color || "#ffffff"} {...gesture.props} onChange={(event) => onChange(selected.id, { color: event.target.value }, "글자 색", gesture.key("color"))} />
                </label>
                <label className="field check">
                  <input type="checkbox" checked={!!selected.box} onChange={(event) => onChange(selected.id, { box: event.target.checked }, "글자 상자")} />
                  <span>바탕 상자</span>
                </label>
                {selected.box && (
                  <label className="field color">
                    <span>상자</span>
                    <input type="color" value={selected.boxColor || "#2e6ff2"} {...gesture.props} onChange={(event) => onChange(selected.id, { boxColor: event.target.value }, "상자 색", gesture.key("box-color"))} />
                  </label>
                )}
              </div>
            </>
          )}
          <div className="field">
            <span>자리</span>
            <div className="position-grid">
              {GRID.map((name) => (
                <button
                  key={name}
                  type="button"
                  title={POSITIONS[name]}
                  aria-label={POSITIONS[name]}
                  onClick={() => onChange(selected.id, { position: name }, "자리 바꾸기")}
                >
                  <span />
                </button>
              ))}
            </div>
          </div>
          <label className="field">
            <span>크기 {Number((selected.size * 100).toFixed(1))}%</span>
            <input type="range" min={selected.kind === "text" ? 2 : 5} max={selected.kind === "text" ? 20 : 95} step={selected.kind === "text" ? 0.5 : 1} value={selected.size * 100} {...gesture.props} onChange={(event) => onChange(selected.id, { size: Number(event.target.value) / 100 }, "크기 바꾸기", gesture.key("size"))} />
          </label>
          <div className="field-row">
            <label className="field">
              <span>움직임</span>
              <select value={selected.anim || "none"} onChange={(event) => onChange(selected.id, { anim: event.target.value }, "움직임 바꾸기")}>
                {Object.entries(ANIMATIONS).map(([key, label]) => (
                  <option key={key} value={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {selected.kind === "character" && (
              <label className="field check">
                <input type="checkbox" checked={!!selected.flip} onChange={(event) => onChange(selected.id, { flip: event.target.checked }, "좌우 뒤집기")} />
                <span>좌우 뒤집기</span>
              </label>
            )}
          </div>
          <p className="panel-note">화면에서 끌어 옮기고, 오른쪽 아래 손잡이로 크기를 바꿔요. 길이는 타임라인 막대 끝을 끌어요.</p>
        </section>
      )}
      <div className="panel-actions">
        <button type="button" className="button small" onClick={onAddText}>
          <Icon name="pencil" size="15px" />
          글자 넣기
        </button>
        <button type="button" className="button small" onClick={onOpenFolder} title="내 PNG 그림(투명 배경)을 넣으면 캐릭터로 쓸 수 있어요">
          <Icon name="folder-open" size="15px" />내 캐릭터 폴더
        </button>
      </div>
      <p className="panel-note">누르면 재생 위치에 4초 동안 넣어요.</p>
      <label className="character-search">
        <Icon name="magnifying-glass" size="15px" />
        <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => event.key === "Escape" && setQuery("")} placeholder="그림 찾기 (예: 라이캣, 놀람, 클릭)" aria-label="그림 찾기" />
      </label>
      <div className="character-groups" role="group" aria-label="그림 묶음">
        {groups.map((name) => (
          <button key={name} type="button" aria-pressed={!query.trim() && name === group} onClick={() => pickGroup(name)}>
            {name}
          </button>
        ))}
      </div>
      {!shown.length && list.length > 0 && <p className="panel-note">맞는 그림이 없어요. 다른 낱말로 찾아 보세요.</p>}
      <ul className="character-grid" key={query.trim() ? "search" : group}>
        {shown.map((item) => (
          <li key={item.id}>
            <button type="button" onClick={() => onAdd(item.id)} title={item.description ? `${item.name} — ${item.description}` : item.name}>
              <img src={item.url} alt="" crossOrigin="anonymous" loading="lazy" decoding="async" draggable={false} />
              <span>{item.name}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};

export default CharacterPanel;
