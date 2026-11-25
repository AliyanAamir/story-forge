import React, {useLayoutEffect, useRef, useState} from 'react';

// Windowed grid/list: only the rows in view (plus overscan) are mounted, so a bin of hundreds stays light.
// Row height comes from the measured column width (tiles keep their aspect), so it works for any panel size.
export function VirtualGrid<T>({items, minCol, gap = 8, rowHeight, overscan = 3, pad = 10, render, className = '', empty}: {
  items: T[]; minCol: number; gap?: number; rowHeight: (colWidth: number) => number; overscan?: number; pad?: number;
  render: (item: T, index: number) => React.ReactNode; className?: string; empty?: React.ReactNode;
}) {
  const el = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({w: 0, h: 0, top: 0});
  useLayoutEffect(() => {
    const node = el.current;
    if (!node) return;
    let raf = 0;
    const read = () => setBox((b) => {
      const n = {w: node.clientWidth, h: node.clientHeight, top: node.scrollTop};
      return n.w === b.w && n.h === b.h && n.top === b.top ? b : n;
    });
    const onScroll = () => (cancelAnimationFrame(raf), (raf = requestAnimationFrame(read)));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(node);
    node.addEventListener('scroll', onScroll, {passive: true});
    return () => (ro.disconnect(), node.removeEventListener('scroll', onScroll), cancelAnimationFrame(raf));
  }, []);
  const inner = Math.max(0, box.w - pad * 2);
  const cols = Math.max(1, Math.floor((inner + gap) / (minCol + gap)));
  const colW = cols ? (inner - gap * (cols - 1)) / cols : inner;
  const rh = Math.max(1, rowHeight(colW));
  const rows = Math.ceil(items.length / cols);
  const first = Math.max(0, Math.floor((box.top - pad) / (rh + gap)) - overscan);
  const last = Math.min(rows, Math.ceil((box.top + box.h) / (rh + gap)) + overscan);
  const shown: React.ReactNode[] = [];
  if (box.w) {
    for (let r = first; r < last; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        if (i >= items.length) break;
        shown.push(
          <div key={i} className="vg-cell" style={{position: 'absolute', top: pad + r * (rh + gap), left: pad + c * (colW + gap), width: colW, height: rh}}>
            {render(items[i], i)}
          </div>,
        );
      }
    }
  }
  return (
    <div ref={el} className={`vgrid ${className}`} style={{overflowY: 'auto', position: 'relative', flex: 1, minHeight: 0}}>
      {!items.length && empty}
      <div style={{height: rows ? pad * 2 + rows * rh + (rows - 1) * gap : 0, position: 'relative'}}>{shown}</div>
    </div>
  );
}

// Infinite scroll over a list already in memory: renders `step` items, then the next `step` each time the
// sentinel scrolls into view. Resets to the first page when `reset` changes (a new filter or search).
export function useInfinite<T>(items: T[], step = 60, reset: unknown = null) {
  const [n, setN] = useState(step);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => setN(step), [reset, step]);
  const more = n < items.length;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !more) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setN((x) => x + step), {rootMargin: '800px'});
    io.observe(el);
    return () => io.disconnect();
  }, [more, step, n]);
  return {shown: more ? items.slice(0, n) : items, sentinel: <div ref={ref} className="sentinel" aria-hidden />};
}

// Calls onVisible when it scrolls into view: for lists that fetch their next page from the main process.
export function Sentinel({onVisible, active, loading}: {onVisible: () => void; active: boolean; loading?: boolean}) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onVisible);
  cb.current = onVisible;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || !active || loading) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && cb.current(), {rootMargin: '600px'});
    io.observe(el);
    return () => io.disconnect();
  }, [active, loading]);
  return <div ref={ref} className="sentinel">{loading && <i className="spin" />}</div>;
}
