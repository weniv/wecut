// 탭 하나의 화면: 시작 화면 또는 프로젝트 편집 화면(Editor).
// 영상을 열면 그 영상 하나로 새 프로젝트를 만들고, .wnv 프로젝트를 열면 저장된 편집을 이어 간다.
import { useCallback, useEffect, useRef, useState } from "react";
import { createProject } from "../video/project.js";
import Editor from "./Editor.jsx";
import StartScreen from "./components/StartScreen.jsx";

const api = window.wnv;

const App = () => {
  const [mode, setMode] = useState("loading");
  const [payload, setPayload] = useState(null);
  const [initial, setInitial] = useState(null);
  const [error, setError] = useState(null);
  const loadIdRef = useRef(undefined);

  const setup = useCallback((next) => {
    if (!next) return;
    loadIdRef.current = next.loadId;
    setPayload(next);
    setError(null);
    const doc = next.doc;
    try {
      if (doc?.kind === "video") {
        setInitial({ key: `${next.loadId}-${Date.now()}`, project: createProject(doc.info), transcripts: {}, filePath: null, name: doc.info.name.replace(/\.[^.]+$/, ""), missing: [] });
        setMode("editor");
      } else if (doc?.kind === "project") {
        setInitial({ key: `${next.loadId}-${Date.now()}`, project: doc.project, transcripts: doc.transcripts || {}, filePath: doc.filePath, name: next.name.replace(/\.wnv$/i, ""), missing: doc.missing || [], notes: doc.notes || [], recoveredAt: doc.recoveredAt || null });
        setMode("editor");
      } else {
        setMode("start");
        api.ready(false, next.loadId);
      }
    } catch (failure) {
      setError(failure.message);
      setMode("start");
      api.ready(false, next.loadId);
    }
  }, []);

  useEffect(() => {
    api.getInitialDocument().then(setup);
    const offs = [api.on("doc:load", setup), api.on("app:recent", (recentFiles) => setPayload((current) => (current ? { ...current, recentFiles } : current)))];
    return () => offs.forEach((off) => off());
  }, [setup]);

  const onReady = useCallback(() => {
    api.ready(true, loadIdRef.current, initial?.project.media.map((item) => item.path));
  }, [initial]);

  if (mode === "loading") return <div className="app-loading">불러오는 중…</div>;
  if (mode === "start" || !initial)
    return (
      <StartScreen
        recentFiles={payload?.recentFiles || []}
        recovery={payload?.recovery || []}
        onRecover={async (id) => {
          const result = await api.recovery?.open(id);
          if (result?.error) setError(result.error);
        }}
        onDiscardRecovery={async (id) => {
          const left = await api.recovery?.discard(id);
          setPayload((current) => (current ? { ...current, recovery: left || [] } : current));
        }}
        error={error}
        aiConnected={!!payload?.aiConnected}
        onOpen={() => api.openDialog()}
        onOpenPath={(item) => api.openPaths([item])}
        onAi={() => api.menu("connectClaude")}
      />
    );
  return <Editor key={initial.key} initial={initial} payload={payload} onReady={onReady} />;
};

export default App;
