// Select, move and resize what is on screen, like a phone editor: click a caption, title, image or video
// to select it, drag to move, drag a corner to resize, double-click text or captions to edit them.
// The preview tells the app what changed; the app saves it as an ordinary clip edit (one undo step per drag).
import React, {useEffect, useRef, useState} from 'react';
import type {Project} from './Timeline';

type Clip = Project['clips'][number];
type Patch = Record<string, number>;
type Drag = {id: string; mode: 'move' | 'resize'; x0: number; y0: number; c: Clip; cx: number; cy: number; d0: number; patch?: Patch};

const post = (msg: object) => window.parent.postMessage({source: 'vs-preview', ...msg}, '*');
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));

export function Editor({project, selected, onSelect, onLocal}: {project: Project; selected: string | null; onSelect: (id: string | null) => void; onLocal: (id: string, patch: Patch | null) => void}) {
  const root = useRef<HTMLDivElement>(null);
  const selBox = useRef<HTMLDivElement>(null);
  const hoverBox = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [guides, setGuides] = useState<{v: boolean; h: boolean}>({v: false, h: false});
  const drag = useRef<Drag | null>(null);
  const latest = useRef(project);
  latest.current = project;

  // size of the composition on screen (the player letterboxes it into the window)
  const view = () => {
    const w = window.innerWidth, h = window.innerHeight;
    const k = Math.min(w / project.width, h / project.height);
    return {k, w: project.width * k, h: project.height * k};
  };
  const editable = (id: string) => {
    const c = latest.current.clips.find((x) => x.id === id);
    const t = c && latest.current.tracks.find((x) => x.id === c.track) as (Project['tracks'][number] & {locked?: boolean}) | undefined;
    return !!c && !t?.hidden && !t?.locked;
  };
  const boxOf = (id: string) => document.querySelector(`[data-clip-box="${CSS.escape(id)}"]`)?.getBoundingClientRect() ?? null;
  // the smallest on-screen element under the pointer wins, so a caption is picked over the footage behind it
  const hit = (x: number, y: number) => {
    let best: {id: string; area: number} | null = null;
    for (const el of document.querySelectorAll<HTMLElement>('[data-clip-box]')) {
      const id = el.dataset.clipBox!;
      if (!editable(id)) continue;
      const r = el.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top || y > r.bottom || r.width < 2) continue;
      const area = r.width * r.height;
      if (!best || area < best.area) best = {id, area};
    }
    return best?.id ?? null;
  };

  // boxes follow their element every frame (it moves while playing and animating)
  useEffect(() => {
    let raf = 0;
    const place = (el: HTMLDivElement | null, id: string | null) => {
      if (!el) return;
      const r = id ? boxOf(id) : null;
      el.style.display = r ? 'block' : 'none';
      if (r) Object.assign(el.style, {left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`});
    };
    const loop = () => {
      place(selBox.current, selected);
      place(hoverBox.current, hover && hover !== selected ? hover : null);
      raf = requestAnimationFrame(loop);
    };
    loop();
    return () => cancelAnimationFrame(raf);
  }, [selected, hover]);

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const handle = (e.target as HTMLElement).dataset.handle;
    const id = handle && selected ? selected : hit(e.clientX, e.clientY);
    onSelect(id);
    post({type: 'pick', id, shift: e.shiftKey});
    if (!id) return;
    const c = latest.current.clips.find((x) => x.id === id);
    const r = boxOf(id);
    if (!c || !r) return;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    drag.current = {id, mode: handle ? 'resize' : 'move', x0: e.clientX, y0: e.clientY, c, cx, cy, d0: Math.max(8, Math.hypot(e.clientX - cx, e.clientY - cy))};
    root.current?.setPointerCapture(e.pointerId);
  };

  const move = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return setHover(hit(e.clientX, e.clientY));
    const {k, h} = view();
    const dx = (e.clientX - d.x0) / k, dy = (e.clientY - d.y0) / k;
    if (!d.patch && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 3) return;
    const snap = 10 / k;
    let patch: Patch;
    let v = false, hz = false;
    if (d.mode === 'resize') {
      const f = Math.hypot(e.clientX - d.cx, e.clientY - d.cy) / d.d0;
      // text grows by font size (scaling the layer would pull it toward the frame centre); captions by their own size
      patch = d.c.type === 'captions' ? {captionScale: +clamp((d.c.captionScale ?? 1) * f, 0.3, 4).toFixed(3)}
        : d.c.type === 'text' ? {fontSize: Math.round(clamp((d.c.fontSize ?? 64) * f, 12, 600))}
          : {scale: +clamp((d.c.scale ?? 1) * f, 0.05, 8).toFixed(3)};
    } else {
      let x = Math.round((d.c.x ?? 0) + dx);
      if (Math.abs(x) < snap) (x = 0), (v = true);
      if (d.c.type === 'captions') {
        let y = clamp((d.c.captionY ?? 0.7) + (e.clientY - d.y0) / h, 0.04, 0.96);
        if (Math.abs(y - 0.5) < snap / latest.current.height) (y = 0.5), (hz = true);
        patch = {x, captionY: +y.toFixed(4)};
      } else {
        let y = Math.round((d.c.y ?? 0) + dy);
        if (Math.abs(y) < snap) y = 0;
        patch = {x, y};
      }
    }
    d.patch = patch;
    setGuides({v, h: hz});
    onLocal(d.id, patch);
  };

  const up = () => {
    const d = drag.current;
    drag.current = null;
    setGuides({v: false, h: false});
    if (d?.patch) post({type: 'update', id: d.id, patch: d.patch});
    // the app's saved project replaces the local one; drop the override once it is sent
    if (d?.patch) setTimeout(() => !drag.current && onLocal(d.id, null), 600);
  };

  const dbl = (e: React.MouseEvent) => {
    const id = hit(e.clientX, e.clientY);
    if (id) post({type: 'edit', id});
  };

  return (
    <div ref={root} className="ed-root" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => !drag.current && setHover(null)} onDoubleClick={dbl}
      style={{position: 'fixed', inset: 0, zIndex: 10, cursor: hover ? 'move' : 'default', touchAction: 'none', userSelect: 'none'}}>
      <div ref={hoverBox} style={{position: 'fixed', display: 'none', pointerEvents: 'none', outline: '1.5px dashed rgba(255,255,255,.55)', borderRadius: 3}} />
      <div ref={selBox} style={{position: 'fixed', display: 'none', pointerEvents: 'none', outline: '2px solid #7c5cff', boxShadow: '0 0 0 1px rgba(0,0,0,.4)', borderRadius: 3}}>
        {['nw', 'ne', 'sw', 'se'].map((c) => (
          <i key={c} data-handle={c} style={{position: 'absolute', width: 12, height: 12, borderRadius: 6, background: '#fff', border: '2px solid #7c5cff', pointerEvents: 'auto', cursor: `${c}-resize`,
            left: c.includes('w') ? -7 : undefined, right: c.includes('e') ? -7 : undefined, top: c.includes('n') ? -7 : undefined, bottom: c.includes('s') ? -7 : undefined}} />
        ))}
      </div>
      {guides.v && <div style={{position: 'fixed', top: 0, bottom: 0, left: '50%', width: 1, background: '#ff4fd8', pointerEvents: 'none'}} />}
      {guides.h && <div style={{position: 'fixed', left: 0, right: 0, top: '50%', height: 1, background: '#ff4fd8', pointerEvents: 'none'}} />}
    </div>
  );
}
