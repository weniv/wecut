// AI 패널: Claude Desktop·Claude Code·ChatGPT 연결 상태와, AI가 이 영상에서 한 일을 차례로 보인다.
import Icon from "./Icon.jsx";

const time = (date) => date.toLocaleTimeString("ko-KR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

const EXAMPLES = [
  "지금 보는 영상의 무음 구간을 잘라 줘",
  "대본을 읽고 NG 난 부분과 말 더듬은 곳을 잘라 줘",
  "자막을 만들고 맞춤법을 고쳐 줘",
  "처음 5초 동안 오른쪽 아래에 라이캣을 넣어 줘",
  "목소리가 작은 구간을 찾아서 키워 줘",
  "다 됐으면 '최종.mp4'로 내보내 줘",
];

/**
 * @param {{ connected: boolean, folders: string[], log: Array<{ id, at: Date, label, text, error, kind }>, onConnect: (action) => void, onUndo }} props
 */
const AiPanel = ({ connected, folders, log, onConnect, onUndo }) => (
  <div className="ai-panel">
    {!connected ? (
      <section className="panel-card">
        <p className="panel-lead">
          Claude Desktop·Claude Code·ChatGPT Desktop·Codex에 연결하면, 채팅으로 부탁한 편집을 AI가 <b>이 화면에서 바로</b> 해요. 바뀐 곳은 타임라인에 잠시 파랗게 표시되고, 마음에 들지 않으면
          Ctrl+Z로 되돌리면 돼요.
        </p>
        <div className="ai-connect-buttons">
          <button type="button" className="button primary" onClick={() => onConnect("connectClaude")}>
            <Icon name="link" size="16px" />
            Claude Desktop에 연결
          </button>
          <button type="button" className="button" onClick={() => onConnect("connectChatGPT")}>
            <Icon name="link" size="16px" />
            ChatGPT Desktop에 연결
          </button>
          <button type="button" className="button" onClick={() => onConnect("connectClaudeCode")}>
            <Icon name="link" size="16px" />
            Claude Code에 연결
          </button>
          <button type="button" className="button" onClick={() => onConnect("openClaudeCode")}>
            <Icon name="command-line" size="16px" />
            Claude Code 열기
          </button>

          <button type="button" className="button" onClick={() => onConnect("connectCodex")}>Codex에 연결</button>
          <button type="button" className="button" onClick={() => onConnect("openCodex")} title="지금 문서의 폴더에서 새 Codex 터미널을 열어요">Codex 열기</button>
        </div>
        <p className="panel-note">연결할 때 AI가 볼 영상 폴더를 골라요. 그 폴더 안의 영상과 이 앱에 열린 영상만 AI가 다룰 수 있어요. 원본 영상 파일은 바뀌지 않아요.</p>
      </section>
    ) : (
      <section className="panel-card">
        <p className="ai-status">
          <span className="ai-dot" aria-hidden="true" />
          연결됨 — AI 앱에서 이렇게 부탁해 보세요
        </p>
        <ul className="ai-examples">
          {EXAMPLES.map((example) => (
            <li key={example}>“{example}”</li>
          ))}
        </ul>
        <div className="ai-folders">
          <span>AI가 볼 영상 폴더</span>
          {folders.length ? folders.map((folder) => <code key={folder}>{folder}</code>) : <em>아직 없어요</em>}
          <button type="button" className="link-button" onClick={() => onConnect("chooseAiFolders")}>
            폴더 바꾸기
          </button>
        </div>
        <div className="ai-connect-buttons">
          <button type="button" className="button small" onClick={() => onConnect("openClaudeCode")}>
            <Icon name="command-line" size="15px" />
            Claude Code 열기
          </button>

          <button type="button" className="button" onClick={() => onConnect("openCodex")} title="지금 문서의 폴더에서 새 Codex 터미널을 열어요">Codex 열기</button>
        </div>
      </section>
    )}
    <section className="ai-log">
      <h3>이 영상에서 AI가 한 일</h3>
      {log.length === 0 ? (
        <p className="panel-note">아직 없어요. AI가 영상을 보거나 편집하면 여기에 차례로 나와요.</p>
      ) : (
        <ol>
          {[...log].reverse().map((entry) => (
            <li key={entry.id} className={`ai-entry kind-${entry.kind}${entry.error ? " is-error" : ""}`}>
              <div className="ai-entry-head">
                <Icon name={entry.error ? "exclamation-triangle" : entry.kind === "edit" ? "pencil-square" : "eye"} size="15px" />
                <strong>{entry.label}</strong>
                <time>{time(entry.at)}</time>
              </div>
              {entry.text && <p>{entry.text}</p>}
            </li>
          ))}
        </ol>
      )}
      {log.some((entry) => entry.kind === "edit" && !entry.error) && (
        <button type="button" className="button small" onClick={onUndo}>
          <Icon name="arrow-uturn-left" size="15px" />
          마지막 편집 되돌리기
        </button>
      )}
    </section>
  </div>
);

export default AiPanel;
