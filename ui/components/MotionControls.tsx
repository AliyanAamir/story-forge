// Hands-on motion for one clip: keyframes (move, zoom, rotate, fade, blur over time) and, on video, a speed ramp.
// The maths is the app's own (core/motionkeys.mjs), so what you set here is exactly what agents set and what renders.
import React, {useRef, useState} from 'react';
import {Icon} from './Icon';
import {Clip, ClipKey} from '../api';
// @ts-ignore plain JS module shared with the app core
import * as MK from '../../core/motionkeys.mjs';

type Set = (patch: Partial<Clip>) => Promise<any>;
const PROPS: {id: keyof typeof DEFAULTS; label: string; step: number; unit: string}[] = [
  {id: 'scale', label: 'Zoom', step: 0.05, unit: '×'}, {id: 'x', label: 'X', step: 10, unit: 'px'}, {id: 'y', label: 'Y', step: 10, unit: 'px'},
  {id: 'rotate', label: 'Turn', step: 1, unit: '°'}, {id: 'opacity', label: 'Opacity', step: 0.05, unit: ''}, {id: 'blur', label: 'Blur', step: 1, unit: 'px'},
];
const DEFAULTS = {x: 0, y: 0, scale: 1, rotate: 0, opacity: 1, blur: 0};
const EASES: [string, string][] = [['out', 'Fast, then settle'], ['inOut', 'Smooth'], ['in', 'Slow, then fast'], ['expo', 'Snap'], ['back', 'Overshoot'], ['linear', 'Even'], ['hold', 'Jump']];
// moves dropped in at the playhead: [frames from the playhead, values, ease]
const MOVES: Record<string, {label: string; keys?: [number, Partial<ClipKey>][]; look?: [number, number]}> = {
  punch: {label: 'Punch in and back', keys: [[0, {scale: 1}], [4, {scale: 1.25, ease: 'expo'}], [20, {scale: 1, ease: 'inOut'}]]},
  zoomHold: {label: 'Zoom in and hold', keys: [[0, {scale: 1}], [6, {scale: 1.35, ease: 'out'}]]},
  tilt: {label: 'Tilt and settle', keys: [[0, {rotate: -6, scale: 1.12}], [14, {rotate: 0, scale: 1, ease: 'back'}]]},
  blurIn: {label: 'Blur in', keys: [[0, {blur: 24, opacity: 0}], [8, {blur: 0, opacity: 1, ease: 'out'}]]},
  slideOff: {label: 'Slide off left', keys: [[0, {x: 0}], [10, {x: -1400, ease: 'in'}]]},
  lookLeft: {label: 'Follow the look: left', look: [-1, 0]},
  lookRight: {label: 'Follow the look: right', look: [1, 0]},
  lookUp: {label: 'Follow the look: up', look: [0, -1]},
  lookDown: {label: 'Follow the look: down', look: [0, 1]},
  lookLens: {label: 'Follow the look: into the lens', look: [0, 0]},
  shake: {label: 'Shake', keys: [[0, {x: 0, y: 0}], [2, {x: 18, y: -10, ease: 'linear'}], [4, {x: -14, y: 8, ease: 'linear'}], [6, {x: 8, y: -4, ease: 'linear'}], [8, {x: 0, y: 0, ease: 'out'}]]},
};

