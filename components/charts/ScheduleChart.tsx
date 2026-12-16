'use client';
// What each installment is made of: principal, interest and charges, stacked, one bar per installment on a single
// scale. Hover or focus a bar for its figures; the full table sits beside it for anyone who prefers numbers.
import { useEffect, useRef, useState } from 'react';
import { fmtDate, fmtRs } from '@/lib/engine/util';

export interface ChartRow { no: number; due: number; principal: number; interest: number; charges: number }

const SERIES = [
  { key: 'principal', label: 'Principal' },
  { key: 'interest', label: 'Interest' },
  { key: 'charges', label: 'Charges' },
] as const;

function niceStep(raw: number) {
  if (raw <= 0) return 100;
  const p = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * p;
}
const compact = (v: number) => { const r = v / 100; return r >= 1000 ? Math.round(r / 100) / 10 + 'K' : String(Math.round(r)); };

export default function ScheduleChart({ rows }: { rows: ChartRow[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(640);
  const [hot, setHot] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const watch = new ResizeObserver(() => setWidth(Math.max(260, Math.floor(el.clientWidth))));
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  if (!rows.length) return null;
  const present = SERIES.filter(s => rows.some(r => r[s.key] > 0));
  const height = 220, left = 46, bottom = 26, top = 8;
  const total = (r: ChartRow) => r.principal + r.interest + r.charges;
  const step = niceStep(Math.max(...rows.map(total)) / 4);
  const max = Math.ceil(Math.max(...rows.map(total)) / step) * step || step;
  const band = (width - left - 4) / rows.length;
  const bar = Math.max(2, Math.min(24, band * 0.7));
  const y = (v: number) => top + (height - top - bottom) * (1 - v / max);
  const every = Math.max(1, Math.ceil(rows.length / Math.max(3, Math.floor(width / 70))));
  const ticks = Array.from({ length: Math.round(max / step) + 1 }, (_, i) => i * step);
  const shown = hot === null ? null : rows[Math.min(hot, rows.length - 1)];

  return (
    <figure className="viz">
      <div className="viz-legend">
        {present.map(s => <span key={s.key}><i className={'swatch ' + s.key} />{s.label}</span>)}
      </div>
      <div className="viz-plot" ref={box} onPointerLeave={() => setHot(null)}>
        <svg width={width} height={height} role="img" aria-label={'Each of ' + rows.length + ' installments split into ' + present.map(s => s.label.toLowerCase()).join(', ') + '. The same figures are in the schedule table.'}>
          {ticks.map(v => (
            <g key={v}>
              <line x1={left} x2={width - 4} y1={y(v)} y2={y(v)} className={v === 0 ? 'c-axis' : 'c-grid-line'} />
              <text x={left - 8} y={y(v) + 4} textAnchor="end" className="c-tick">{compact(v)}</text>
            </g>
          ))}
          {rows.map((r, k) => {
            const x = left + band * k + (band - bar) / 2;
            let base = 0;
            const parts = present.filter(s => r[s.key] > 0);
            return (
              <g key={r.no} className="viz-bar" style={{ animationDelay: Math.min(k * 18, 500) + 'ms' }} opacity={hot === null || hot === k ? 1 : 0.45}>
                {parts.map((s, i) => {
                  const bottomY = y(base);
                  base += r[s.key];
                  const topY = y(base), last = i === parts.length - 1;
                  // A 2px gap separates stacked parts; only the top of the stack is rounded.
                  const h = Math.max(0.5, bottomY - topY - (i ? 2 : 0));
                  const radius = last ? Math.min(4, bar / 2, h) : 0;
                  return <path key={s.key} className={'fill-' + s.key} d={`M${x},${topY + h} v${-(h - radius)} q0,${-radius} ${radius},${-radius} h${bar - 2 * radius} q${radius},0 ${radius},${radius} v${h - radius} z`} />;
                })}
              </g>
            );
          })}
          {rows.map((r, k) => (
            <rect key={r.no} x={left + band * k} y={top} width={band} height={height - top - bottom} fill="transparent" tabIndex={0}
              aria-label={'Installment ' + r.no + ', due ' + fmtDate(r.due, 'en', true) + ', ' + fmtRs(total(r))}
              onPointerEnter={() => setHot(k)} onFocus={() => setHot(k)} onBlur={() => setHot(null)} />
          ))}
          {rows.map((r, k) => (k % every === 0 ? <text key={r.no} x={left + band * k + band / 2} y={height - 8} textAnchor="middle" className="c-tick">{r.no}</text> : null))}
        </svg>
        {shown && hot !== null && (
          <div className="viz-tip" style={{ left: Math.min(Math.max(left + band * hot + band / 2, 90), width - 90) }}>
            <b>#{shown.no} · {fmtDate(shown.due, 'en', true)}</b>
            {present.map(s => <span key={s.key}><i className={'swatch ' + s.key} />{s.label}<em>{fmtRs(shown[s.key])}</em></span>)}
            <span className="total">Payment<em>{fmtRs(total(shown))}</em></span>
          </div>
        )}
      </div>
      <figcaption>Installment number</figcaption>
    </figure>
  );
}

/** One bar showing the split of everything to be repaid. */
export function CostSplit({ principal, interest, charges }: { principal: number; interest: number; charges: number }) {
  const parts = [{ key: 'principal', label: 'Amount borrowed', v: principal }, { key: 'interest', label: 'Interest', v: interest }, { key: 'charges', label: 'Service charge', v: charges }].filter(p => p.v > 0);
  const total = parts.reduce((s, p) => s + p.v, 0);
  if (!total) return null;
  return (
    <div className="split">
      <div className="split-bar" role="img" aria-label={parts.map(p => p.label + ' ' + fmtRs(p.v)).join(', ')}>
        {parts.map(p => <span key={p.key} className={'bg-' + p.key} style={{ flexGrow: p.v }} />)}
      </div>
      <ul>{parts.map(p => <li key={p.key}><i className={'swatch ' + p.key} /><span>{p.label}</span><b>{fmtRs(p.v)}</b><em>{Math.round((p.v / total) * 100)}%</em></li>)}</ul>
    </div>
  );
}
