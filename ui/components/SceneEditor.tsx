import React, {useEffect, useRef, useState} from 'react';
import {call} from '../api';
import {Icon} from './Icon';

// The scene editor beside the stage while a motion graphic is open (double-click it in the preview):
// its layers (select, show/hide) and the selected element's animations as bars on the scene's own timeline.
// Drag a bar to move when it starts, drag its right edge to change how long it takes, or type exact values.
type Layer = {id: string; tag: string; depth: number; text: string; animations: number};
type Anim = {id: string; kind: string; target: string; at: number; dur: number; out: number | null; editable: string[]};
type Info = {layers: Layer[]; animations: Anim[]};

const decode = (t: string) => t.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
const LABEL: Record<string, string> = {reveal: 'Reveal', kinetic: 'Kinetic type', highlight: 'Highlight', counter: 'Counter', draw: 'Draw', scribble: 'Scribble', progress: 'Progress', exit: 'Exit', text3d: '3D type', bars: 'Bars', checklist: 'Checklist', typeOn: 'Type on', punch: 'Punch', slideStack: 'Slides', camera: 'Camera', set: 'Set', 'tween to': 'Tween', 'tween from': 'Tween', 'tween fromTo': 'Tween'};

// docked: in a side column; onDragHeader: start dragging it to another place (left, right or floating)
// Lives inside the clip inspector's Motion graphic box (embedded): no header of its own.
export function SceneEditor({url, scene, sel, seconds, nonce, onSelect}: {url: string; scene: string; sel: string | null; seconds: number; nonce: number; onSelect: (id: string | null) => void}) {
  const [info, setInfo] = useState<Info | null>(null);
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<Record<string, {at: number; dur: number}>>({});
  useEffect(() => {
    let live = true;
    fetch(`${url}__sf/scene-info/${scene}`).then((r) => (r.ok ? r.json() : null)).then((d) => live && (setInfo(d), setDraft({}))).catch(() => {});
    return () => void (live = false);
  }, [url, scene, nonce]);

  const save = (edits: {id: string; field: string; value: number}[]) => call('scene:anim', scene, edits).catch(() => {});
  const mine = (info?.animations ?? []).filter((a) => sel && (a.target === `#${sel}` || a.target.startsWith(`#${sel} `)));
  const total = Math.max(seconds, ...mine.map((a) => a.at + a.dur), 0.1);

  return (
    <div className="scene-ed embedded">
      <div className="se-sec">Layers</div>
      <div className="se-layers">
        {(info?.layers ?? []).map((l, i) => (
          <div key={l.id} className={`se-layer ${sel === l.id ? 'on' : ''} ${hidden.has(l.id) ? 'off' : ''}`} style={{paddingLeft: 8 + l.depth * 12, ['--i' as any]: i}} onClick={() => onSelect(l.id)}>
            <span className="se-tag">{l.tag}</span>
            <span className="se-name">{decode(l.text) || l.id.replace(`${scene.toLowerCase()}-`, '')}</span>
            {l.animations > 0 && <span className="se-count" title={`${l.animations} animation${l.animations > 1 ? 's' : ''}`}>{l.animations}</span>}
            <button className="icon se-eye" title={hidden.has(l.id) ? 'Show' : 'Hide'} onClick={(e) => {
              e.stopPropagation();
              const off = !hidden.has(l.id);
              setHidden((h) => { const n = new Set(h); off ? n.add(l.id) : n.delete(l.id); return n; });
              call('scene:edit', scene, l.id, {style: {visibility: off ? 'hidden' : null}}).catch(() => {});
            }}><Icon name={hidden.has(l.id) ? 'eyeOff' : 'eye'} size={12} /></button>
          </div>
        ))}
        {info && !info.layers.length && <p className="muted tiny">No named elements in this scene.</p>}
      </div>
      <div className="se-sec">Animation{sel ? <span className="muted"> · {sel.replace(`${scene.toLowerCase()}-`, '')}</span> : null}</div>
      {!sel && <p className="muted tiny se-hint">Click an element on the stage or in Layers to time its animation.</p>}
      {sel && !mine.length && <p className="muted tiny se-hint">This element has no animation of its own (it may move with its parent).</p>}
      {sel && mine.length > 0 && (
        <div className="se-anims">
          <div className="se-ruler">{Array.from({length: Math.floor(total) + 1}, (_, s) => <span key={s} style={{left: `${(s / total) * 100}%`}}>{s}s</span>)}</div>
          {mine.map((a, i) => {
            const d = draft[a.id] ?? {at: a.at, dur: a.dur};
            return <AnimRow key={a.id} a={a} d={d} total={total} i={i}
              onDraft={(v) => setDraft((x) => ({...x, [a.id]: v}))}
              onCommit={(v) => {
                const edits: {id: string; field: string; value: number}[] = [];
                if (a.editable.includes('at') && Math.abs(v.at - a.at) > 0.001) edits.push({id: a.id, field: 'at', value: v.at});
                if (a.editable.includes('dur') && Math.abs(v.dur - a.dur) > 0.001) edits.push({id: a.id, field: 'dur', value: v.dur});
                if (edits.length) save(edits);
              }} />;
          })}
        </div>
      )}
    </div>
  );
}

