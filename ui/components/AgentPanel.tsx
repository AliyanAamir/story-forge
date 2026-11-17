import React, {useEffect, useRef, useState} from 'react';
import {Icon} from './Icon';
import {Avatar} from './Avatar';
import {Agent, agentColor, call, on, Clip, Direction, LibraryItem, linksIn, modelLabel, Plan, platformOf, Project, projectDuration, Role, ROLE_NAME, saveSettings, Settings} from '../api';

type Props = {
  agents: Agent[]; project: Project; selection: Clip[]; directions: Direction[]; setDirections: (d: Direction[]) => void; frame: number;
  run: <T>(p: Promise<T>) => Promise<T | undefined>; toast: (t: string, k?: 'error' | 'info') => void; onFinished: () => void;
  focus: number; onCollapse: () => void; autoBrief?: {text: string; n: number} | null; previewUrl: string;
};

const ROLE_LABEL: Record<Agent['role'], string> = {orchestrator: 'Runs the whole team', director: 'Plans the shots', builder: 'Builds a scene', reviewer: 'Audits the result', editor: 'Edits the timeline', scout: 'Studies a reference video', specialist: 'Specialist'};

// Built-in @mentions; user-made agents are listed after these.
const BUILTIN = [
  {name: 'orchestrator', role: 'orchestrator' as Role, desc: 'Give it a goal; it runs the whole team itself'},
  {name: 'director', role: 'director' as Role, desc: 'Plans a new video from your brief'},
  {name: 'editor', role: 'editor' as Role, desc: 'Cuts, trims and layers the timeline'},
  {name: 'scout', role: 'scout' as Role, desc: 'Turns a reel or video into a style direction'},
];
type Mention = {name: string; desc: string; model: string; custom: boolean};
type Pickable = {kind: 'style'; item: LibraryItem} | {kind: 'link'; url: string; platform: string} | {kind: 'asset'; src: string; type: string};

