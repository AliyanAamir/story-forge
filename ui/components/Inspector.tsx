import React, {useEffect, useState} from 'react';
import {Icon} from './Icon';
import {SceneEditor} from './SceneEditor';
import {MotionControls} from './MotionControls';
import {GradeControls} from './GradeControls';
import {call, Clip, on, Project} from '../api';
import {linesOf, replaceLine} from '../captions';
// HyperFrames' WebGL shader transitions (core/timeline.mjs SHADER_TRANSITIONS)
const SHADER_NAMES = ['domain-warp', 'ridged-burn', 'whip-pan', 'sdf-iris', 'ripple-waves', 'gravitational-lens', 'cinematic-zoom', 'chromatic-split', 'glitch', 'swirl-vortex', 'thermal-distortion', 'flash-through-white', 'cross-warp-morph', 'light-leak'];

type Props = {clip: Clip; project: Project; doOp: (name: string, args: object) => Promise<any>; run?: <T>(p: Promise<T>) => Promise<T | undefined>};

// every font agents can use plus the user's own, grouped like the Space; loaded once per session
let fontCache: Promise<{groups: Record<string, string[]>; user: {name: string}[]}> | null = null;
function FontSelect({value, onChange, empty}: {value?: string; onChange: (v: string) => void; empty: string}) {
  const [data, setData] = useState<{groups: Record<string, string[]>; user: {name: string}[]} | null>(null);
  useEffect(() => void (fontCache ??= call('fonts:list')).then(setData, () => {}), []);
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value)}>
      <option value="">{empty}</option>
      {data?.user.length ? <optgroup label="Your fonts">{data.user.map((f) => <option key={f.name}>{f.name}</option>)}</optgroup> : null}
      {data && Object.entries(data.groups).map(([g, list]) => <optgroup key={g} label={g.replace(/ \(.*\)$/, '')}>{list.map((f) => <option key={f}>{f}</option>)}</optgroup>)}
    </select>
  );
}

