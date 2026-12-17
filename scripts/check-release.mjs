// 태그로 설치 파일을 만들 때: 태그(v<버전>)·package.json·package-lock·CHANGELOG의 판이 맞는지 확인한다
import assert from "node:assert/strict";
import fs from "node:fs";
const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const lock = JSON.parse(fs.readFileSync(new URL("../package-lock.json", import.meta.url), "utf8"));
assert.equal(pkg.version, lock.version);
assert.equal(pkg.version, lock.packages[""].version);
assert.equal(pkg.license, "MIT");
if (process.env.GITHUB_REF_TYPE === "tag") assert.equal(process.env.GITHUB_REF_NAME, `v${pkg.version}`, "태그와 package.json 버전이 달라요");
assert.ok(fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8").includes(`## ${pkg.version}`), "CHANGELOG에 이 판이 없어요");
assert.ok(fs.readFileSync(new URL("../LICENSE", import.meta.url), "utf8").includes("MIT License"));
console.log(`Release metadata verified: ${pkg.version}`);
