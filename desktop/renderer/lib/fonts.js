// 앱에 넣은 글꼴 (desktop/fonts, app-fonts/ 주소로 읽는다). 화면 글꼴이자 자막 글꼴이다.
const FACES = [{ family: "Pretendard", file: "PretendardVariable.ttf", weight: "45 920" }];

export const installFonts = () => {
  const style = document.createElement("style");
  style.textContent = FACES.map(
    (face) => `@font-face{font-family:"${face.family}";src:url("app-fonts/${face.file}") format("truetype");font-weight:${face.weight};font-display:swap}`
  ).join("\n");
  document.head.appendChild(style);
  return Promise.race([document.fonts.load('13px "Pretendard"'), new Promise((resolve) => setTimeout(resolve, 800))]).catch(() => {});
};
