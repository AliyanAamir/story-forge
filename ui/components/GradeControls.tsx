// Hands-on colour and backdrop: the look of the whole video, one clip's own grade, and a matte backdrop behind
// the speaker. The grade names and limits are the app's own (template/kit/grade.js), the same the agents use.
import React from 'react';
import {Clip, Grade, Look, Project, call} from '../api';
// @ts-ignore plain script shared with the composition page
import '../../template/kit/grade.js';

const G = (globalThis as any).SF_GRADE;
const NAMES: string[] = Object.keys(G.PRESETS);
const SLIDERS: {id: keyof Grade; label: string; min: number; max: number; rest: number; title: string}[] = [
  {id: 'exposure', label: 'Exposure', min: -1, max: 1, rest: 0, title: 'Brighter or darker, in stops'},
  {id: 'temperature', label: 'Warmth', min: -1, max: 1, rest: 0, title: 'Cold to warm'},
  {id: 'tint', label: 'Tint', min: -1, max: 1, rest: 0, title: 'Green to magenta'},
  {id: 'contrast', label: 'Contrast', min: 0.6, max: 1.5, rest: 1, title: 'On top of the grade'},
  {id: 'saturation', label: 'Colour', min: 0, max: 1.8, rest: 1, title: 'How much colour, on top of the grade'},
  {id: 'fade', label: 'Fade', min: 0, max: 1, rest: 0, title: 'Lifts the blacks to a matte finish'},
];
const MATTES: [string, string][] = [['#0b0d14', 'Night canvas'], ['#e7e1d6', 'Paper'], ['#d8c7b0', 'Sand'], ['#c9744a', 'Clay'], ['#9aa88f', 'Sage'], ['#4b5a66', 'Slate'], ['#1d2b26', 'Deep green'], ['#4a1f24', 'Oxblood'], ['#15151a', 'Ink']];
const STYLES: [string, string][] = [['seamless', 'Paper sweep'], ['flat', 'Flat'], ['spot', 'Spotlight'], ['room', 'Tinted room'], ['grid', 'Glowing grid']];

function GradeFields({g, onChange, none}: {g: Grade; onChange: (patch: Partial<Look>) => void; none: string}) {
  return (
    <>
      <label className="field"><span>Grade</span>
        <select value={g.grade ?? 'none'} onChange={(e) => onChange({grade: e.target.value})}>
          {NAMES.map((n) => <option key={n} value={n}>{n === 'none' ? none : n.replace(/-/g, ' ')}</option>)}
        </select>
      </label>
      {SLIDERS.map((s) => (
        <label className="field" key={s.id} title={`${s.title}. Double-click to reset.`}><span>{s.label}</span>
          <input type="range" min={s.min} max={s.max} step={0.01} value={(g[s.id] as number) ?? s.rest} onChange={(e) => onChange({[s.id]: Number(e.target.value)})} onDoubleClick={() => onChange({[s.id]: s.rest})} />
        </label>
      ))}
      <label className="field" title="Split-toning: a colour pushed into the darks and one into the lights"><span>Split tone</span>
        <input type="color" title="Shadows" value={g.shadows ?? G.resolve(g).shadows ?? '#1f5d6b'} onChange={(e) => onChange({shadows: e.target.value, split: g.split ?? 0.3})} />
        <input type="color" title="Highlights" value={g.highlights ?? G.resolve(g).highlights ?? '#ffb36b'} onChange={(e) => onChange({highlights: e.target.value, split: g.split ?? 0.3})} />
        <input type="range" title="Amount" min={0} max={1} step={0.01} value={g.split ?? G.resolve(g).split ?? 0} onChange={(e) => onChange({split: Number(e.target.value)})} />
      </label>
    </>
  );
}

