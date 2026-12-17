// 대본 패널: 음성 인식으로 만든 대본을 문장·낱말로 보여 준다. 낱말을 누르면 그 자리로 가고,
// 낱말을 끌어 고른 뒤 Delete(또는 '고른 말 자르기')를 누르면 그 말이 영상에서 잘린다. 잘린 말은 줄이 그어져 보인다.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sourceToOutput, visiblePieces } from "../../video/timeline.js";
import { wordKept } from "../../video/transcript.js";
import { formatTime } from "../../video/time.js";
import { formatRemaining } from "../../video/eta.js";
import Icon from "./Icon.jsx";

const web = !!window.wnv?.web;
const STT_TEXT = {
  download: web ? "음성 인식 모델을 이 브라우저에 내려받고 있어요 (처음 한 번)" : "음성 인식 모델을 내려받고 있어요 (처음 한 번)",
  audio: "영상에서 소리를 꺼내고 있어요",
  recognize: "말을 글로 바꾸고 있어요",
};

const Segment = memo(({ segment, media, kept, start, onCutSegment }) => (
  <div className={`tr-segment${kept.every((value) => !value) ? " is-cut" : ""}`} data-seg={segment.id}>
    <div className="tr-meta">
      <span className="tr-id">[{segment.id}]</span>
      <span className="tr-time">{start === null ? "잘림" : formatTime(start, 1)}</span>
      <button type="button" className="tr-cut" title="이 문장 자르기 (앞뒤 쉼까지)" aria-label="문장 자르기" onClick={() => onCutSegment(media, segment.id)}>
        <Icon name="scissors" size="14px" />
      </button>
    </div>
    <p className="tr-text">
      {segment.words.map((word, index) => (
        <span key={index} className={`tr-word${kept[index] ? "" : " is-cut"}`} data-media={media} data-seg={segment.id} data-word={index}>
          {word.w}{" "}
        </span>
      ))}
    </p>
  </div>
));