// onDragHeader / onSwap: the header doubles as the panel's dock handle (drag it to the other side)
// scene: the motion graphic's layers and animation timing, inside this box (selection shared with the stage)
export function Inspector({clip: c, project, doOp, run, onDragHeader, onSwap, side = 'right', scene, getFrame, seek}: Props & {getFrame?: () => number; seek?: (f: number) => void; onDragHeader?: (e: React.PointerEvent) => void; onSwap?: () => void; side?: 'left' | 'right'; scene?: {url: string; sel: string | null; nonce: number; onSelect: (id: string | null) => void}}) {
  const [collapsed, setCollapsed] = useState(false);
  const [cutting, setCutting] = useState(false);
  // cut the subject out of an image clip: the cutout replaces the clip's picture (⌘Z brings the original back)
  const removeBg = async () => {
    if (!c.src || cutting) return;
    setCutting(true);
    const out = await (run ?? ((p) => p))(call<string[]>('media:cutout', {srcs: [c.src]}));
    setCutting(false);
    if (out?.[0]) await set({src: out[0]});
  };
  const set = (patch: Partial<Clip>) => doOp('updateClip', {id: c.id, patch});
  const fps = project.fps;
  const visual = c.type !== 'audio';
  const num = (label: string, value: number, onChange: (v: number) => void, opts: {min?: number; max?: number; step?: number; suffix?: string} = {}) => (
    <label className="field">
      <span>{label}</span>
      <input type="number" value={+value.toFixed(3)} min={opts.min} max={opts.max} step={opts.step ?? 1} onChange={(e) => e.target.value !== '' && onChange(Number(e.target.value))} />
      {opts.suffix && <em>{opts.suffix}</em>}
    </label>
  );
  const slider = (label: string, value: number, onChange: (v: number) => void, min: number, max: number, step: number) => (
    <label className="field">
      <span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <em>{Math.round(value * 100)}%</em>
    </label>
  );
  return (
    <div className={`inspector ${collapsed ? 'collapsed' : ''}`}>
      <div className={`panel-title ${onDragHeader ? 'draggable' : ''}`} onPointerDown={(e) => !(e.target as HTMLElement).closest('button, .chev') && onDragHeader?.(e)} title={onDragHeader ? 'Drag to dock it on the other side' : undefined}>
        {onDragHeader && <span className="grip"><Icon name="grip" size={13} /></span>}
        <span className="chev" onClick={() => setCollapsed(!collapsed)} title={collapsed ? 'Expand' : 'Collapse'}><Icon name={collapsed ? 'chevronRight' : 'chevronLeft'} size={13} className={collapsed ? '' : 'rot-down'} /></span>
        <span>{c.type === 'scene' ? 'Motion graphic' : c.type[0].toUpperCase() + c.type.slice(1)}</span><span className="spacer" /><span className="muted small">{c.name ?? c.id}</span>
        {onSwap && <button className="icon" title={`Move ${side === 'left' ? 'right' : 'left'}`} onClick={onSwap}><Icon name="swap" size={13} /></button>}
      </div>
      {!collapsed && <>
      <label className="field"><span>Name</span><input value={c.name ?? ''} onChange={(e) => set({name: e.target.value})} /></label>
      {num('Start', c.start / fps, (v) => set({start: Math.max(0, Math.round(v * fps))}), {step: 0.1, suffix: 's'})}
      {num('Length', c.duration / fps, (v) => set({duration: Math.max(1, Math.round(v * fps))}), {step: 0.1, suffix: 's'})}
      {visual && slider('Opacity', c.opacity ?? 1, (v) => set({opacity: v}), 0, 1, 0.01)}
      {visual && slider('Scale', c.scale ?? 1, (v) => set({scale: v}), 0.1, 3, 0.01)}
      {visual && num('X', c.x ?? 0, (v) => set({x: Math.round(v)}), {suffix: 'px'})}
      {visual && num('Y', c.y ?? 0, (v) => set({y: Math.round(v)}), {suffix: 'px'})}
      {(c.type === 'video' || c.type === 'audio') && slider('Volume', c.volume ?? 1, (v) => set({volume: v}), 0, 2, 0.01)}
      {(c.type === 'video' || c.type === 'audio') && (
        <label className="field"><span>Speed</span>
          {/* keep the same stretch of source: length scales inversely with speed */}
          <select value={c.ramp ? 'ramp' : c.speed ?? 1} onChange={(e) => { const v = Number(e.target.value); if (v) set({speed: v, duration: Math.max(1, Math.round((c.duration * (c.speed ?? 1)) / v))}); }}>
            {c.ramp && <option value="ramp">Ramp (average {(c.speed ?? 1).toFixed(2)}×)</option>}
            {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((v) => <option key={v} value={v}>{v}×</option>)}
          </select>
        </label>
      )}
      {c.type === 'image' && <div className="field"><span>Background</span><button className="ghost small" disabled={cutting} onClick={removeBg}>{cutting ? 'Removing…' : 'Remove background'}</button></div>}
      {(c.type === 'video' || c.type === 'image') && (
        <label className="field"><span>Fit</span>
          <select value={c.fit ?? 'contain'} onChange={(e) => set({fit: e.target.value as Clip['fit']})}><option value="contain">Whole frame</option><option value="cover">Fill (crop)</option></select>
        </label>
      )}
      {visual && (
        <label className="field"><span>Transition</span>
          <select value={c.transition ?? 'fade'} onChange={(e) => set({transition: e.target.value as Clip['transition'], fadeIn: c.fadeIn || Math.round(fps / 2), fadeOut: c.fadeOut || Math.round(fps / 2)})}>
            <option value="fade">Fade</option><option value="slide">Slide</option><option value="zoom">Zoom</option><option value="wipe">Wipe</option>
          </select>
        </label>
      )}
      {visual && c.type !== 'captions' && (
        <label className="field"><span>Transition in</span>
          <select value={c.transitionIn?.type ?? ''} title="A real transition from the clip right before this one, centred on the cut" onChange={(e) => set({transitionIn: e.target.value ? {type: e.target.value, frames: c.transitionIn?.frames ?? 10} : null})}>
            <option value="">Cut</option>
            {['melt', 'glide', 'glide-up', 'zoom-through', 'whip', 'whip-up', 'zoom', 'flash', 'glitch', 'blur', 'push', 'crossfade', 'light-leak', 'dip', 'slide', 'slide-up', 'panel'].map((t) => <option key={t} value={t}>{t}</option>)}
            <optgroup label="Shader (GPU)">
              {SHADER_NAMES.map((t) => <option key={t} value={`shader:${t}`}>{t.replace(/-/g, ' ')}</option>)}
            </optgroup>
          </select>
        </label>
      )}
      {c.transitionIn && num('Trans. length', c.transitionIn.frames / fps, (v) => set({transitionIn: {...c.transitionIn!, frames: Math.max(2, Math.min(60, Math.round(v * fps)))}}), {step: 0.05, suffix: 's'})}
      {(c.type === 'video' || c.type === 'image') && (
        <label className="field"><span>Camera</span>
          <select value={c.motion ?? 'none'} onChange={(e) => set({motion: e.target.value})}>
            {['none', 'push-in', 'pull-out', 'drift-left', 'drift-right', 'handheld', 'punch'].map((m) => <option key={m} value={m}>{m}</option>)}
          </select>
        </label>
      )}
      {visual && <MotionControls c={c} fps={fps} set={set} getFrame={getFrame} seek={seek} width={project.width} height={project.height} />}
      {(c.type === 'video' || c.type === 'image') && <GradeControls c={c} project={project} set={set} doOp={doOp} />}
      {c.type === 'audio' && c.role === 'music' && slider('Under voice', c.duck ?? 1, (v) => set({duck: v}), 0, 1, 0.01)}
      {num(visual ? 'In' : 'Fade in', (c.fadeIn ?? 0) / fps, (v) => set({fadeIn: Math.max(0, Math.round(v * fps))}), {step: 0.1, suffix: 's'})}
      {num(visual ? 'Out' : 'Fade out', (c.fadeOut ?? 0) / fps, (v) => set({fadeOut: Math.max(0, Math.round(v * fps))}), {step: 0.1, suffix: 's'})}
      {c.type === 'text' && (
        <>
          {slider('Glow', c.glow ?? 0, (v) => set({glow: v}), 0, 1, 0.01)}
          <label className="field" title="The words pull into focus like a lens, and soften out"><span>Focus in</span><input type="checkbox" checked={!!c.focus} onChange={(e) => set({focus: e.target.checked})} /></label>
          <label className="field col"><span>Text</span><textarea rows={2} value={c.text ?? ''} onChange={(e) => set({text: e.target.value})} /></label>
          <label className="field"><span>Font</span><FontSelect value={c.font} empty="Inter (default)" onChange={(v) => set({font: v})} /></label>
          {num('Size', c.fontSize ?? 64, (v) => set({fontSize: Math.max(8, v)}), {suffix: 'px'})}
          <label className="field"><span>Colour</span><input type="color" value={c.color ?? '#ffffff'} onChange={(e) => set({color: e.target.value})} /></label>
          <label className="field"><span>Box</span><input type="color" value={c.background && c.background !== 'transparent' ? c.background : '#000000'} onChange={(e) => set({background: e.target.value})} /><button className="icon" title="No box" onClick={() => set({background: 'transparent'})}><Icon name="x" size={14} /></button></label>
          <label className="field"><span>Position</span>
            <select value={c.align ?? 'bottom'} onChange={(e) => set({align: e.target.value as Clip['align']})}><option value="top">Top</option><option value="center">Center</option><option value="bottom">Bottom</option></select>
          </label>
        </>
      )}
      {c.type === 'captions' && (
        <>
          <label className="field"><span>Style</span>
            <select value={c.captionStyle ?? 'pop'} onChange={(e) => set({captionStyle: e.target.value})}>{['editorial', 'keyword', 'pop', 'karaoke', 'boxed', 'stack', 'minimal'].map((v) => <option key={v} value={v}>{v}</option>)}</select>
          </label>
          {slider('Height', c.captionY ?? 0.7, (v) => set({captionY: v}), 0.05, 0.95, 0.01)}
          <label className="field"><span>Font</span><FontSelect value={c.captionFont} empty="Theme font" onChange={(v) => set({captionFont: v})} /></label>
          {slider('Size', c.captionScale ?? 1, (v) => set({captionScale: v}), 0.3, 3, 0.01)}
          {slider('Glow', c.captionGlow ?? 0, (v) => set({captionGlow: v}), 0, 1, 0.01)}
          <label className="field" title="Each line pulls into focus like a lens"><span>Focus in</span><input type="checkbox" checked={!!c.captionFocus} onChange={(e) => set({captionFocus: e.target.checked})} /></label>
          <label className="field"><span>Words</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(c.captionColor ?? '') ? c.captionColor : '#ffffff'} onChange={(e) => set({captionColor: e.target.value})} /><button className="icon" title="Default" onClick={() => set({captionColor: ''})}><Icon name="x" size={14} /></button></label>
          <label className="field"><span>Highlight</span><input type="color" value={/^#[0-9a-f]{6}$/i.test(c.captionAccent ?? '') ? c.captionAccent : '#ffd43b'} onChange={(e) => set({captionAccent: e.target.value})} /><button className="icon" title="Theme colour" onClick={() => set({captionAccent: ''})}><Icon name="x" size={14} /></button></label>
          <label className="field"><span>Box</span><input type="checkbox" checked={!!c.captionBg && c.captionBg !== 'none'} onChange={(e) => set({captionBg: e.target.checked ? 'rgba(0,0,0,0.62)' : 'none'})} /></label>
          <label className="field"><span>Outline</span><input type="checkbox" checked={c.captionStroke !== false} onChange={(e) => set({captionStroke: e.target.checked})} /></label>
          <CaptionLines c={c} fps={fps} set={set} />
        </>
      )}
      {c.type === 'scene' && scene && c.scene && <SceneEditor url={scene.url} scene={c.scene} sel={scene.sel} nonce={scene.nonce} seconds={c.duration / project.fps} onSelect={scene.onSelect} />}
      {c.type === 'scene' && <SceneVars c={c} doOp={doOp} />}
      {c.type === 'scene' && <SceneText clipId={c.id} run={run} />}
      </>}
    </div>
  );
}

