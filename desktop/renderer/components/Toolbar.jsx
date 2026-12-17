// 도구 막대: 저장·되돌리기 / 영상 붙이기 / 나누기·무음 자르기 / 대본·자막 / 캐릭터·글자 / 내보내기·AI
import Icon from "./Icon.jsx";

const ToolButton = ({ icon, label, onClick, disabled = false, wide = false, title, active = false, busy = false }) => (
  <button
    type="button"
    className={`tb-button${wide ? " is-wide" : ""}${active ? " is-active" : ""}${busy ? " is-busy" : ""}`}
    onClick={onClick}
    disabled={disabled}
    title={title || label}
    aria-label={label}
    onMouseDown={(event) => event.preventDefault()}
  >
    <Icon name={icon} size="18px" />
    {wide && <span>{label}</span>}
  </button>
);

const Divider = () => <span className="tb-divider" aria-hidden="true" />;

const STT_LABEL = { upload: "올리는 중", queue: "기다리는 중", download: "모델 받는 중", audio: "소리 꺼내는 중", recognize: "인식 중", error: "인식 실패" };

const Toolbar = ({ canUndo, canRedo, onCommand, hasTranscript, stt, aiBusy, aiConnected, panel, onPanel, exporting }) => (
  <div className="toolbar" role="toolbar" aria-label="편집">
    <div className="tb-group">
      <ToolButton icon="arrow-down-tray" label="프로젝트 저장 (Ctrl+S)" onClick={() => onCommand("save")} />
      <ToolButton icon="arrow-uturn-left" label="실행 취소 (Ctrl+Z)" onClick={() => onCommand("edit:undo")} disabled={!canUndo} />
      <ToolButton icon="arrow-uturn-right" label="다시 실행 (Ctrl+Y)" onClick={() => onCommand("edit:redo")} disabled={!canRedo} />
    </div>
    <Divider />
    <div className="tb-group">
      <ToolButton icon="squares-plus" label="영상 이어 붙이기" onClick={() => onCommand("addVideo")} />
      <ToolButton icon="scissors" label="나누기" title="재생 위치에서 나누기 (1)" wide onClick={() => onCommand("edit:split")} />
      <ToolButton icon="speaker-x-mark" label="무음 자르기" wide onClick={() => onCommand("edit:silence")} />
    </div>
    <Divider />
    <div className="tb-group">
      <ToolButton
        icon="microphone"
        label={stt ? `${STT_LABEL[stt.phase] || "인식 중"}${stt.count > 1 ? ` ${stt.index}/${stt.count}` : ""}${stt.phase !== "error" ? ` ${stt.phase === "download" ? stt.percent ?? 0 : stt.overall ?? stt.percent ?? 0}%` : ""}` : hasTranscript ? "대본 보기" : "대본 만들기"}
        title="말을 글로 바꿔 대본을 만들어요 (이 컴퓨터에서 음성 인식)"
        wide
        busy={!!stt && stt.phase !== "error"}
        onClick={() => (hasTranscript ? onPanel("transcript") : onCommand("subtitles:transcribe"))}
      />
      <ToolButton icon="chat-bubble-bottom-center-text" label="자막 만들기" title="대본으로 자막 만들기" wide onClick={() => onCommand("subtitles:make")} disabled={!hasTranscript} />
    </div>
    <Divider />
    <div className="tb-group">
      <ToolButton icon="face-smile" label="캐릭터" wide active={panel === "characters"} onClick={() => onPanel("characters")} />
      <ToolButton icon="pencil" label="글자" title="제목·강조 글자 넣기" wide onClick={() => onCommand("overlay:text")} />
    </div>
    <span className="tb-spacer" />
    <div className="tb-group">
      <button type="button" className={`tb-export${exporting ? " is-busy" : ""}`} onClick={() => onCommand("export")} title="영상 내보내기 (Ctrl+E)" onMouseDown={(event) => event.preventDefault()}>
        <Icon name="arrow-up-tray" size="18px" />
        <span>{exporting ? "내보내는 중" : "내보내기"}</span>
      </button>
      <button
        type="button"
        className={`tb-ai${panel === "ai" ? " is-open" : ""}${aiBusy ? " is-busy" : ""}${aiConnected ? " is-connected" : ""}`}
        onClick={() => onPanel("ai")}
        title={aiConnected ? "AI 활동 (Claude·ChatGPT가 이 영상에서 한 일)" : "AI 연결하기"}
        onMouseDown={(event) => event.preventDefault()}
      >
        <Icon name="sparkles" size="18px" />
        <span>{aiBusy ? "AI 작업 중" : "AI"}</span>
      </button>
    </div>
  </div>
);

export default Toolbar;