const TranscriptPanel = ({ project, laid, transcripts, clock, stt, sttStatus, sttModel, onModel, onTranscribe, onCancel, onSeek, onCutWords, onCutSegments, onMakeSubtitles }) => {
  const listRef = useRef(null);
  // 단어장: 고유명사·용어를 미리 알려 주면 잘 알아듣는다 (프로젝트에 저장)
  const [vocabulary, setVocabulary] = useState(project.vocabulary || "");
  const [vocabOpen, setVocabOpen] = useState(false);
  useEffect(() => setVocabulary(project.vocabulary || ""), [project.vocabulary]);
  const [selected, setSelected] = useState(0);
  const list = useMemo(() => project.media.map((media) => transcripts[media.id]).filter(Boolean), [project.media, transcripts]);
  const rows = useMemo(
    () =>
      list.flatMap((transcript) =>
        transcript.segments.map((segment) => {
          const pieces = visiblePieces(laid, { media: transcript.media, start: segment.start, end: segment.end });
          return { transcript, segment, kept: segment.words.map((word) => wordKept(laid, transcript.media, word)), start: pieces[0]?.start ?? null };
        })
      ),
    [list, laid]
  );

  // 낱말마다 결과 영상에서 시작하는 시각 (재생 중인 낱말 찾기용, 시간 순)
  const wordTimes = useMemo(() => {
    const out = [];
    for (const row of rows) {
      if (row.start === null) continue;
      row.segment.words.forEach((word, index) => {
        if (!row.kept[index]) return;
        // 순서를 바꾸거나 복제한 클립에서는 한 낱말이 여러 번 나온다: 나오는 자리마다
        for (const at of sourceToOutput(project, row.transcript.media, word.s, laid)) out.push({ t: at, end: at + (word.e - word.s), key: `${row.transcript.media}:${row.segment.id}:${index}` });
      });
    }
    return out.sort((a, b) => a.t - b.t);
  }, [rows, project, laid]);

  // 지금 재생 중인 낱말 표시 (DOM을 직접 고친다)
  useEffect(() => {
    let last = null;
    const mark = (t) => {
      const root = listRef.current;
      if (!root) return;
      let lo = 0;
      let hi = wordTimes.length - 1;
      let index = -1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        if (wordTimes[mid].t <= t + 0.02) {
          index = mid;
          lo = mid + 1;
        } else hi = mid - 1;
      }
      const found = index >= 0 && t < wordTimes[index].end + 0.05 ? wordTimes[index].key : null;
      if (found === last) return;
      root.querySelector(".tr-word.is-current")?.classList.remove("is-current");
      if (found) {
        const [media, seg, word] = found.split(":");
        const el = root.querySelector(`.tr-word[data-media="${media}"][data-seg="${seg}"][data-word="${word}"]`);
        el?.classList.add("is-current");
        if (clock.playing && el) {
          const box = el.getBoundingClientRect();
          const view = root.getBoundingClientRect();
          if (box.top < view.top || box.bottom > view.bottom) el.scrollIntoView({ block: "center" });
        }
      }
      last = found;
    };
    let timer = 0;
    const off = clock.subscribe(() => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = 0;
        mark(clock.t);
      }, 120);
    });
    mark(clock.t);
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [wordTimes, clock]);

  const cutSegment = useCallback((media, id) => onCutSegments(media, [id]), [onCutSegments]);

  /** 끌어 고른 낱말들 → 원본 구간들 */
  const selectedRanges = () => {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !listRef.current?.contains(selection.anchorNode)) return [];
    const words = [...listRef.current.querySelectorAll(".tr-word")].filter((el) => selection.containsNode(el, true));
    const ranges = [];
    for (const el of words) {
      const transcript = transcripts[el.dataset.media];
      const segment = transcript?.segments.find((item) => item.id === Number(el.dataset.seg));
      const word = segment?.words[Number(el.dataset.word)];
      if (!word) continue;
      const last = ranges.at(-1);
      if (last && last.media === el.dataset.media && last.segment === segment.id && Number(el.dataset.word) === last.lastWord + 1) {
        last.end = word.e;
        last.lastWord += 1;
      } else ranges.push({ media: el.dataset.media, segment: segment.id, start: word.s, end: word.e, lastWord: Number(el.dataset.word) });
    }
    return ranges;
  };

  useEffect(() => {
    const onSelection = () => setSelected(selectedRanges().length);
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  });

  const cutSelected = () => {
    const ranges = selectedRanges();
    if (!ranges.length) return;
    onCutWords(ranges.map(({ media, start, end }) => ({ media, start, end })));
    window.getSelection()?.removeAllRanges();
  };

  const onKeyDown = (event) => {
    if ((event.key === "Delete" || event.key === "Backspace") && selectedRanges().length) {
      event.preventDefault();
      event.stopPropagation();
      cutSelected();
    }
  };

  const onClick = (event) => {
    const el = event.target.closest(".tr-word");
    if (!el || !window.getSelection()?.isCollapsed) return;
    const transcript = transcripts[el.dataset.media];
    const word = transcript?.segments.find((item) => item.id === Number(el.dataset.seg))?.words[Number(el.dataset.word)];
    if (!word) return;
    const at = sourceToOutput(project, el.dataset.media, word.s, laid)[0];
    if (at !== undefined) onSeek(at);
  };

  const missingAudio = project.media.filter((media) => media.hasAudio && !transcripts[media.id]);

  return (
    <div className="transcript-panel">
      {(missingAudio.length > 0 || stt) && (
        <section className="panel-card">
          {stt && stt.phase !== "error" ? (
            <>
              <p className="panel-lead">
                {STT_TEXT[stt.phase] || "음성 인식 중이에요"}
                {stt.count > 1 ? ` (영상 ${stt.index}/${stt.count})` : ""}
              </p>
              <div className="progress">
                <div className="progress-bar" style={{ width: `${stt.phase === "download" ? stt.percent || 0 : stt.overall ?? stt.percent ?? 0}%` }} />
              </div>
              <p className="panel-note">
                {stt.phase === "download" ? stt.percent || 0 : stt.overall ?? stt.percent ?? 0}%
                {stt.remaining != null ? ` · 남은 시간 ${formatRemaining(stt.remaining)}` : ""}
                {stt.device ? ` · ${stt.device.gpu ? `그래픽 카드(${stt.device.name})로` : stt.device.fallback ? "그래픽 카드가 멈춰 CPU로" : "CPU로"}` : ""} —{" "}
                {web ? "이 브라우저 안에서 인식해요. 소리를 밖으로 보내지 않아요." : "이 컴퓨터에서 인식해요. 소리를 밖으로 보내지 않아요."}
                <button type="button" className="link-button" onClick={onCancel}>
                  그만두기
                </button>
              </p>
            </>
          ) : (
            <>
              <p className="panel-lead">말을 글로 바꿔 대본을 만들면, 대본에서 말을 지워 컷 편집하고 자막을 바로 만들 수 있어요.</p>
              {stt?.phase === "error" && <p className="panel-error">{stt.message}</p>}
              {sttStatus && !sttStatus.engine && <p className="panel-error">{web ? "이 브라우저는 브라우저 안 음성 인식(Web Worker·WebCodecs)을 할 수 없어요. 최신 Chrome·Edge·Firefox·Safari나 PC 설치형에서 돼요." : "음성 인식 엔진이 없어요. 설치판을 다시 설치해 주세요."}</p>}
              <label className="field">
                <span>인식 모델</span>
                <select value={sttModel} onChange={(event) => onModel(event.target.value)}>
                  {Object.entries(sttStatus?.models || { "large-v3-turbo": { label: "정확하게 (권장)" }, small: { label: "빠르게" } }).map(([id, model]) => (
                    <option key={id} value={id}>
                      {model.label}
                      {model.ready === false ? " — 처음 쓸 때 내려받음" : ""}
                    </option>
                  ))}
                </select>
              </label>
              {!web && (
                <label className="field">
                  <span>단어장 (선택)</span>
                  <input type="text" value={vocabulary} onChange={(event) => setVocabulary(event.target.value)} placeholder="한칸, 헐크, 에임, 징검다리" title="영상에 나오는 이름·용어를 쉼표로 이어 적으면 잘 알아들어요" />
                </label>
              )}
              <button type="button" className="button primary" onClick={() => onTranscribe(web ? {} : { vocabulary })} disabled={sttStatus && !sttStatus.engine}>
                <Icon name="microphone" size="16px" />
                대본 만들기
              </button>
            </>
          )}
        </section>
      )}
      {rows.length > 0 && (
        <>
          <div className="panel-actions">
            <button type="button" className="button small danger" onClick={cutSelected} disabled={!selected} title="끌어서 고른 말을 영상에서 잘라 내요 (Delete)">
              <Icon name="scissors" size="15px" />
              고른 말 자르기
            </button>
            <button type="button" className="button small" onClick={onMakeSubtitles}>
              <Icon name="chat-bubble-bottom-center-text" size="15px" />
              자막 만들기
            </button>
            {!web && !stt && (
              <button type="button" className="button small" onClick={() => setVocabOpen((open) => !open)} title="이름·용어를 잘못 알아들었으면 단어장을 주고 다시 인식해요">
                단어장
              </button>
            )}
          </div>
          {vocabOpen && !stt && (
            <div className="panel-card">
              <label className="field">
                <span>단어장 — 영상에 나오는 이름·용어를 쉼표로</span>
                <input type="text" value={vocabulary} onChange={(event) => setVocabulary(event.target.value)} placeholder="한칸, 헐크, 에임, 징검다리" />
              </label>
              <button
                type="button"
                className="button small primary"
                onClick={() => {
                  setVocabOpen(false);
                  onTranscribe({ vocabulary, force: true });
                }}
              >
                이 단어장으로 다시 인식
              </button>
              <p className="panel-note">대본을 처음부터 다시 만들어요. 잘라 낸 곳은 그대로예요.</p>
            </div>
          )}
          <p className="panel-note">낱말을 누르면 그 자리로 가요. 끌어서 고른 뒤 Delete를 누르면 잘려요. 줄 그은 말은 이미 잘린 말이에요.</p>
          <div className="tr-list" ref={listRef} tabIndex={0} onKeyDown={onKeyDown} onClick={onClick}>
            {rows.map((row) => (
              <Segment key={`${row.transcript.media}-${row.segment.id}`} segment={row.segment} media={row.transcript.media} kept={row.kept} start={row.start} onCutSegment={cutSegment} />
            ))}
          </div>
        </>
      )}
      {!rows.length && !missingAudio.length && !stt && <p className="panel-note">소리가 있는 영상이 없어 대본을 만들 수 없어요.</p>}
    </div>
  );
};

export default TranscriptPanel;
