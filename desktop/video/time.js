// 시간 표기와 읽기. 엔진 안의 시간은 모두 초(소수)다.

export const EPS = 1e-4;

/** 밀리초 자리까지 */
export const r3 = (value) => Math.round(value * 1000) / 1000;

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/**
 * 사람·AI가 읽기 좋은 시간: 1:02.35, 1:02:03.40 (시간이 있으면)
 * @param {number} seconds
 * @param {number} [digits] 소수 자리 (기본 2)
 */
export const formatTime = (seconds, digits = 2) => {
  const negative = seconds < 0;
  let rest = Math.abs(seconds);
  const scale = 10 ** digits;
  rest = Math.round(rest * scale) / scale;
  const hours = Math.floor(rest / 3600);
  rest -= hours * 3600;
  const minutes = Math.floor(rest / 60);
  rest -= minutes * 60;
  const secondsText = rest.toFixed(digits).padStart(digits ? digits + 3 : 2, "0");
  const body = hours ? `${hours}:${String(minutes).padStart(2, "0")}:${secondsText}` : `${minutes}:${secondsText}`;
  return negative ? `-${body}` : body;
};

/** SRT 시간: 00:01:02,350 */
export const formatSrtTime = (seconds) => {
  const ms = Math.max(0, Math.round(seconds * 1000));
  const hours = Math.floor(ms / 3600000);
  const minutes = Math.floor((ms % 3600000) / 60000);
  const secs = Math.floor((ms % 60000) / 1000);
  const millis = ms % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(millis).padStart(3, "0")}`;
};

export class TimeError extends Error {}

/**
 * 시간 읽기: 숫자(초), "62.5", "1:02.5", "01:02:03.4", "1:02,500"(SRT)
 * @returns {number}
 */
export const parseTime = (value, label = "시간") => {
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TimeError(`${label}이(가) 숫자가 아니에요.`);
    return value;
  }
  if (typeof value !== "string" || !value.trim()) throw new TimeError(`${label}을(를) 주세요 (초 또는 분:초).`);
  const text = value.trim().replace(",", ".").replace(/초$/, "");
  if (/^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  const match = text.match(/^(?:(\d+):)?(\d{1,2}):(\d{1,2}(?:\.\d+)?)$/);
  if (!match) throw new TimeError(`${label} '${value}'을(를) 읽지 못했어요. 초(예: 62.5)나 분:초(예: 1:02.5)로 주세요.`);
  const [, hours = "0", minutes, seconds] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
};
