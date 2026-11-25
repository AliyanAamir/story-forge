import React, {useRef} from 'react';
import {modelLabel, Role} from '../api';
import {Avatar} from './Avatar';
import {Icon, IconName} from './Icon';
import type {Member} from './Roster';

// What each agent is, at a glance: a class badge, the abilities it can use and how its model trades speed for depth.
const CLASS: Record<Role, string> = {orchestrator: 'Producer', director: 'Reel lead', builder: 'Motion', reviewer: 'QA', editor: 'Editor', scout: 'Breakdown', specialist: 'On demand', music: 'Music', soundtrack: 'Music', visual: 'Frames', slop: 'QA'};
const ROLE_CAPS: Record<Role, string[]> = {
  orchestrator: ['timeline', 'vision', 'audio', 'motion', 'product', 'research', 'generate'],
  director: ['vision', 'motion', 'generate'],
  builder: ['motion'],
  reviewer: ['vision'],
  editor: ['timeline', 'vision', 'audio', 'motion', 'product', 'generate'],
  scout: ['vision', 'research'],
  music: ['vision', 'research'],
  soundtrack: ['audio', 'timeline'],
  visual: ['vision', 'timeline', 'product'],
  slop: ['vision', 'timeline', 'motion'],
  specialist: ['timeline', 'vision', 'audio', 'motion', 'product', 'research'],
};
export const CAP_META: Record<string, {icon: IconName; label: string}> = {
  timeline: {icon: 'scissors', label: 'Edits the timeline'},
  vision: {icon: 'eye', label: 'Watches footage and hears speech'},
  audio: {icon: 'volume', label: 'Voice-over and sound'},
  motion: {icon: 'shapes', label: 'Motion graphics'},
  product: {icon: 'image', label: 'Cutouts'},
  research: {icon: 'search', label: 'Web research'},
  generate: {icon: 'sparkles', label: 'AI generation (Higgsfield)'},
};
// speed / depth out of 5, from the model it runs on
const meters = (model?: string) => {
  const m = model ?? '';
  if (m.includes('haiku')) return {speed: 5, depth: 2};
  if (m.includes('sonnet')) return {speed: 4, depth: 3};
  if (m.includes('opus')) return {speed: 3, depth: 5};
  if (m.includes('fable')) return {speed: 2, depth: 5};
  return {speed: 3, depth: 3};
};

function Meter({label, value, color}: {label: string; value: number; color: string}) {
  return (
    <span className="cc-meter" title={`${label} ${value}/5`}>
      <em>{label}</em>
      <span>{[1, 2, 3, 4, 5].map((i) => <i key={i} className={i <= value ? 'on' : ''} style={i <= value ? {background: color} : undefined} />)}</span>
    </span>
  );
}

// A character card: the agent standing on a lit stage, with its class, abilities and model.
export function CrewCard({member: m, model, capabilities, rules, working, onOpen, onEdit}: {member: Member; model?: string; capabilities?: string[]; rules?: boolean; working?: number; onOpen: () => void; onEdit?: () => void}) {
  const ref = useRef<HTMLDivElement>(null);
  const caps = m.custom ? capabilities ?? ROLE_CAPS.editor : ROLE_CAPS[m.role];
  const {speed, depth} = meters(model);
  return (
    <div
      ref={ref}
      role="button"
      tabIndex={0}
      className={`cc ${m.custom ? 'custom' : ''} ${working ? 'working' : ''}`}
      style={{['--c' as any]: m.color}}
      onClick={onOpen}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onOpen())}
      title={m.custom ? 'Click to change its model or instructions' : 'Click to change its model or add your rules'}
    >
      <div className="cc-stage">
        <span className="cc-aura" />
        <span className="cc-class">{m.custom ? 'Custom' : CLASS[m.role]}</span>
        {model && <span className="cc-model">{modelLabel(model)}</span>}
        <div className="cc-figure"><Avatar agent={{name: m.name, role: m.role, color: m.color, status: working ? 'running' : 'done'}} size={108} /></div>
        {!!working && <span className="cc-live"><i />{working > 1 ? `${working} working` : 'Working'}</span>}
      </div>
      <div className="cc-body">
        <div className="cc-name">
          <b>{m.custom ? `@${m.name}` : m.name}</b>
          <span className="cc-handle">{m.custom ? 'your agent' : m.invocable ? `@${m.role}` : m.role === 'specialist' ? 'made on the fly' : m.role === 'music' || m.role === 'soundtrack' ? 'works for the Director' : 'works inside Generate'}</span>
        </div>
        <p>{m.desc}</p>
        <div className="cc-stats">
          <span className="cc-caps">
            {Object.keys(CAP_META).map((c) => (
              <span key={c} className={`cc-cap ${caps.includes(c) ? 'on' : ''}`} title={`${CAP_META[c].label}${caps.includes(c) ? '' : ' (not this agent)'}`}><Icon name={CAP_META[c].icon} size={12} /></span>
            ))}
          </span>
          <span className="cc-meters">
            <Meter label="Speed" value={speed} color={m.color} />
            <Meter label="Depth" value={depth} color={m.color} />
          </span>
        </div>
        <div className="cc-foot">
          {rules ? <span className="pill rules"><Icon name="check" size={11} /> Your rules</span> : <span className="cc-hint">{m.custom ? 'Rules & model' : 'Add your rules'}</span>}
          <span className="spacer" />
          {onEdit && <button className="ghost small" onClick={(e) => (e.stopPropagation(), onEdit())}><Icon name="sliders" size={12} /> Edit</button>}
        </div>
      </div>
    </div>
  );
}

export function NewAgentCard({onClick}: {onClick: () => void}) {
  return (
    <button className="cc cc-new" onClick={onClick}>
      <div className="cc-stage">
        <span className="cc-floor" />
        <div className="cc-figure cc-ghost"><Icon name="plus" size={28} /></div>
      </div>
      <div className="cc-body">
        <div className="cc-name"><b>New agent</b><span className="cc-handle">@yourname</span></div>
        <p>A specialist with its own brief and abilities: captions, colour, pacing, a picky reviewer, brand rules…</p>
      </div>
    </button>
  );
}