export function MotionControls({c, fps, set, getFrame, seek, width = 1080, height = 1920}: {c: Clip; fps: number; set: Set; getFrame?: () => number; seek?: (f: number) => void; width?: number; height?: number}) {
  const keys = c.keys ?? [];
  const here = () => Math.max(0, Math.min(c.duration - 1, Math.round((getFrame?.() ?? c.start) - c.start)));
  const save = (next: ClipKey[]) => set({keys: [...next].sort((a, b) => a.at - b.at)});
  // a key at the playhead holding what the motion shows there, ready to change
  const addHere = () => {
    const at = here();
    if (keys.some((k) => k.at === at)) return;
    const used = PROPS.map((p) => p.id).filter((p) => keys.some((k) => k[p] != null));
    const now = MK.keyedAt(keys, at);
    save([...keys, {at, ...(used.length ? Object.fromEntries(used.map((p) => [p, +now[p].toFixed(3)])) : {scale: 1})}]);
  };
  const addMove = (id: string) => {
    const at = here();
    // the camera follows where the speaker looks, from the playhead on: it replaces the clip's keyframes
    if (MOVES[id].look) return set({keys: MK.gazeKeys({look: MOVES[id].look, duration: c.duration, width, height, at}), origin: c.origin ?? [0.5, 0.35]});
    const fresh = MOVES[id].keys!.map(([d, v]) => ({at: Math.min(c.duration - 1, at + d), ...v})).filter((k, i, all) => i === 0 || k.at > all[i - 1].at);
    save([...keys.filter((k) => !fresh.some((f) => f.at === k.at)), ...fresh] as ClipKey[]);
  };
  const patchKey = (i: number, patch: Partial<ClipKey>) => {
    const next = keys.map((k, j) => (j === i ? {...k, ...patch} : k));
    for (const k of next) for (const p of PROPS) if (k[p.id] == null || Number.isNaN(k[p.id])) delete k[p.id];
    // a key that sets nothing is no key; two keys cannot share a frame
    if (next.some((k, j) => j !== i && k.at === next[i].at)) return;
    save(next.filter((k) => PROPS.some((p) => k[p.id] != null)));
  };
  return (
    <div className="motion">
      <div className="motion-head">
        <span>Keyframes</span><span className="spacer" />
        <select value="" title="Add a ready-made move at the playhead" onChange={(e) => e.target.value && addMove(e.target.value)}>
          <option value="">Add a move…</option>
          {Object.entries(MOVES).map(([id, m]) => <option key={id} value={id}>{m.label}</option>)}
        </select>
        <button className="ghost small" title="Add a keyframe at the playhead" onClick={addHere}><Icon name="plus" size={12} /> Key</button>
      </div>
      {!keys.length && <div className="motion-empty">Move the playhead, then add a key or a move. The clip animates between keys.</div>}
      {keys.map((k, i) => (
        <div className="key-row" key={k.at}>
          <div className="key-top">
            <button className="key-time" title="Go to this keyframe" onClick={() => seek?.(c.start + k.at)}>{(k.at / fps).toFixed(2)}s</button>
            <input type="number" className="key-at" title="Frame from the clip start" defaultValue={k.at} min={0} max={c.duration} step={1}
              onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
              onBlur={(e) => { const v = Math.max(0, Math.min(c.duration, Math.round(Number(e.target.value)))); if (e.target.value !== '' && v !== k.at) patchKey(i, {at: v}); else e.target.value = String(k.at); }} />
            {i > 0 ? (
              <select value={k.ease ?? 'inOut'} title="How the clip arrives at this keyframe" onChange={(e) => patchKey(i, {ease: e.target.value})}>
                {EASES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select>
            ) : <span className="muted small key-first">start</span>}
            <span className="spacer" />
            <button className="icon" title="Remove this keyframe" onClick={() => save(keys.filter((_, j) => j !== i))}><Icon name="x" size={13} /></button>
          </div>
          <div className="key-vals">
            {PROPS.map((p) => (
              <label key={p.id} className={k[p.id] == null ? 'unset' : ''} title={`${p.label}${p.unit ? ` (${p.unit})` : ''}: leave empty to not key it here`}>
                <span>{p.label}</span>
                <input type="number" step={p.step} value={k[p.id] ?? ''} placeholder="·" onChange={(e) => patchKey(i, {[p.id]: e.target.value === '' ? undefined : Number(e.target.value)})} />
              </label>
            ))}
          </div>
        </div>
      ))}
      {keys.length > 0 && (
        <div className="motion-foot">
          <label title="The point zoom and turn happen around, across the frame"><span>Around X</span><input type="range" min={0} max={1} step={0.01} value={c.origin?.[0] ?? 0.5} onChange={(e) => set({origin: [Number(e.target.value), c.origin?.[1] ?? 0.5]})} /></label>
          <label title="The point zoom and turn happen around, down the frame"><span>Y</span><input type="range" min={0} max={1} step={0.01} value={c.origin?.[1] ?? 0.5} onChange={(e) => set({origin: [c.origin?.[0] ?? 0.5, Number(e.target.value)]})} /></label>
          <button className="ghost small" onClick={() => set({keys: [], origin: []} as any)}>Clear</button>
        </div>
      )}
      {c.type === 'video' && <SpeedRamp c={c} fps={fps} set={set} />}
    </div>
  );
}

// Rate on a log scale so 0.5x and 2x sit the same distance from 1x.
const W = 236, H = 84, LO = Math.log(0.1), HI = Math.log(8);
const yOf = (rate: number) => H - ((Math.log(rate) - LO) / (HI - LO)) * H;
const rateOf = (y: number) => Math.exp(LO + ((H - y) / H) * (HI - LO));

function SpeedRamp({c, fps, set}: {c: Clip; fps: number; set: Set}) {
  const [keep, setKeep] = useState(true);
  const [drag, setDrag] = useState<{i: number; pts: [number, number][]} | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const pts: [number, number][] = drag?.pts ?? c.ramp ?? [];
  const base = c.ramp ? MK.rampAverage(c.ramp, c.duration) : c.speed ?? 1;
  const xOf = (f: number) => (f / Math.max(1, c.duration)) * W;
  const tidy = (p: [number, number][]) => p.map(([f, r]) => [Math.round(f), +Math.min(8, Math.max(0.1, r)).toFixed(3)] as [number, number]).sort((a, b) => a[0] - b[0]).filter((q, i, all) => i === 0 || q[0] > all[i - 1][0]);
  // keep: the clip still plays the same stretch of source, so the cut around it does not move
  const commit = (p: [number, number][]) => {
    let next = tidy(p);
    if (next.length < 2) return;
    next[0] = [0, next[0][1]];
    if (keep) next = MK.normaliseRamp(next, c.duration, base);
    return set({ramp: next});
  };
  const at = (e: React.PointerEvent | React.MouseEvent): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    return [Math.max(0, Math.min(c.duration, ((e.clientX - r.left) / r.width) * c.duration)), Math.max(0.1, Math.min(8, rateOf(((e.clientY - r.top) / r.height) * H)))];
  };
  const move = (e: React.PointerEvent) => {
    if (!drag) return;
    const [f, rate] = at(e);
    const i = drag.i, last = drag.pts.length - 1;
    // the ends stay on the clip's edges; a middle point stays between its neighbours
    const frame = i === 0 ? 0 : i === last ? c.duration : Math.max(drag.pts[i - 1][0] + 1, Math.min(drag.pts[i + 1][0] - 1, Math.round(f)));
    setDrag({i, pts: drag.pts.map((p, j) => (j === i ? [frame, rate] : p))});
  };
  const drop = () => {
    if (drag) commit(drag.pts);
    setDrag(null);
  };
  const line = pts.map(([f, r]) => `${xOf(f).toFixed(1)},${yOf(r).toFixed(1)}`).join(' ');
  return (
    <div className="ramp">
      <div className="motion-head">
        <span>Speed ramp</span><span className="spacer" />
        <select value="" title="Change speed inside the clip" onChange={(e) => { const v = e.target.value; if (v === 'none') set({speed: c.speed ?? 1}); else if (v) commit(MK.presetRamp(v, c.duration)); }}>
          <option value="">{c.ramp ? 'Change…' : 'Add a ramp…'}</option>
          {Object.keys(MK.RAMP_PRESETS).map((id) => <option key={id} value={id}>{id.replace(/-/g, ' ')}</option>)}
          {c.ramp && <option value="none">Remove the ramp</option>}
        </select>
      </div>
      {c.ramp && (
        <>
          <svg ref={svg} className="ramp-graph" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" onPointerMove={move} onPointerUp={drop} onPointerLeave={drop}
            onDoubleClick={(e) => { const [f, r] = at(e); commit([...pts, [f, r]]); }}>
            {[0.25, 1, 4].map((r) => <line key={r} x1={0} x2={W} y1={yOf(r)} y2={yOf(r)} className={r === 1 ? 'ramp-one' : 'ramp-grid'} />)}
            <polygon points={`0,${H} ${line} ${W},${H}`} className="ramp-fill" />
            <polyline points={line} className="ramp-line" />
            {pts.map(([f, r], i) => (
              <circle key={i} cx={xOf(f)} cy={yOf(r)} r={5} className="ramp-dot"
                onPointerDown={(e) => { e.stopPropagation(); (e.target as Element).setPointerCapture?.(e.pointerId); setDrag({i, pts: pts.map((p) => [...p] as [number, number])}); }}
                onDoubleClick={(e) => { e.stopPropagation(); if (pts.length > 2 && i > 0 && i < pts.length - 1) commit(pts.filter((_, j) => j !== i)); }}>
                <title>{`${(f / fps).toFixed(2)}s · ${r.toFixed(2)}×`}</title>
              </circle>
            ))}
          </svg>
          <div className="ramp-foot">
            <span className="muted small">{drag ? `${(drag.pts[drag.i][0] / fps).toFixed(2)}s · ${drag.pts[drag.i][1].toFixed(2)}×` : `4× · 1× · ¼× · average ${(c.speed ?? 1).toFixed(2)}×`}</span><span className="spacer" />
            <label className="small" title="Scale the ramp so the clip still plays the same stretch of footage: the cut around it does not move"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep the cut</label>
          </div>
          <div className="motion-empty">Drag a point. Double-click the graph to add one, a point to remove it. Sound does not follow a ramp: use it on shots without speech.</div>
        </>
      )}
    </div>
  );
}
