# wecut 웹 버전 (저장소 맨 위에서: docker build -f web/Dockerfile -t wecut-web .)
# 서버는 정적 파일만 내준다: 영상 읽기·분석·음성 인식·내보내기는 모두 사용자의 브라우저 안에서 한다 (web/client/local).
# 그래서 ffmpeg·음성 인식 엔진·영상 저장소(/data)가 없다. 화면을 빌드하는 단계와 정적 서버만 도는 단계로 나눈다.

FROM node:22-bookworm-slim AS build
WORKDIR /app
# 설치 스크립트(Electron·ffmpeg·sharp·onnxruntime-node 실행 파일 받기)는 돌리지 않는다: 화면 빌드에는 쓰지 않는다
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --ignore-scripts
COPY desktop ./desktop
COPY web ./web
RUN npm run web:build

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080
COPY package.json LICENSE THIRD-PARTY-NOTICES.txt ./
COPY desktop/characters ./desktop/characters
COPY desktop/fonts ./desktop/fonts
COPY web/server ./web/server
COPY --from=build /app/dist-web ./dist-web
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "web/server/server.mjs"]