export function GradeControls({c, project, set, doOp}: {c: Clip; project: Project; set: (patch: Partial<Clip>) => Promise<any>; doOp: (op: string, args: any) => Promise<any>}) {
  const look = project.look ?? {};
  const twin = project.clips.find((x) => x.matteOf === c.id);
  const base = c.matteOf ? project.clips.find((x) => x.id === c.matteOf) : c;
  const setLook = (patch: Partial<Look>) => doOp('setLook', {look: patch});
  // a clip and its cut-out are one picture: they take the same grade
  const setGrade = (grade: Grade | null) => { set({grade}); if (twin) doOp('updateClip', {id: twin.id, patch: {grade}}); };
  const b = base?.backdrop;
  const setBackdrop = (patch: any) => base && doOp('updateClip', {id: base.id, patch: {backdrop: patch === null ? null : {...(b ?? {color: MATTES[0][0]}), ...patch}}});
  return (
    <div className="motion">
      {base?.type === 'video' && (
        <details open={!!b}>
          <summary className="motion-head"><span>Matte backdrop</span></summary>
          {!twin && !c.matteOf ? (
            <div className="motion-empty">Replaces the room with a clean studio surface. The speaker has to be cut out first.
              <button className="ghost small" style={{marginTop: 6}} onClick={() => call('clip:behind-text', {id: c.id})}>Cut out the speaker</button>
            </div>
          ) : (
            <>
              <div className="swatches">
                {MATTES.map(([hex, name]) => <button key={hex} title={name} className={b?.color === hex ? 'on' : ''} style={{background: hex}} onClick={() => setBackdrop({color: hex})} />)}
                <input type="color" title="Any colour" value={b?.color ?? '#e7e1d6'} onChange={(e) => setBackdrop({color: e.target.value})} />
              </div>
              {b && (
                <>
                  <label className="field"><span>Surface</span>
                    <select value={b.style ?? 'seamless'} onChange={(e) => setBackdrop({style: e.target.value})}>{STYLES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>
                  </label>
                  {b.style === 'grid' && <label className="field"><span>Lines</span><input type="color" value={b.line ?? '#5cf2ff'} onChange={(e) => setBackdrop({line: e.target.value})} /></label>}
                  <label className="field" title="The speaker's shadow on the surface"><span>Shadow</span>
                    <input type="range" min={0} max={1} step={0.01} value={b.shadow ?? 0.3} onChange={(e) => setBackdrop({shadow: Number(e.target.value)})} />
                  </label>
                  <div className="motion-foot"><span className="spacer" /><button className="ghost small" onClick={() => setBackdrop(null)}>Back to the room</button></div>
                </>
              )}
            </>
          )}
        </details>
      )}
      <details open={!!c.grade}>
        <summary className="motion-head"><span>This clip's grade</span></summary>
        <GradeFields g={c.grade ?? {}} none="Video look" onChange={(patch) => setGrade({...(c.grade ?? {}), ...patch} as Grade)} />
        {c.grade && <div className="motion-foot"><span className="spacer" /><button className="ghost small" onClick={() => setGrade(null)}>Use the video look</button></div>}
      </details>
      <details>
        <summary className="motion-head"><span>Video look (all footage)</span></summary>
        <GradeFields g={look} none="None" onChange={setLook} />
        <label className="field"><span>Grain</span><input type="range" min={0} max={1} step={0.01} value={look.grain ?? 0} onChange={(e) => setLook({grain: Number(e.target.value)})} /></label>
        <label className="field"><span>Vignette</span><input type="range" min={0} max={1} step={0.01} value={look.vignette ?? 0} onChange={(e) => setLook({vignette: Number(e.target.value)})} /></label>
        <label className="field" title="Cut-out speakers keep their real colour while the room takes the grade"><span>Speaker</span>
          <select value={look.subject ?? 'same'} onChange={(e) => setLook({subject: e.target.value as any})}><option value="same">Graded with the room</option><option value="natural">Kept natural</option></select>
        </label>
      </details>
    </div>
  );
}
