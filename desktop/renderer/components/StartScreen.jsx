// 시작 화면: 영상 열기, 최근 파일, 할 수 있는 일. 영상을 끌어다 놓아도 연다.
import { useEffect } from "react";
import Icon from "./Icon.jsx";

const api = window.wnv;
const fileName = (filePath) => filePath.split(/[\\/]/).pop();
const folderOf = (filePath) => filePath.split(/[\\/]/).slice(0, -1).join("\\");
// 최근 파일은 경로(데스크톱) 또는 { path, name, folder }(웹: web/client/doc/bridge.js)
const recentOf = (entry) => (typeof entry === "string" ? { path: entry, name: fileName(entry), folder: folderOf(entry) } : entry);
const web = !!api?.web;

const FEATURES = [
  ["scissors", "컷 편집", "타임라인에서 고르고 Delete, 또는 대본에서 말을 골라 지우면 그 부분이 잘려요."],
  ["speaker-x-mark", "무음 자르기", "말 없는 구간을 찾아 한 번에 잘라요. 말 앞뒤 숨 쉴 틈은 남겨요."],
  ["speaker-wave", "음량", "구간마다 소리를 키우거나 줄이고, 내보낼 때 전체를 고르게 맞춰요."],
  ["chat-bubble-bottom-center-text", "자막", web ? "말을 글로 바꿔(음성 인식) 자막을 만들어요." : "이 컴퓨터에서 말을 글로 바꿔(음성 인식) 자막을 만들어요."],
  ["face-smile", "캐릭터", "라이캣·빙키 등 위니브 프렌즈를 영상 위에 얹어요."],
  ["sparkles", "AI 편집", web ? "PC 설치형에서는 Claude·ChatGPT에 부탁하면 화면에서 바로 편집해요." : "Claude·ChatGPT에 부탁하면 이 화면에서 바로 편집해요."],
];

const StartScreen = ({ recentFiles, recovery = [], error, aiConnected, onOpen, onOpenPath, onAi, onRecover, onDiscardRecovery }) => {
  useEffect(() => {
    const onDragOver = (event) => {
      if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
    };
    const onDrop = (event) => {
      const paths = [...(event.dataTransfer?.files || [])].map((file) => api.pathForFile(file)).filter(Boolean);
      if (!paths.length) return;
      event.preventDefault();
      api.openPaths(paths);
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("drop", onDrop);
    };
  }, []);

  return (
    <main className="start">
      <div className="start-card">
        <h1 className="start-title">wecut</h1>
        <p className="start-lead">
          {web ? "브라우저에서 영상을 편집해요. " : ""}영상을 열어 컷·무음·음량·자막·캐릭터를 편집해요. 원본 영상은 그대로 두고, 다 되면 새 MP4로 내보내요.
        </p>
        {error && (
          <p className="start-error" role="alert">
            {error}
          </p>
        )}
        <div className="start-actions">
          <button type="button" className="button primary large" onClick={onOpen}>
            <Icon name="video-camera" />
            영상 열기
          </button>
          <button type="button" className="button large" onClick={onAi}>
            <Icon name="sparkles" />
            {web ? "AI 연결 (PC 설치형)" : aiConnected ? "AI 다시 연결" : "AI 연결하기"}
          </button>
        </div>
        <p className="start-drop">
          영상(mp4·mov·mkv·webm…)이나 wecut 프로젝트(.wnv)를 이 창에 끌어다 놓아도 열려요.
          {web ? " 웹판은 MP4·MOV를 열고, 영상은 이 브라우저 안에서만 다뤄요 (서버로 보내지 않아요). MKV·WebM 등은 PC 설치형에서 돼요." : ""}
        </p>
        <ul className="start-features">
          {FEATURES.map(([icon, title, text]) => (
            <li key={title}>
              <Icon name={icon} size="20px" />
              <div>
                <strong>{title}</strong>
                <span>{text}</span>
              </div>
            </li>
          ))}
        </ul>
        {recovery.length > 0 && (
          <section className="start-recent start-recovery">
            <h2>저장하지 않은 편집</h2>
            <p className="panel-note">앱이 멈췄거나 저장하지 않고 꺼졌을 때 적어 둔 편집이에요. 되살린 뒤 저장해 주세요.</p>
            <ul>
              {recovery.map((entry) => (
                <li key={entry.id} className="recovery-item">
                  <button type="button" onClick={() => onRecover(entry.id)} title={entry.filePath || entry.title}>
                    <Icon name="document-text" size="1.1em" />
                    <span className="recent-name">{entry.title || "새 프로젝트"}</span>
                    <span className="recent-folder">{new Date(entry.savedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })}에 적음</span>
                  </button>
                  <button type="button" className="link-button" onClick={() => onDiscardRecovery(entry.id)}>
                    버리기
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {recentFiles?.length > 0 && (
          <section className="start-recent">
            <h2>최근 파일</h2>
            <ul>
              {recentFiles.map(recentOf).map((recent) => (
                <li key={recent.path}>
                  <button type="button" onClick={() => onOpenPath(recent.path)} title={web ? recent.name : recent.path}>
                    <Icon name={/\.wnv$/i.test(recent.name) ? "document-text" : "film"} size="1.1em" />
                    <span className="recent-name">{recent.name}</span>
                    <span className="recent-folder">{recent.folder}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
};

export default StartScreen;
