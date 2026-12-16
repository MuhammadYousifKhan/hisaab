'use client';
// A total that ticks up to its value. The server renders the real figure, and the real figure is what stays on
// screen if scripts are off or the viewer has asked for less motion.
import { useEffect, useRef } from 'react';
import { fmtRs } from '@/lib/engine/util';

type Format = 'money' | 'int' | 'percent';
const show = (v: number, format: Format) => (format === 'money' ? fmtRs(v) : format === 'percent' ? v + '%' : v.toLocaleString('en-US'));

export default function CountUp({ value, format = 'int' }: { value: number; format?: Format }) {
  const ref = useRef<HTMLSpanElement>(null);
  const from = useRef<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // The first run starts near the value so nothing visibly drops to zero; later changes run from the old figure.
    const start = from.current ?? Math.round(value * 0.82);
    from.current = value;
    if (start === value || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = show(value, format); return; }
    // Whole rupees while moving, so paisa don't flicker.
    const step = format === 'money' ? 100 : 1;
    let frame = 0;
    const began = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - began) / 750), eased = 1 - Math.pow(1 - t, 3);
      el.textContent = show(t === 1 ? value : Math.round((start + (value - start) * eased) / step) * step, format);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); el.textContent = show(value, format); };
  }, [value, format]);
  return <span ref={ref} className="num">{show(value, format)}</span>;
}
