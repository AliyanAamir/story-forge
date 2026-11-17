import {useEffect, useRef, useState} from 'react';
import {Agent, agentColor, call, modelLabel, Role, saveSettings, Settings} from '../api';
import {Avatar} from './Avatar';
import {Icon} from './Icon';

type Run = <T>(p: Promise<T>) => Promise<T | undefined>;
export type Member = {key: string; name: string; role: Role; color: string; desc: string; custom: boolean; invocable: boolean};

// Fixed colours so each built-in agent is recognisable everywhere.
export const BUILTINS: Member[] = [
  {key: 'orchestrator', name: 'Orchestrator', role: 'orchestrator', color: '#f783ac', desc: 'Owns your goal end to end: plans, builds, studies references and edits with the whole team, no approvals needed.', custom: false, invocable: true},
  {key: 'director', name: 'Director', role: 'director', color: '#ff6b6b', desc: 'Plans a video: turns your brief and styles into a shot list you approve.', custom: false, invocable: true},
  {key: 'builder', name: 'Builders', role: 'builder', color: '#fcc419', desc: 'Build each motion-graphic scene in parallel. Started by the Director or the Editor.', custom: false, invocable: false},
  {key: 'reviewer', name: 'Reviewer', role: 'reviewer', color: '#22b8cf', desc: 'Renders frames of new scenes, audits them and sends fixes back. Runs after a build.', custom: false, invocable: false},
  {key: 'editor', name: 'Editor', role: 'editor', color: '#4dabf7', desc: 'Edits the timeline: cuts, trims, layers, transitions, and can ask Builders for graphics.', custom: false, invocable: true},
  {key: 'scout', name: 'Scout', role: 'scout', color: '#51cf66', desc: 'Studies a reel or video and writes a reusable style direction to your Library.', custom: false, invocable: true},
  {key: 'specialist', name: 'Specialists', role: 'specialist', color: '#b197fc', desc: 'Created by the Orchestrator on the fly for whatever the job needs: Hook Finder, Instagram Researcher, Viral Video Inspector, Visual Analyser, Audio Generator, Product Integrator…', custom: false, invocable: false},
];

// Top-bar team: every agent is always visible; click one to see its persona, model and your rules, or call it into chat.
export const teamOf = (settings: Settings): Member[] => [
  ...BUILTINS,
  ...settings.customAgents.map((a) => ({key: `@${a.name}`, name: a.name, role: 'editor' as Role, color: agentColor(a.name), desc: a.instructions, custom: true, invocable: true})),
];

export function Roster({agents, run}: {agents: Agent[]; run: Run}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const load = () => call<Settings>('settings:get').then(setSettings, () => {});
    load();
    window.addEventListener('vs-settings', load);
    return () => window.removeEventListener('vs-settings', load);
  }, []);
  if (!settings) return null;
  const team = teamOf(settings);
  const live = (m: Member) => agents.filter((a) => a.status === 'running' && (m.custom ? a.name === m.name : a.role === m.role && (m.role !== 'editor' || a.name === 'Editor')));
  const working = agents.filter((a) => a.status === 'running').length;
  return (
    <div className="roster">
      {team.map((m) => {
        const busy = live(m);
        return (
          <button key={m.key} className={`roster-av ${busy.length ? 'busy' : ''} ${open === m.key ? 'open' : ''}`} title={`${m.custom ? '@' : ''}${m.name}${busy.length ? ' · working' : ''}`} onClick={() => setOpen(open === m.key ? null : m.key)}>
            <Avatar agent={{name: m.name, role: m.role, color: m.color, status: busy.length ? 'running' : 'done'}} size={26} />
            {busy.length > 1 && <span className="roster-n">{busy.length}</span>}
          </button>
        );
      })}
      {working > 0 && <span className="roster-count">{working} working</span>}
      {open && <Card member={team.find((m) => m.key === open)!} busy={live(team.find((m) => m.key === open)!)} settings={settings} run={run} onClose={() => setOpen(null)} />}
    </div>
  );
}

