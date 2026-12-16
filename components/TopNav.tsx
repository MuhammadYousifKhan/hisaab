'use client';
import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface NavItem { href: string; match: string; label: string; current: boolean }

const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** The view switch in the top bar, with a highlight that slides to the current view. */
export default function TopNav({ items }: { items: NavItem[] }) {
  const nav = useRef<HTMLElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  const active = items.findIndex(i => i.current);

  useBrowserLayoutEffect(() => {
    const el = nav.current;
    if (!el) return;
    const measure = () => {
      const link = el.querySelector<HTMLAnchorElement>('a[aria-current="page"]');
      setPill(link && link.offsetWidth ? { x: link.offsetLeft, w: link.offsetWidth } : null);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [active, items.length]);

  return (
    <nav className={'views' + (pill ? ' has-pill' : '')} aria-label="Main" ref={nav}>
      {pill && <span className="views-pill" aria-hidden="true" style={{ width: pill.w, transform: 'translateX(' + pill.x + 'px)' }} />}
      {items.map(v => <Link key={v.href} href={v.href} aria-current={v.current ? 'page' : undefined}>{v.label}</Link>)}
    </nav>
  );
}
