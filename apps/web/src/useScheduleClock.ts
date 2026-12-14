import { useEffect, useRef, useState } from 'react';

// Keep a visible schedule current without opening overlapping provider reads or
// invalidating an in-progress registration. Resume from wall time after sleep.
export function useScheduleClock(paused: boolean) {
  const [clock, setClock] = useState(() => ({ now: Date.now(), revision: 0 }));
  const lastRead = useRef(clock.now);
  useEffect(() => {
    if (paused) return;
    const tick = () => {
      if (document.hidden) return;
      const now = Date.now();
      const refresh = now - lastRead.current >= 5 * 60_000;
      if (refresh) lastRead.current = now;
      setClock((previous) => ({ now, revision: previous.revision + Number(refresh) }));
    };
    const wake = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearTimeout(wake);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [paused]);
  return clock;
}
