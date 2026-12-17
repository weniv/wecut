// 미리 보기 배속 목록: 한 단계씩 움직이고 끝에서 멈춘다
import assert from "node:assert/strict";
import test from "node:test";
import { RATES, stepRate } from "../desktop/renderer/lib/rates.js";

test("배속은 목록에서 한 단계씩 바뀌고 끝에서는 그대로다", () => {
  assert.equal(stepRate(1, 1), 1.25);
  assert.equal(stepRate(1, -1), 0.75);
  assert.equal(stepRate(4, 1), 4);
  assert.equal(stepRate(0.5, -1), 0.5);
  let rate = RATES[0];
  for (let step = 1; step < RATES.length; step += 1) rate = stepRate(rate, 1);
  assert.equal(rate, 4);
});

test("목록에 없는 배속에서도 가까운 단계로 간다", () => {
  assert.equal(stepRate(1.1, 1), 1.25);
  assert.equal(stepRate(1.1, -1), 1);
});
