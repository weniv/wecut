// 앱별 서버 이름. 설정 처리 원본은 wenote의 aiConfig.cjs다.
module.exports = require("./aiConfig.cjs").createClaudeConfig({ serverName: "wecut" });
