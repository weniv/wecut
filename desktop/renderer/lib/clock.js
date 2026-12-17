// 재생 위치(출력 시간). 화면 전체를 1초에 60번 다시 그리지 않도록, 필요한 곳만 구독해 직접 고친다.
import { useEffect, useState } from "react";

export const createClock = () => {
  const listeners = new Set();
  const clock = {
    t: 0,
    playing: false,
    set(t) {
      clock.t = t;
      for (const listener of listeners) listener(t);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return clock;
};

/** 재생 위치를 state로 (interval ms마다 한 번만 바꾼다) */
export const useClockTime = (clock, interval = 100) => {
  const [time, setTime] = useState(clock.t);
  useEffect(() => {
    let last = 0;
    let timer = 0;
    const off = clock.subscribe((t) => {
      const now = performance.now();
      clearTimeout(timer);
      if (now - last >= interval) {
        last = now;
        setTime(t);
      } else timer = setTimeout(() => setTime(clock.t), interval);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [clock, interval]);
  return time;
};
