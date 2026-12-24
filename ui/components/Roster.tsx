import {memo} from 'react';
import {useEffect, useRef, useState} from 'react';
import {Agent, agentColor, call, modelLabel, Role, saveSettings, Settings} from '../api';
import {Avatar} from './Avatar';
import {Icon} from './Icon';

type Run = <T>(p: Promise<T>) => Promise<T | undefined>;
export type Member = {key: string; name: string; role: Role; color: string; desc: string; custom: boolean; invocable: boolean};

// Fixed colours so each built-in agent is recognisable everywhere.
export const BUILTINS: Member[] = [
  {key: 'orchestrator', name: 'Orchestrator', role: 'orchestrator', color: '#f783ac', desc: 'The top layer: divides your goal into tasks, gathers research and references, hands the reel to the Director and checks every task is done.', custom: false, invocable: true},
  {key: 'director', name: 'Director', role: 'director', color: '#ff6b6b', desc: 'In charge of the reel: decides the hook, flow, look and music, runs the Editor, Builders and music team, and signs off the cut. Alone, it plans a shot list.', custom: false, invocable: true},
  {key: 'builder', name: 'Builders', role: 'builder', color: '#fcc419', desc: 'Build each motion-graphic scene in parallel. Started by the Director or the Editor.', custom: false, invocable: false},
  {key: 'reviewer', name: 'Reviewer', role: 'reviewer', color: '#22b8cf', desc: 'Renders frames of new scenes, audits them and sends fixes back. Runs after a build.', custom: false, invocable: false},
  {key: 'editor', name: 'Editor', role: 'editor', color: '#4dabf7', desc: 'Edits the timeline: cuts, trims, layers, transitions, and can ask Builders for graphics.', custom: false, invocable: true},
  {key: 'scout', name: 'Scout', role: 'scout', color: '#51cf66', desc: 'Breaks a reel down frame by frame: the track, beat drops, every cut, transition and effect, and a recipe the team follows.', custom: false, invocable: true},
  {key: 'visual', name: 'Visual Director', role: 'visual', color: '#e599f7', desc: 'Owns the frames: watches the whole cut and decides where the impact frames, main-character aura, blank frames, smooth slides and 3D sparkle titles go, then applies and checks them.', custom: false, invocable: true},
  {key: 'slop', name: 'Slop Killer', role: 'slop', color: '#ff8787', desc: 'Checks every finished job against the anti-slop rulebook (free code checks first, then the frames) and fixes what it finds at once: buzzword copy, template chrome, glass and glow, transition and whoosh spam, effect overdose, tiny text, dead motion.', custom: false, invocable: true},
  {key: 'music', name: 'Music Researcher', role: 'music', color: '#ff922b', desc: 'Works out the soundtrack: trends, reference tracks, BPM, mood and where the drops land, then briefs the Soundtrack Finder.', custom: false, invocable: false},
  {key: 'soundtrack', name: 'Soundtrack Finder', role: 'soundtrack', color: '#20c997', desc: 'Finds a free, openly licensed track that matches the brief, lays it under the video ducked under speech and keeps the credit line.', custom: false, invocable: false},
  {key: 'specialist', name: 'Specialists', role: 'specialist', color: '#b197fc', desc: 'Created by the Orchestrator on the fly for whatever the job needs: Hook Finder, Instagram Researcher, Viral Video Inspector, Visual Analyser, Audio Generator, Product Integrator…', custom: false, invocable: false},
];

// Top-bar team: every agent is always visible; click one to see its persona, model and your rules, or call it into chat.
export const teamOf = (settings: Settings): Member[] => [
  ...BUILTINS,
  ...settings.customAgents.map((a) => ({key: `@${a.name}`, name: a.name, role: 'editor' as Role, color: agentColor(a.name), desc: a.instructions, custom: true, invocable: true})),
];

