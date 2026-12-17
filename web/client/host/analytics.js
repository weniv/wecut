/**
 * 위니브 애널리틱스(weniv_analytics) 페이지뷰 수집.
 *
 * 다른 위니브 서비스(한칸·위니버시티 등)와 같은 수집 서버에 같은 방식으로 보낸다. 서버는 `Session-Id` 헤더로
 * 같은 브라우저를 묶어 접속자 수를 세고, 헤더가 없으면 새 세션 id 를 만들어 돌려준다.
 *
 * wecut 웹판은 주소가 바뀌지 않는 한 화면이라 페이지를 열 때 한 번만 보낸다. 같은 탭에서 새로고침한 것은 세지 않고,
 * 주소의 쿼리·해시는 보내지 않는다. 문서·파일 내용은 보내지 않는다. 개발 서버·로컬 빌드에서는 보내지 않는다.
 * 수집 서버 주소는 웹판 CSP의 connect-src 에도 들어 있어야 한다.
 */
const PAGEVIEW_URL = "https://dev.wenivops.co.kr/api/weniv_analytics/collect/pageview";
const SESSION_KEY = "wecut-analytics-session-v1";
const SENT_KEY = "wecut-analytics-sent-v1";

function read(storage, key) {
  try { return storage.getItem(key); } catch { return null; }
}

function write(storage, key, value) {
  try { storage.setItem(key, value); } catch { /* 저장소가 막혀 있으면 새 접속자로 세어질 뿐 */ }
}

export function trackPageview() {
  if (!import.meta.env.PROD) return;
  if (location.hostname === "localhost" || location.hostname === "127.0.0.1") return;
  if (read(sessionStorage, SENT_KEY)) return;
  write(sessionStorage, SENT_KEY, "1");

  const sessionId = read(localStorage, SESSION_KEY);
  const headers = { "Content-Type": "application/json" };
  if (sessionId) headers["Session-Id"] = sessionId;

  fetch(PAGEVIEW_URL, {
    method: "POST",
    headers,
    body: JSON.stringify({ url: location.origin + location.pathname }),
    keepalive: true,
  })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (!sessionId && data?.session_id) write(localStorage, SESSION_KEY, data.session_id);
    })
    .catch(() => { /* 수집 실패는 편집기에 영향을 주지 않는다 */ });
}