export function Card({member: m, busy, settings, run, onClose, inline = false}: {member: Member; busy: Agent[]; settings: Settings; run: Run; onClose: () => void; inline?: boolean}) {
  const ref = useRef<HTMLDivElement>(null);
  const custom = m.custom ? settings.customAgents.find((a) => a.name === m.name) : undefined;
  const [text, setText] = useState(custom ? custom.instructions : settings.rules?.[m.role] ?? '');
  const [persona, setPersona] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const away = (e: PointerEvent) => !inline && !ref.current?.contains(e.target as Node) && !(e.target as HTMLElement).closest('.roster-av') && onClose();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('pointerdown', away);
    window.addEventListener('keydown', esc);
    return () => (window.removeEventListener('pointerdown', away), window.removeEventListener('keydown', esc));
  }, [onClose]);
  useEffect(() => {
    if (!m.custom) call<Record<string, string>>('agents:personas').then((p) => setPersona(p[m.role]), () => {});
  }, [m.role, m.custom]);
  const model = custom ? custom.model : settings.models[m.role];
  const setModel = (v: string) => run<unknown>(custom ? call('agents:save', {...custom, model: v}).then(() => window.dispatchEvent(new Event('vs-settings'))) : saveSettings({models: {...settings.models, [m.role]: v}}));
  const save = async () => {
    const ok = custom ? await run(call('agents:save', {...custom, instructions: text})) : await run(call('agents:rules', m.role, text)).then(() => true);
    if (ok) (setSaved(true), window.dispatchEvent(new Event('vs-settings')), setTimeout(() => setSaved(false), 1500));
  };
  const ask = () => (window.dispatchEvent(new CustomEvent('vs-mention', {detail: m.custom ? m.name : m.role})), onClose());
  return (
    <div className={`agent-pop ${inline ? 'inline' : ''}`} ref={ref} role="dialog" aria-label={m.name}>
      <div className="row">
        <Avatar agent={{name: m.name, role: m.role, color: m.color, status: busy.length ? 'running' : 'done'}} size={52} />
        <div className="pop-head">
          <b>{m.custom ? `@${m.name}` : m.name}</b>
          <span className="muted small">{m.custom ? 'Your agent · edits the timeline' : m.invocable ? `@${m.role}` : m.role === 'specialist' ? 'Made by the Orchestrator' : 'Works inside Generate'}</span>
        </div>
        <span className="spacer" />
        <select value={model} onChange={(e) => setModel(e.target.value)} title="Model">{settings.available.map((x) => <option key={x} value={x}>{modelLabel(x)}</option>)}</select>
      </div>
      {!m.custom && <p className="pop-desc">{m.desc}</p>}
      {busy.length > 0 && <div className="pop-live"><i className="spin" /> {busy.map((a) => a.name).join(', ')}: {busy[0].log.filter((e) => e.type === 'text' || e.type === 'tool').slice(-1)[0]?.text ?? busy[0].log.slice(-1)[0]?.tool ?? 'starting…'}</div>}
      {!m.custom && persona && (
        <details className="pop-persona">
          <summary>Default persona</summary>
          <pre>{persona}</pre>
        </details>
      )}
      <label className="pop-label">{m.custom ? 'Instructions' : 'Your rules for this agent'}</label>
      <textarea rows={5} value={text} placeholder={m.custom ? '' : `e.g. ${m.role === 'orchestrator' ? 'Always finish with a 2-second logo end card and keep the whole video under 20 seconds.' : m.role === 'director' ? 'Keep videos under 15 seconds and always end on our logo.' : m.role === 'editor' ? 'Never delete footage; prefer ripple trims. Keep titles in the lower third.' : m.role === 'scout' ? 'Focus on typography and transitions; ignore colour grading.' : m.role === 'builder' ? 'Use our brand font weights: 800 for headlines, 500 for body.' : m.role === 'specialist' ? 'Research only Instagram and TikTok; cite every source link.' : 'Be strict about text legibility on mobile.'}`} onChange={(e) => setText(e.target.value)} />
      <div className="row">
        {m.invocable && !inline && <button className="ghost" onClick={ask}><Icon name="type" size={14} /> Ask in chat</button>}
        <span className="spacer" />
        {saved && <span className="muted small"><Icon name="check" size={13} /> Saved</span>}
        <button className="primary" onClick={save}>Save</button>
      </div>
    </div>
  );
}