export const Roster = memo(function Roster({agents, run}: {agents: Agent[]; run: Run}) {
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
      <span className={`roster-count ${working ? 'on' : ''}`}>{working ? <><i />{working} working</> : 'Team'}</span>
      {open && <Card member={team.find((m) => m.key === open)!} busy={live(team.find((m) => m.key === open)!)} settings={settings} run={run} onClose={() => setOpen(null)} />}
    </div>
  );
});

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
  const initial = custom ? custom.instructions : settings.rules?.[m.role] ?? '';
  const dirty = text !== initial;
  const [showPersona, setShowPersona] = useState(false);
  const example = m.custom ? '' : m.role === 'orchestrator' ? 'Always finish with a 2-second logo end card and keep the whole video under 20 seconds.' : m.role === 'director' ? 'Keep videos under 15 seconds and always end on our logo.' : m.role === 'editor' ? 'Never delete footage; prefer ripple trims. Keep titles in the lower third.' : m.role === 'scout' ? 'Focus on typography and transitions; ignore colour grading.' : m.role === 'builder' ? 'Use our brand font weights: 800 for headlines, 500 for body.' : m.role === 'specialist' ? 'Research only Instagram and TikTok; cite every source link.' : 'Be strict about text legibility on mobile.';
  return (
    <div className={`agent-pop v2 ${inline ? 'inline' : ''}`} ref={ref} role="dialog" aria-label={m.name} style={{['--c' as any]: m.color}}>
      <div className="ap-head">
        <Avatar agent={{name: m.name, role: m.role, color: m.color, status: busy.length ? 'running' : 'done'}} size={56} />
        <div className="ap-title">
          <b>{m.custom ? `@${m.name}` : m.name}</b>
          <span>{m.custom ? 'Your agent · edits the timeline' : m.invocable ? `Call it with @${m.role}` : m.role === 'specialist' ? 'Made by the Orchestrator for one job' : 'Works inside Generate'}</span>
        </div>
        <button className="icon" title="Close (Esc)" onClick={onClose}><Icon name="x" size={15} /></button>
      </div>
      {!m.custom && <p className="ap-desc">{m.desc}</p>}
      {busy.length > 0 && <div className="pop-live"><i className="spin" /> {busy.map((a) => a.name).join(', ')}: {busy[0].log.filter((e) => e.type === 'text' || e.type === 'tool').slice(-1)[0]?.text ?? busy[0].log.slice(-1)[0]?.tool ?? 'starting…'}</div>}

      <section className="ap-sec">
        <h4>Model</h4>
        <div className="ap-models" role="radiogroup">
          {settings.available.map((x) => {
            const label = modelLabel(x);
            const note = label === 'Opus 5.5' ? 'Previous Opus' : /opus/i.test(label) ? 'Most capable' : /sonnet/i.test(label) ? 'Balanced' : /haiku/i.test(label) ? 'Fastest' : /fable/i.test(label) ? 'Frontier' : '';
            return (
              <button key={x} role="radio" aria-checked={model === x} className={model === x ? 'on' : ''} onClick={() => model !== x && setModel(x)}>
                <b>{label}</b>{note && <span>{note}</span>}
              </button>
            );
          })}
        </div>
      </section>

      <section className="ap-sec">
        <h4>{m.custom ? 'Instructions' : 'Your rules'}<span className="spacer" />{!m.custom && !text && <button className="ap-link" onClick={() => setText(example)}>Use an example</button>}</h4>
        <p className="ap-help">{m.custom ? 'What this agent does and how. It edits the timeline like the Editor and can ask Builders for motion graphics.' : 'Added on top of how this agent already works. Applies in every project.'}</p>
        <textarea rows={5} value={text} placeholder={example ? `e.g. ${example}` : ''} onChange={(e) => setText(e.target.value)} />
      </section>

      {!m.custom && persona && (
        <section className="ap-sec">
          <button className="ap-toggle" onClick={() => setShowPersona(!showPersona)}>
            <Icon name="chevronRight" size={13} className={showPersona ? 'open' : ''} /> How {m.name} works <span>built in, read only</span>
          </button>
          {showPersona && <div className="ap-persona">{persona}</div>}
        </section>
      )}

      <div className="ap-foot">
        {m.invocable && !inline && <button className="ghost small" onClick={ask}><Icon name="message" size={13} /> Ask in chat</button>}
        <span className="spacer" />
        <span className="ap-state">{saved ? <><Icon name="check" size={13} /> Saved</> : dirty ? 'Unsaved changes' : ''}</span>
        {dirty && <button className="ghost" onClick={() => setText(initial)}>Discard</button>}
        <button className="primary" disabled={!dirty} onClick={save}>Save</button>
      </div>
    </div>
  );
}