export function AgentPanel({agents, project, selection, directions, setDirections, frame, run, toast, onFinished, focus, onCollapse, autoBrief, previewUrl}: Props) {
  const input = useRef<HTMLTextAreaElement>(null);
  const [mode, setMode] = useState<'orchestrate' | 'generate' | 'edit'>('generate');
  const [text, setText] = useState('');
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [placeAt, setPlaceAt] = useState<'end' | 'playhead'>('end');
  const running = agents.some((a) => a.status === 'running');
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    const load = () => call<Settings>('settings:get').then(setSettings, () => {});
    load();
    window.addEventListener('vs-settings', load);
    return () => window.removeEventListener('vs-settings', load);
  }, []);
  // a retried Director delivers its plan as an event
  useEffect(() => on('plan', (p: Plan) => p && setPlan(p)), []);
  const [caret, setCaret] = useState(0);
  const [pick, setPick] = useState(0);
  const [creating, setCreating] = useState<string | null>(null);
  // styles and saved links from the Space, offered in the @ menu next to agents
  const [library, setLibrary] = useState<LibraryItem[]>([]);
  const [saved, setSaved] = useState<{url: string; platform: string}[]>([]);
  useEffect(() => {
    const load = () => {
      call<LibraryItem[]>('library:get').then((l) => setLibrary(l.filter((i) => i.kind === 'prompt' && i.prompt)), () => {});
      call<{url: string; platform: string}[]>('space:links').then(setSaved, () => {});
    };
    load();
    window.addEventListener('vs-library', load);
    return () => window.removeEventListener('vs-library', load);
  }, []);
  const mentions: Mention[] = settings ? [
    ...BUILTIN.map((b) => ({name: b.name, desc: b.desc, model: settings.models[b.role], custom: false})),
    ...settings.customAgents.map((a) => ({name: a.name, desc: a.instructions.split('\n')[0], model: a.model, custom: true})),
  ] : [];
  // the @word being typed right before the caret, if any
  const frag = text.slice(0, caret).match(/(^|\s)@([\w.-]*)$/)?.[2];
  // imported media can be tagged as @file-name.ext and is handed to the agents
  const assetName = (src: string) => src.split('/').pop()!;
  const media = project.media;
  const taggedAssets = media.filter((m) => new RegExp(`(^|\\s)@${assetName(m.src).replace(/[.]/g, '\\.')}(?=\\s|$)`).test(text)).map((m) => m.src);
  const options = frag === undefined ? [] : mentions.filter((m) => m.name.toLowerCase().startsWith(frag.toLowerCase()));
  // after agents: my styles first, then presets and synced prompts, then saved links (max 8 shown)
  const extras: Pickable[] = frag === undefined ? [] : [
    ...media.filter((m) => !taggedAssets.includes(m.src) && (!frag || assetName(m.src).toLowerCase().includes(frag.toLowerCase()))).slice(0, 6).map((m) => ({kind: 'asset' as const, src: m.src, type: m.type})),
    ...library
      .filter((i) => !directions.some((d) => d.title === i.title) && (!frag || i.title.toLowerCase().includes(frag.toLowerCase())))
      .sort((a, b) => (a.source === 'reference' ? -1 : 0) - (b.source === 'reference' ? -1 : 0))
      .slice(0, 6)
      .map((item) => ({kind: 'style' as const, item})),
    ...saved.filter((l) => !text.includes(l.url) && (!frag || `${l.platform} ${l.url}`.toLowerCase().includes(frag.toLowerCase()))).slice(0, 3).map((l) => ({kind: 'link' as const, ...l})),
  ];
  const menuSize = options.length + extras.length + 1;
  const target = mentions.find((m) => new RegExp(`(^|\\s)@${m.name}(\\s|$)`, 'i').test(text));
  const links = linksIn(text);
  const hl = useRef<HTMLDivElement>(null);
  // the prompt text with known @agents wrapped in their colour; drawn under the transparent textarea
  const known = new Set(mentions.map((m) => m.name.toLowerCase()));
  const assetSet = new Set(media.map((m) => assetName(m.src)));
  const painted = text.split(/(@[\w.-]*[\w-])/).map((part, i) =>
    part.startsWith('@') && known.has(part.slice(1).toLowerCase())
      ? <mark key={i} className="tag-agent" style={{['--c' as any]: agentColor(part.slice(1))}}>{part}</mark>
      : part.startsWith('@') && assetSet.has(part.slice(1))
        ? <mark key={i} className="tag-asset">{part}</mark>
        : <React.Fragment key={i}>{part}</React.Fragment>,
  );

  // a style becomes an attached direction; a saved link is dropped into the text as a link chip
  const attach = (x: Pickable) => {
    const before = text.slice(0, caret).replace(/@[\w.-]*$/, x.kind === 'link' ? `${x.url} ` : x.kind === 'asset' ? `@${assetName(x.src)} ` : '');
    if (x.kind === 'style') setDirections([...directions, {title: x.item.title, prompt: x.item.prompt ?? ''}]);
    setText(before + text.slice(caret));
    setPick(0);
    requestAnimationFrame(() => (input.current?.focus(), input.current?.setSelectionRange(before.length, before.length), setCaret(before.length)));
  };

  const complete = (name: string) => {
    const before = text.slice(0, caret).replace(/@[\w.-]*$/, `@${name} `);
    setText(before + text.slice(caret));
    setPick(0);
    requestAnimationFrame(() => (input.current?.focus(), input.current?.setSelectionRange(before.length, before.length), setCaret(before.length)));
  };

  // upload one or more files into the bin and tag them in the prompt
  const attachAsset = async () => {
    const r = await run(call<{media: string[]}>('media:pick', {place: false}));
    if (!r?.media?.length) return;
    const tags = r.media.map((src) => `@${assetName(src)}`).join(' ');
    setText((t) => `${t.trimEnd()}${t.trim() ? ' ' : ''}${tags} `);
    requestAnimationFrame(() => input.current?.focus());
  };

  // Scout: study a link or a picked file, save the direction to the Library and attach it to this prompt
  const inspire = async (opts: {url?: string; pick?: boolean}, note?: string) => {
    setBusy('Scout is studying the reference…');
    const ref = await run(call<LibraryItem | null>('agent:inspire', {...opts, note}));
    setBusy(null);
    if (!ref) return;
    setDirections([...directions.filter((d) => d.title !== ref.title), {title: ref.title, prompt: ref.prompt ?? ''}]);
    toast(`Saved "${ref.title}" to your Library and attached it to this prompt`, 'info');
    window.dispatchEvent(new Event('vs-library'));
  };

  // footage on the timeline or a clip selection means the user is editing, not generating from scratch
  useEffect(() => {
    if (selection.length) setMode('edit');
  }, [selection.length]);

  // a brief typed on the launcher is planned as soon as the project opens
  useEffect(() => {
    if (!autoBrief) return;
    setMode('generate');
    setText(autoBrief.text);
    submit(autoBrief.text);
  }, [autoBrief?.n]);

  // the roster's "Ask in chat" puts @name at the start of the prompt
  useEffect(() => {
    const onMention = (e: Event) => {
      const name = (e as CustomEvent<string>).detail;
      setText((t) => {
        const next = `@${name} ${t.replace(/^@[\w-]+\s*/, '')}`;
        requestAnimationFrame(() => (input.current?.focus(), input.current?.setSelectionRange(next.length, next.length), setCaret(next.length)));
        return next;
      });
    };
    window.addEventListener('vs-mention', onMention);
    return () => window.removeEventListener('vs-mention', onMention);
  }, []);

  // "Ask an agent" from a clip's context menu lands here
  useEffect(() => {
    if (!focus) return;
    setMode('edit');
    input.current?.focus();
  }, [focus]);

  const submit = async (override?: string) => {
    const raw = (override ?? text).trim();
    if (!raw) return;
    const who = override === undefined ? target : undefined;
    const brief = who ? raw.replace(new RegExp(`(^|\\s)@${who.name}(?=\\s|$)`, 'i'), ' ').trim() : raw;
    if (who?.name === 'orchestrator' || (override === undefined && !who && mode === 'orchestrate')) {
      setBusy('Orchestrator is running the team…');
      setText('');
      await run(call('agent:orchestrate', {goal: brief, directions, assets: taggedAssets}));
      setBusy(null);
      toast('The Orchestrator finished. Every step is saved to history.', 'info');
      return onFinished();
    }
    if (who?.name === 'scout') {
      const url = linksIn(brief)[0];
      if (!url) return toast('Paste a reel or video link for @scout, or use the attach button', 'info');
      setText('');
      return inspire({url}, brief.replace(url, '').trim() || undefined);
    }
    if (who?.custom || who?.name === 'editor') {
      setBusy(`${who.custom ? who.name : 'Editor'} is working…`);
      setText('');
      await run(call('agent:edit', {instruction: brief, selection: selection.map((c) => c.id), directions, assets: taggedAssets, agent: who.custom ? who.name : undefined}));
      setBusy(null);
      return onFinished();
    }
    if (override !== undefined || who?.name === 'director' || mode === 'generate') {
      setBusy('Director is planning…');
      const p = await run(call<Plan>('agent:plan', {brief, directions, assets: taggedAssets}));
      setBusy(null);
      if (p) setPlan(p);
    } else {
      setBusy('Editor is working…');
      setText('');
      await run(call('agent:edit', {instruction: brief, selection: selection.map((c) => c.id), directions, assets: taggedAssets}));
      setBusy(null);
      onFinished();
    }
  };

  const build = async () => {
    if (!plan) return;
    const p = plan;
    setPlan(null);
    setText('');
    setBusy(`Building ${p.shots.length} scenes…`);
    await run(call('agent:build', {plan: p, at: placeAt === 'playhead' ? frame : undefined}));
    setBusy(null);
    toast(`"${p.title}" is built and saved to history`, 'info');
    onFinished();
  };

  const patchShot = (i: number, patch: Partial<Plan['shots'][number]>) => setPlan((p) => p && {...p, shots: p.shots.map((s, j) => (j === i ? {...s, ...patch} : s))});

  return (
    <div className="agent-panel">
      <div className="panel-title">
        <span>Agents</span>
        <span className="spacer" />
        {running && <button className="ghost danger small" onClick={() => call('agent:stop')}><Icon name="stop" size={13} /> Stop all</button>}
        {agents.some((a) => a.status !== 'running') && <button className="ghost small" onClick={() => call('agents:clear')}>Clear</button>}
        <button className="icon" title="Collapse" onClick={onCollapse}><Icon name="panelRight" size={14} /></button>
      </div>

      <div className="feed">
        {!agents.length && !plan && (
          <div className="feed-empty">
            <p><b>Generate</b>: the Director plans a shot list, Builders make each scene in parallel, and the Reviewer checks the frames and sends fixes back.</p>
            <p><b>Edit</b>: the Editor cuts, trims, moves and layers clips on the timeline, and can call Builders for new motion graphics.</p>
            <p>Click an agent in the top bar to change its model or add your own rules. Type @ to call one.</p>
          </div>
        )}

        {plan && (
          <div className="plan-card">
            <div className="row"><input className="plan-title" value={plan.title} onChange={(e) => setPlan({...plan, title: e.target.value})} /></div>
            <label className="muted small">Style (every Builder gets this)</label>
            <textarea rows={4} value={plan.style} onChange={(e) => setPlan({...plan, style: e.target.value})} />
            <label className="muted small">{plan.shots.length} shots · {(plan.shots.reduce((n, s) => n + s.durationInFrames, 0) / project.fps).toFixed(1)}s</label>
            {plan.shots.map((s, i) => (
              <div key={i} className="shot">
                <div className="row">
                  <span className="shot-n">{i + 1}</span>
                  <input value={s.name} onChange={(e) => patchShot(i, {name: e.target.value.replace(/[^A-Za-z0-9]/g, '')})} />
                  <input type="number" className="secs" min={0.5} step={0.5} value={+(s.durationInFrames / project.fps).toFixed(2)} onChange={(e) => patchShot(i, {durationInFrames: Math.max(15, Math.round(Number(e.target.value) * project.fps))})} />
                  <span className="muted small">s</span>
                  <button className="icon" title="Remove shot" onClick={() => setPlan({...plan, shots: plan.shots.filter((_, j) => j !== i)})}><Icon name="x" size={14} /></button>
                </div>
                <textarea rows={3} value={s.brief} onChange={(e) => patchShot(i, {brief: e.target.value})} />
              </div>
            ))}
            <div className="row">
              <select value={placeAt} onChange={(e) => setPlaceAt(e.target.value as any)}>
                <option value="end">Add after {(projectDuration(project) / project.fps).toFixed(1)}s (end)</option>
                <option value="playhead">Add at playhead ({(frame / project.fps).toFixed(1)}s)</option>
              </select>
              <span className="spacer" />
              <button className="ghost" onClick={() => setPlan(null)}>Discard</button>
              <button className="primary" disabled={!plan.shots.length || running} onClick={build}>Build {plan.shots.length} scenes</button>
            </div>
          </div>
        )}

        {agents.map((a) => <AgentCard key={a.id} a={a} onRetry={async () => (await run(call('agent:retry', a.id)), onFinished())} />)}
      </div>

      <div className="composer">
        <div className="mode">
          <button className={mode === 'orchestrate' ? 'on' : ''} onClick={() => setMode('orchestrate')} title="Write the goal; the Orchestrator runs the whole team, no approvals"><Icon name="layers" size={14} /> Orchestrate</button>
          <button className={mode === 'generate' ? 'on' : ''} onClick={() => setMode('generate')}><Icon name="sparkles" size={14} /> Generate</button>
          <button className={mode === 'edit' ? 'on' : ''} onClick={() => setMode('edit')}><Icon name="scissors" size={14} /> Edit</button>
        </div>
        {(directions.length > 0 || selection.length > 0 || links.length > 0) && (
          <div className="chips">
            {selection.map((c) => <span key={c.id} className="chip clip-chip"><Icon name="clip" size={12} /> {c.name ?? c.scene ?? c.type}</span>)}
            {directions.map((d) => (
              <span key={d.title} className="chip ref-chip" title="Style reference, blended into the brief"><Icon name="layers" size={12} /> {d.title}<button onClick={() => setDirections(directions.filter((x) => x !== d))}><Icon name="x" size={11} /></button></span>
            ))}
            {links.map((u) => (
              <span key={u} className="chip link-chip" title={u}>
                <span className={`plat plat-${platformOf(u).toLowerCase()}`}>{platformOf(u)}</span>
                <span className="link-path">{u.replace(/^https?:\/\/(www\.)?/, '').slice(0, 34)}</span>
                <button title="Study this video with Scout" disabled={!!busy} onClick={() => (setText(text.replace(u, '').trim()), inspire({url: u}))}><Icon name="sparkles" size={11} /> Inspire</button>
              </span>
            ))}
          </div>
        )}
        <div className="input-wrap">
          {frag !== undefined && settings && (
            <div className="mention-menu" role="listbox">
              {options.map((m, i) => (
                <div key={m.name} role="option" aria-selected={i === pick} className={`mention ${i === pick ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), complete(m.name))} onMouseEnter={() => setPick(i)}>
                  <b style={{color: agentColor(m.name)}}>@{m.name}</b><span className="ellipsis">{m.desc}</span><em>{modelLabel(m.model)}</em>
                </div>
              ))}
              {extras.length > 0 && <div className="mention-sep">Assets, styles and references</div>}
              {extras.map((x, j) => {
                const i = options.length + j;
                if (x.kind === 'asset') return (
                  <div key={x.src} className={`mention ${i === pick ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), attach(x))} onMouseEnter={() => setPick(i)}>
                    {x.type === 'audio' ? <span className="asset-thumb"><Icon name="music" size={12} /></span> : <img className="asset-thumb" src={x.type === 'image' ? `${previewUrl}${x.src}` : `${previewUrl}.cache/thumbs/${assetName(x.src)}.jpg`} alt="" />}
                    <span className="ellipsis grow asset-name">@{assetName(x.src)}</span><em>Asset · {x.type}</em>
                  </div>
                );
                return x.kind === 'style' ? (
                  <div key={x.item.id} className={`mention ${i === pick ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), attach(x))} onMouseEnter={() => setPick(i)}>
                    <span className="ref-ico"><Icon name="layers" size={13} /></span><span className="ellipsis grow">{x.item.title}</span><em>{x.item.source === 'reference' ? 'My style' : x.item.source === 'preset' ? 'Preset' : 'prompt-motion'}</em>
                  </div>
                ) : (
                  <div key={x.url} className={`mention ${i === pick ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), attach(x))} onMouseEnter={() => setPick(i)}>
                    <span className={`plat plat-${x.platform.toLowerCase()}`}>{x.platform}</span><span className="ellipsis grow">{x.url.replace(/^https?:\/\/(www\.)?/, '')}</span><em>Saved link</em>
                  </div>
                );
              })}
              <div className={`mention create ${pick === menuSize - 1 ? 'on' : ''}`} onMouseDown={(e) => (e.preventDefault(), setCreating(frag ?? ''))} onMouseEnter={() => setPick(menuSize - 1)}>
                <Icon name="plus" size={13} /> Create agent{frag ? ` @${frag}` : ''}…
              </div>
            </div>
          )}
          <div className="hl" ref={hl} aria-hidden>{painted}{'\n'}</div>
          <textarea
            className="hl-input"
            onScroll={(e) => hl.current && (hl.current.scrollTop = e.currentTarget.scrollTop)}
            ref={input}
            rows={4}
            value={text}
            placeholder={mode === 'orchestrate' ? 'Describe the goal. The Orchestrator plans, builds and edits with the whole team until it is done. Type @ to tag assets or styles.' : mode === 'generate' ? 'Describe the video, or type @ to pick an agent. Paste a reel link and @scout turns it into a style.' : selection.length ? 'What should change in the selected clips? Type @ for agents.' : 'e.g. cut the first 2 seconds, add a title over the intro. Type @ for agents.'}
            onChange={(e) => (setText(e.target.value), setCaret(e.target.selectionStart), setPick(0))}
            onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
            onKeyDown={(e) => {
              if (frag !== undefined) {
                const n = menuSize;
                if (e.key === 'ArrowDown') return (e.preventDefault(), setPick((pick + 1) % n));
                if (e.key === 'ArrowUp') return (e.preventDefault(), setPick((pick - 1 + n) % n));
                if (e.key === 'Enter' || e.key === 'Tab') return (e.preventDefault(), pick < options.length ? complete(options[pick].name) : pick < options.length + extras.length ? attach(extras[pick - options.length]) : setCreating(frag));
                if (e.key === 'Escape') return (e.preventDefault(), setCaret(0));
              }
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit();
            }}
          />
        </div>
        <div className="row">
          <button className="icon" title="Upload an asset and tag it in the prompt" disabled={!!busy} onClick={attachAsset}><Icon name="upload" /></button>
          <button className="icon" title="Study a reference video file with Scout" disabled={!!busy} onClick={() => inspire({pick: true}, text.trim() || undefined)}><Icon name="film" /></button>
          <span className="muted small ellipsis">{busy ?? (target ? `To @${target.name}` : mode === 'orchestrate' ? 'Runs everything itself, no approvals' : mode === 'generate' ? 'Plan first, then build' : 'Edits apply live and can be undone')}</span>
          <span className="spacer" />
          <button className="primary" disabled={!text.trim() || !!busy} onClick={() => submit()}>{target?.name === 'scout' ? 'Study' : target?.name === 'orchestrator' || (!target && mode === 'orchestrate') ? 'Go' : target && target.name !== 'director' ? 'Run' : mode === 'generate' && !target?.custom ? 'Plan' : 'Run'} <kbd>⌘↵</kbd></button>
        </div>
      </div>
      {creating !== null && settings && (
        <AgentForm
          initial={creating}
          models={settings.available}
          defaultModel={settings.models.editor}
          run={run}
          onClose={(name) => {
            setCreating(null);
            window.dispatchEvent(new Event('vs-settings'));
            if (name) complete(name);
          }}
        />
      )}
    </div>
  );
}