// Every caption line as an editable row; a line is saved when you leave it (one undo step per line).
function CaptionLines({c, fps, set}: {c: Clip; fps: number; set: (patch: Partial<Clip>) => Promise<any>}) {
  const words = c.words ?? [];
  const lines = linesOf(words, fps);
  const [q, setQ] = useState('');
  const shown = lines.map((l, i) => ({l, i})).filter(({l}) => !q || l.text.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="cap-lines">
      <div className="cap-head"><span className="muted small">{words.length} words · {lines.length} lines</span><input className="cap-search" placeholder="Find a word" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="cap-list">
        {shown.map(({l, i}) => (
          <label key={`${i}-${l.text}`} className="cap-line">
            <em>{((c.start + l.start) / fps).toFixed(1)}s</em>
            <input defaultValue={l.text} onBlur={(e) => e.target.value.trim() !== l.text && set({words: replaceLine(words, l, e.target.value)})} onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} />
          </label>
        ))}
      </div>
    </div>
  );
}

// The scene's own variables (HyperFrames: colours, copy, numbers the scene declares), set per clip: the same
// scene can be red in one place and blue in another. Values save on the clip (vars) and reach the scene as
// data-variable-values on its mount.
type SceneVar = {id: string; type: 'string' | 'number' | 'color' | 'boolean' | 'enum'; label?: string; default?: any; min?: number; max?: number; step?: number; options?: {value: string; label?: string}[]};
function SceneVars({c, doOp}: {c: Clip; doOp: Props['doOp']}) {
  const [vars, setVars] = useState<SceneVar[]>([]);
  useEffect(() => {
    let live = true;
    call<{variables: SceneVar[]}>('scene:vars', c.id).then((d) => live && setVars(d.variables), () => live && setVars([]));
    const off = on('scenes', () => call<{variables: SceneVar[]}>('scene:vars', c.id).then((d) => live && setVars(d.variables), () => {}));
    return () => (live = false, off());
  }, [c.id]);
  if (!vars.length) return null;
  const values = (c as any).vars ?? {};
  const set = (id: string, v: any) => {
    const next = {...values, [id]: v};
    if (v === undefined) delete next[id];
    doOp('updateClip', {id: c.id, patch: {vars: next}});
  };
  return (
    <div className="scene-vars">
      <div className="scene-text-head"><span className="muted small">Variables</span><span className="muted tiny">This clip only</span></div>
      {vars.map((v) => {
        const val = values[v.id] ?? v.default;
        const changed = v.id in values;
        return (
          <label key={v.id} className="field sv-field"><span title={v.id}>{v.label ?? v.id}</span>
            {v.type === 'color' ? <input type="color" value={String(val ?? '#ffffff').slice(0, 7)} onChange={(e) => set(v.id, e.target.value)} />
              : v.type === 'boolean' ? <input type="checkbox" checked={!!val} onChange={(e) => set(v.id, e.target.checked)} />
                : v.type === 'number' ? <input type="range" min={v.min ?? 0} max={v.max ?? 100} step={v.step ?? 1} value={Number(val ?? 0)} onChange={(e) => set(v.id, Number(e.target.value))} />
                  : v.type === 'enum' ? <select value={String(val ?? '')} onChange={(e) => set(v.id, e.target.value)}>{(v.options ?? []).map((o) => <option key={o.value} value={o.value}>{o.label ?? o.value}</option>)}</select>
                    : <input defaultValue={String(val ?? '')} key={String(val)} onBlur={(e) => e.target.value !== String(val ?? '') && set(v.id, e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()} />}
            {changed && <button className="icon" title="Back to the scene's default" onClick={(e) => (e.preventDefault(), set(v.id, undefined))}><Icon name="undo" size={11} /></button>}
          </label>
        );
      })}
    </div>
  );
}

// Every word a motion graphic shows, edited in place: the scene's code is rewritten at that one spot, no rebuild.
type SceneField = {id: string; value: string; label: string; kind: string; line: number};
function SceneText({clipId, run}: {clipId: string; run?: <T>(p: Promise<T>) => Promise<T | undefined>}) {
  const [data, setData] = useState<{scene: string; shared: number; fields: SceneField[]} | null>(null);
  const [error, setError] = useState('');
  const load = () => call<{scene: string; shared: number; fields: SceneField[]}>('scene:texts', clipId).then((d) => (setData(d), setError('')), (e) => (setData(null), setError(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''))));
  useEffect(() => {
    load();
    // a rebuilt or edited scene changes its fields
    return on('scenes', load);
  }, [clipId]);
  const save = async (f: SceneField, to: string) => {
    if (to === f.value || (f.kind === 'letters' && !to.trim())) return;
    const r = await (run ?? ((p) => p))(call<{scene: string; shared: number; fields: SceneField[]}>('scene:set-texts', {clipId, edits: [{id: f.id, from: f.value, to}]}));
    if (r) setData(r);
  };
  if (error) return <div className="scene-text"><span className="muted small">Text</span><p className="muted tiny">{error}</p></div>;
  if (!data) return null;
  return (
    <div className="scene-text">
      <div className="scene-text-head"><span className="muted small">Text</span>{data.shared > 1 && <span className="muted tiny">Used by {data.shared} clips: edits change all of them</span>}</div>
      {!data.fields.length && <p className="muted tiny">No editable words found in this scene. Ask the Editor to change its wording.</p>}
      {data.fields.map((f) => {
        const long = f.value.length > 36 || f.value.includes('\n');
        const common = {
          defaultValue: f.value,
          title: f.kind === 'letters' ? 'Spelt out letter by letter in the animation' : `Line ${f.line}`,
          onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => save(f, e.target.value),
          onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
            if (e.key === 'Enter' && !(long && e.shiftKey)) (e.preventDefault(), e.currentTarget.blur());
            if (e.key === 'Escape') ((e.currentTarget.value = f.value), e.currentTarget.blur());
          },
        };
        return (
          <label key={f.id} className="scene-text-row">
            <em>{f.label.replace(/_/g, ' ').toLowerCase()}</em>
            {long ? <textarea key={`${f.id}-${f.value}`} rows={2} {...common} /> : <input key={`${f.id}-${f.value}`} {...common} />}
          </label>
        );
      })}
    </div>
  );
}
