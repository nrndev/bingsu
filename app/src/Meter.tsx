// The level meter: five bars with a fast attack (~60 ms) and a slower release (~220 ms), Yogurt's numbers.
import { useCallback, useEffect, useRef, useState } from "react";

/** Five level bars with a fast attack (~60 ms) and a slower release (~220 ms), Yogurt's numbers. */
export function useMeter() {
  const target = useRef(0);
  const shown = useRef(0);
  const frame = useRef(0);
  const [level, setLevel] = useState(0);
  const tick = useCallback(() => {
    let last = performance.now();
    const step = (now: number) => {
      const dt = now - last;
      last = now;
      const t = target.current;
      const tau = t > shown.current ? 60 : 220;
      shown.current += (t - shown.current) * Math.min(1, dt / tau);
      setLevel(shown.current);
      if (t > 0 || shown.current > 0.01) frame.current = requestAnimationFrame(step);
      else frame.current = 0;
    };
    if (!frame.current) frame.current = requestAnimationFrame(step);
  }, []);
  const push = useCallback((l: number) => { target.current = l; tick(); }, [tick]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  return { level, push };
}

export function Meter({ level }: { level: number }) {
  return (
    <div className="meter" aria-hidden="true">
      {[0.55, 0.8, 1, 0.8, 0.55].map((k, i) => <i key={i} style={{ ["--h" as string]: Math.min(1, level * k * 1.25) }} />)}
    </div>
  );
}