// A user-made agent: an Editor with its own name, speciality and model, reachable as @name.
function AgentForm({initial, models, defaultModel, run, onClose}: {initial: string; models: string[]; defaultModel: string; run: <T>(p: Promise<T>) => Promise<T | undefined>; onClose: (name?: string) => void}) {
  const [name, setName] = useState(initial);
  const [instructions, setInstructions] = useState('');
  const [model, setModel] = useState(defaultModel);
  const save = async () => {
    const r = await run(call('agents:save', {name, instructions, model}));
    if (r) onClose(name);
  };
  return (
    <div className="modal" onClick={() => onClose()}>
      <div className="modal-body" onClick={(e) => e.stopPropagation()}>
        <div className="row"><h2>New agent</h2><span className="spacer" /><button className="icon" onClick={() => onClose()}><Icon name="x" size={14} /></button></div>
        <p className="muted small">An agent you can call with @name from any project. It edits the timeline like the Editor and can ask Builders for motion graphics, following your instructions.</p>
        <label className="field col"><span>Name</span><input autoFocus placeholder="colorist" value={name} onChange={(e) => setName(e.target.value.replace(/[^\w-]/g, ''))} /></label>
        <label className="field col"><span>What it does</span><textarea rows={6} placeholder={'e.g. You are a captions specialist. Add short, punchy captions for every spoken line, 2 lines max, bottom safe area, white on a dark box. Never change the footage.'} value={instructions} onChange={(e) => setInstructions(e.target.value)} /></label>
        <label className="field"><span>Model</span><select value={model} onChange={(e) => setModel(e.target.value)}>{models.map((m) => <option key={m} value={m}>{modelLabel(m)}</option>)}</select></label>
        <div className="row"><span className="spacer" /><button className="ghost" onClick={() => onClose()}>Cancel</button><button className="primary" disabled={!name || !instructions.trim()} onClick={save}>Create @{name || 'agent'}</button></div>
      </div>
    </div>
  );
}

