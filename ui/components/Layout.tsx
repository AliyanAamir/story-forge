import {useCallback, useEffect, useState} from 'react';

export type Layout = {libW: number; agentW: number; bottomH: number; inspH: number; libOpen: boolean; agentOpen: boolean; libSide: 'left' | 'right'; agentView: 'sidebar' | 'full'; timelineOpen: boolean};
const DEFAULT: Layout = {libW: 300, agentW: 380, bottomH: 330, inspH: 280, libOpen: true, agentOpen: true, libSide: 'left', agentView: 'sidebar', timelineOpen: true};
const KEY = 'vs-layout';

// Panel sizes, docking and collapse state survive restarts.
export function useLayout() {
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      return {...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) ?? '{}')};
    } catch {
      return DEFAULT;
    }
  });
  useEffect(() => localStorage.setItem(KEY, JSON.stringify(layout)), [layout]);
  const set = useCallback((patch: Partial<Layout>) => setLayout((l) => ({...l, ...patch})), []);
  const reset = useCallback(() => setLayout(DEFAULT), []);
  return [layout, set, reset] as const;
}

// A drag handle on a panel edge. dir: which way the pointer grows the panel; axis x or y.
export function Splitter({value, onChange, min, max, axis, dir, className = ''}: {value: number; onChange: (v: number) => void; min: number; max: number; axis: 'x' | 'y'; dir: 1 | -1; className?: string}) {
  const down = (e: React.PointerEvent) => {
    e.preventDefault();
    const start = axis === 'x' ? e.clientX : e.clientY;
    const from = value;
    document.body.classList.add(axis === 'x' ? 'resizing-x' : 'resizing-y');
    const move = (ev: PointerEvent) => onChange(Math.min(max, Math.max(min, from + dir * ((axis === 'x' ? ev.clientX : ev.clientY) - start))));
    const up = () => {
      document.body.classList.remove('resizing-x', 'resizing-y');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };
  return <div className={`splitter ${axis} ${className}`} onPointerDown={down} />;
}
