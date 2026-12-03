import {useCallback, useEffect, useState} from 'react';

// Side panels and where each one docks. Drag a panel by its header to the left or right column (the scene editor can
// also float over the preview). libW / agentW are the widths of the left / right columns.
export type PanelId = 'library' | 'inspector' | 'agents' | 'scene';
export type Dock = 'left' | 'right' | 'float';
export type Layout = {libW: number; agentW: number; bottomH: number; inspH: number; libOpen: boolean; agentOpen: boolean; libSide: 'left' | 'right'; agentView: 'sidebar' | 'full'; timelineOpen: boolean; dock: Record<PanelId, Dock>};
const DEFAULT: Layout = {libW: 300, agentW: 380, bottomH: 330, inspH: 280, libOpen: true, agentOpen: true, libSide: 'left', agentView: 'sidebar', timelineOpen: true, dock: {library: 'left', inspector: 'right', agents: 'right', scene: 'float'}};
// the order panels stack in, top to bottom, inside a column
export const PANEL_ORDER: PanelId[] = ['scene', 'library', 'inspector', 'agents'];
const KEY = 'vs-layout';

// Panel sizes, docking and collapse state survive restarts.
export function useLayout() {
  const [layout, setLayout] = useState<Layout>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
      // layouts saved before panels could dock anywhere: the library keeps its side
      return {...DEFAULT, ...saved, dock: {...DEFAULT.dock, ...(saved.libSide && {library: saved.libSide}), ...saved.dock}};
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