function AgentCard({a, onRetry}: {a: Agent; onRetry: () => void}) {
  const [open, setOpen] = useState(false);
  const [, tick] = useState(0);
  useEffect(() => {
    if (a.status !== 'running') return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [a.status]);
  const last = [...a.log].reverse().find((e) => e.type !== 'done');
  const done = a.log.find((e) => e.type === 'done');
  const secs = Math.round(((done ? done.at : Date.now()) - a.startedAt) / 1000);
  return (
    <div className={`agent-card ${a.status}`} style={{['--c' as any]: a.color}}>
      <div className="row" onClick={() => setOpen(!open)}>
        <Avatar agent={a} size={40} />
        <div className="agent-meta">
          <div><b>{a.name}</b> <span className={`model ${modelLabel(a.model).toLowerCase()}`}>{modelLabel(a.model)}</span></div>
          <div className="muted small ellipsis" title={a.purpose}>{a.role === 'specialist' ? `${a.capabilities?.length ? a.capabilities.join(' · ') : 'Specialist'}` : ROLE_LABEL[a.role]}{a.parentName ? ` · by ${a.parentName}` : ''}</div>
        </div>
        <span className="spacer" />
        <span className="muted small">{secs}s</span>
        <span className={`status ${a.status}`}>{a.status === 'running' ? <i className="spin" /> : a.status === 'done' ? <Icon name="check" size={14} /> : <Icon name="x" size={14} />}</span>
      </div>
      {last && <div className={`last ${last.type}`}>{fmt(last)}</div>}
      {a.status === 'error' && a.retryable && (
        <div className="row retry-row">
          <span className="muted small">Runs the same job again. Change its model from the agents in the top bar.</span>
          <span className="spacer" />
          <button className="primary small" onClick={(e) => (e.stopPropagation(), onRetry())}><Icon name="retry" size={13} /> Retry</button>
        </div>
      )}
      {open && <div className="log">{a.log.map((e, i) => <div key={i} className={e.type}>{fmt(e)}</div>)}</div>}
    </div>
  );
}

const fmt = (e: Agent['log'][number]) =>
  e.type === 'tool' ? `${e.tool?.replace(/^mcp__\w+?__/, '').replace(/_/g, ' ')} ${e.file?.split('/').slice(-2).join('/') ?? ''}` : e.type === 'done' ? `Done${e.cost ? ` · $${e.cost.toFixed(3)} equiv.` : ''}` : e.text ?? '';
