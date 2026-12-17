// 메뉴 줄 "다운로드": wenote 가족 PC 설치형 5개 (위니버시티 스토어).
// 다섯 웹판(wenote·PDF·wedocs·wecut·sheet)에 같은 목록이 있다. 하나를 고치면 나머지도 고친다.
const STORE = "https://weniversity.co.kr/store";

export const FAMILY = [
  { name: "wenote", kind: "마크다운", slug: "wenote" },
  { name: "wepdf", kind: "PDF", slug: "wepdf" },
  { name: "wedocs", kind: "한글(HWPX)", slug: "wedocs" },
  { name: "wecut", kind: "영상", slug: "wecut" },
  { name: "wesheet", kind: "시트(xlsx)", slug: "wesheet" },
].map((app) => ({ ...app, url: `${STORE}/${app.slug}/` }));

/** 다운로드 메뉴 항목. 지금 쓰고 있는 앱에 체크 표시를 한다 */
export const downloadItems = (current) =>
  FAMILY.map((app) => ({
    label: app.name,
    hint: app.kind,
    checked: app.name === current ? true : undefined,
    title: `PC 설치형 ${app.name} 내려받기 (위니버시티)`,
    onClick: () => window.open(app.url, "_blank", "noopener"),
  }));
