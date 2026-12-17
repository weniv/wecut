// Electron의 기본 오류 창에 CI가 멈추지 않게 시작 단계 오류도 실패 코드로 돌려준다.
const { app } = require("electron");
const fail = (error) => { console.error(error?.stack || error); app.exit(1); };
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);
