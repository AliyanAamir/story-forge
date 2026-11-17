import React, {useState} from 'react';
import {Icon} from './Icon';
import {Clip, Project} from '../api';

type Props = {clip: Clip; project: Project; doOp: (name: string, args: object) => Promise<any>};

export function Inspector({clip: c, project, doOp}: Props) {
  const [collapsed, setCollapsed] = useState(false);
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
      <div className="panel-title" onClick={() => setCollapsed(!collapsed)} title="Collapse"><Icon name={collapsed ? 'chevronRight' : 'chevronLeft'} size={13} className={collapsed ? '' : 'rot-down'} /><span>{c.type === 'scene' ? 'Motion graphic' : c.type[0].toUpperCase() + c.type.slice(1)}</span><span className="spacer" /><span className="muted small">{c.name ?? c.id}</span></div>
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
          <select value={c.speed ?? 1} onChange={(e) => { const v = Number(e.target.value); set({speed: v, duration: Math.max(1, Math.round((c.duration * (c.speed ?? 1)) / v))}); }}>
            {[0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((v) => <option key={v} value={v}>{v}×</option>)}
          </select>
        </label>
      )}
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
      {num(visual ? 'In' : 'Fade in', (c.fadeIn ?? 0) / fps, (v) => set({fadeIn: Math.max(0, Math.round(v * fps))}), {step: 0.1, suffix: 's'})}
      {num(visual ? 'Out' : 'Fade out', (c.fadeOut ?? 0) / fps, (v) => set({fadeOut: Math.max(0, Math.round(v * fps))}), {step: 0.1, suffix: 's'})}
      {c.type === 'text' && (
        <>
          <label className="field col"><span>Text</span><textarea rows={2} value={c.text ?? ''} onChange={(e) => set({text: e.target.value})} /></label>
          {num('Size', c.fontSize ?? 64, (v) => set({fontSize: Math.max(8, v)}), {suffix: 'px'})}
          <label className="field"><span>Colour</span><input type="color" value={c.color ?? '#ffffff'} onChange={(e) => set({color: e.target.value})} /></label>
          <label className="field"><span>Box</span><input type="color" value={c.background && c.background !== 'transparent' ? c.background : '#000000'} onChange={(e) => set({background: e.target.value})} /><button className="icon" title="No box" onClick={() => set({background: 'transparent'})}><Icon name="x" size={14} /></button></label>
          <label className="field"><span>Position</span>
            <select value={c.align ?? 'bottom'} onChange={(e) => set({align: e.target.value as Clip['align']})}><option value="top">Top</option><option value="center">Center</option><option value="bottom">Bottom</option></select>
          </label>
        </>
      )}
      {c.type === 'scene' && c.brief && <div className="brief"><span className="muted small">Brief</span><p>{c.brief}</p><span className="muted tiny">Use Edit mode below to change this scene.</span></div>}
      </>}
    </div>
  );
}