function AnimRow({a, d, total, i, onDraft, onCommit}: {a: Anim; d: {at: number; dur: number}; total: number; i: number; onDraft: (v: {at: number; dur: number}) => void; onCommit: (v: {at: number; dur: number}) => void}) {
  const track = useRef<HTMLDivElement>(null);
  const drag = (e: React.PointerEvent, mode: 'move' | 'len') => {
    if (mode === 'move' && !a.editable.includes('at')) return;
    if (mode === 'len' && !a.editable.includes('dur')) return;
    e.preventDefault();
    e.stopPropagation();
    const w = track.current!.getBoundingClientRect().width;
    const x0 = e.clientX;
    const start = {...d};
    let last = start;
    const snap = (v: number) => Math.round(v * 20) / 20; // 0.05 s steps
    const mv = (ev: PointerEvent) => {
      const dt = ((ev.clientX - x0) / w) * total;
      last = mode === 'move' ? {at: Math.max(0, snap(start.at + dt)), dur: start.dur} : {at: start.at, dur: Math.max(0.05, snap(start.dur + dt))};
      onDraft(last);
    };
    const up = () => {
      window.removeEventListener('pointermove', mv);
      window.removeEventListener('pointerup', up);
      onCommit(last);
    };
    window.addEventListener('pointermove', mv);
    window.addEventListener('pointerup', up);
  };
  const num = (field: 'at' | 'dur', label: string) => (
    <label className="se-num">{label}
      <input type="number" step={0.05} min={field === 'dur' ? 0.05 : 0} disabled={!a.editable.includes(field)} value={+d[field].toFixed(2)}
        onChange={(e) => onDraft({...d, [field]: Math.max(field === 'dur' ? 0.05 : 0, Number(e.target.value) || 0)})}
        onBlur={() => onCommit(d)} onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()} />
    </label>
  );
  return (
    <div className="se-anim" style={{['--i' as any]: i}}>
      <div className="se-anim-head"><b>{LABEL[a.kind] ?? a.kind}</b>{num('at', 'start')}{a.kind !== 'set' && num('dur', 'length')}</div>
      <div className="se-track" ref={track}>
        <div className={`se-bar ${a.kind === 'set' ? 'set' : ''}`} style={{left: `${(d.at / total) * 100}%`, width: a.kind === 'set' ? undefined : `${Math.max(1, (d.dur / total) * 100)}%`}} onPointerDown={(e) => drag(e, 'move')}>
          {a.kind !== 'set' && <i className="se-grip" onPointerDown={(e) => drag(e, 'len')} />}
        </div>
      </div>
    </div>
  );
}
