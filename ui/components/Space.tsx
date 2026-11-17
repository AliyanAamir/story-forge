import React, {useEffect, useMemo, useState} from 'react';
import {Agent, call, CustomAgent, LibraryItem, modelLabel, on, platformOf, saveSettings, Settings, Skill} from '../api';
import {Avatar} from './Avatar';
import {Card, teamOf} from './Roster';
import {Icon, IconName} from './Icon';

type Run = <T>(p: Promise<T>) => Promise<T | undefined>;
type Toast = (t: string, k?: 'error' | 'info') => void;
type Export = {project: string; name: string; path: string; modified: number; size: number; seconds: number; width?: number; height?: number; thumb: string | null};
type Link = {id: string; url: string; platform: string; note: string; createdAt: number; refId: string | null};
export type SpaceTab = 'videos' | 'inspiration' | 'libraries' | 'skills' | 'agents' | 'actions';
type Action = {at: number; project: string | null; agent: string; agentId?: string; role: string; kind: string; detail?: string; parent?: string; cost?: number};

// Sections are plain and quiet like the rest of the app; colour and characters belong to the agents.
const TABS: {id: SpaceTab; label: string; icon: IconName; blurb: string}[] = [
  {id: 'videos', label: 'Videos', icon: 'film', blurb: 'Everything you exported'},
  {id: 'inspiration', label: 'Inspiration', icon: 'sparkles', blurb: 'Saved reels and found styles'},
  {id: 'libraries', label: 'Libraries', icon: 'layers', blurb: 'Presets and prompt packs'},
  {id: 'skills', label: 'Skills', icon: 'type', blurb: 'Playbooks agents read'},
  {id: 'agents', label: 'Agents', icon: 'sliders', blurb: 'Your team and their rules'},
  {id: 'actions', label: 'Actions', icon: 'history', blurb: 'Everything agents did'},
];
const len = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const mb = (b: number) => `${(b / 1e6).toFixed(b > 1e8 ? 0 : 1)} MB`;
const day = (t: number) => new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});

// The Space: everything made and collected in Storyforge, across projects.
export function Space({tab, setTab, run, toast}: {tab: SpaceTab; setTab: (t: SpaceTab) => void; run: Run; toast: Toast}) {
  const [counts, setCounts] = useState<Record<SpaceTab, number> | null>(null);
  useEffect(() => void call<Record<SpaceTab, number>>('space:summary').then(setCounts, () => {}), [tab]);
  return (
    <div className="launch-col space">
      <p className="eyebrow">Space</p>
      <h1>Everything you've made and collected.</h1>
      <div className="sec-tiles">
        {TABS.map((t) => (
          <button key={t.id} className={`sec-tile ${tab === t.id ? 'on' : ''}`} onClick={() => setTab(t.id)}>
            <span className="sec-head"><Icon name={t.icon} size={15} /><b>{t.label}</b><span className="sec-count">{counts?.[t.id] ?? ''}</span></span>
            <span className="sec-blurb">{t.blurb}</span>
          </button>
        ))}
      </div>
      {tab === 'videos' && <Videos run={run} />}
      {tab === 'inspiration' && <Inspiration run={run} toast={toast} />}
      {tab === 'libraries' && <Libraries run={run} toast={toast} />}
      {tab === 'skills' && <Skills run={run} toast={toast} />}
      {tab === 'agents' && <Agents run={run} />}
      {tab === 'actions' && <Actions />}
    </div>
  );
}

function Videos({run}: {run: Run}) {
  const [items, setItems] = useState<Export[] | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  useEffect(() => void call<Export[]>('space:exports').then(setItems), []);
  if (!items) return <p className="muted">Loading exports…</p>;
  if (!items.length) return <Empty icon="film" title="Nothing exported yet" text="Hit Export in any project and your videos, GIFs and audio land here." />;
  return (
    <div className="proj-grid">
      {items.map((v) => (
        <button key={v.path} className="proj-card" onClick={() => run(call('space:open', v.path))} title="Open in your video player" onMouseEnter={() => setHover(v.path)} onMouseLeave={() => setHover(null)}>
          <div className="proj-thumb" style={v.thumb ? {backgroundImage: `url("${v.thumb}")`} : undefined}>
            {hover === v.path && /\.(mp4|mov|webm)$/i.test(v.name) && <video src={`file://${encodeURI(v.path)}`} autoPlay muted loop playsInline />}
            {!v.thumb && /\.(mp3|wav)$/i.test(v.name) && <span className="proj-empty"><Icon name="music" size={22} /></span>}
            <span className="ext-badge">{v.name.split('.').pop()}</span>
            <span className="play-badge"><Icon name="play" size={14} /></span>
            {v.seconds > 0 && <span className="proj-len">{len(v.seconds)}</span>}
          </div>
          <div className="proj-meta">
            <b className="ellipsis">{v.project}</b>
            <span>{day(v.modified)} · {v.width && v.height ? `${v.width}×${v.height} · ` : ''}{mb(v.size)}</span>
          </div>
          <span className="card-actions"><span role="button" className="icon-link" onClick={(e) => (e.stopPropagation(), call('space:reveal', v.path))}><Icon name="folder" size={13} /> Show in Finder</span></span>
        </button>
      ))}
    </div>
  );
}

function Inspiration({run, toast}: {run: Run; toast: Toast}) {
  const [links, setLinks] = useState<Link[]>([]);
  const [refs, setRefs] = useState<LibraryItem[]>([]);
  const [url, setUrl] = useState('');
  const [studying, setStudying] = useState<string | null>(null);
  const load = () => {
    call<Link[]>('space:links').then(setLinks);
    call<LibraryItem[]>('library:get').then((l) => setRefs(l.filter((i) => i.source === 'reference')));
  };
  useEffect(load, []);
  const study = async (opts: {url?: string; pick?: boolean}) => {
    setStudying(opts.url ?? 'file');
    const r = await run(call<LibraryItem | null>('space:study', opts));
    setStudying(null);
    if (r) (toast(`Scout saved "${r.title}" to your Library`, 'info'), load());
  };
  const save = async () => {
    if (await run(call('space:save-link', {url: url.trim()}))) (setUrl(''), load());
  };
  return (
    <>
      <div className="space-add">
        <input placeholder="Paste an Instagram, Facebook, TikTok or YouTube link" value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && url.trim() && save()} />
        <button className="ghost" disabled={!url.trim()} onClick={save}><Icon name="plus" /> Save</button>
        <button className="primary" disabled={!url.trim() || !!studying} onClick={() => (study({url: url.trim()}), run(call('space:save-link', {url: url.trim()})).then(() => setUrl('')))}><Icon name="sparkles" /> Save & study</button>
        <button className="ghost" disabled={!!studying} onClick={() => study({pick: true})} title="Study a video file you already have"><Icon name="upload" /> Video file</button>
      </div>
      {studying && <p className="muted small"><i className="spin" /> Scout is studying {studying === 'file' ? 'the video' : platformOf(studying)}… this takes a minute.</p>}

      {!refs.length && !links.length && !studying && <Empty icon="sparkles" title="Scout is ready to explore" text="Paste a reel you love. Scout studies its colours, type, motion and pacing and turns it into a style you can reuse." />}
      {refs.length > 0 && <h3 className="space-h">Styles Scout found <span className="muted">{refs.length}</span></h3>}
      <div className="mood">
        {refs.map((r) => (
          <article key={r.id} className="mood-card" style={{['--c' as any]: r.palette?.[0] ?? '#51cf66'}}>
            <div className="mood-img" style={r.poster ? {backgroundImage: `url("${r.poster}")`} : undefined}>
              <span className={`plat plat-${(r.creator ?? 'link').toLowerCase().replace(/\s.*/, '')}`}>{r.creator}</span>
            </div>
            {r.palette && <div className="mood-palette">{r.palette.map((c) => <i key={c} style={{background: c}} title={c} />)}</div>}
            <div className="mood-body">
              <b>{r.title}</b>
              {/* styles saved before traits existed: read summary and format from the direction text */}
              {(r.summary ?? r.prompt?.split('\n\n')[0]) && <p>{r.summary ?? r.prompt?.split('\n\n')[0]}</p>}
              {(r.format ?? r.prompt?.match(/^Format: (.+)$/m)?.[1]) && <span className="trait fmt"><Icon name="film" size={12} /> {r.format ?? r.prompt?.match(/^Format: (.+)$/m)?.[1]}</span>}
              {r.traits && (
                <div className="traits">
                  {(Object.entries(r.traits) as [string, string][]).map(([k, v]) => <span key={k} className="trait"><em>{k}</em> {v}</span>)}
                </div>
              )}
              <div className="row mood-actions">
                <button className="ghost small" onClick={() => (navigator.clipboard.writeText(r.prompt ?? ''), toast('Style direction copied', 'info'))}>Copy direction</button>
                {r.url && <button className="ghost small" onClick={() => call('open:external', r.url)}>Source</button>}
                <span className="spacer" />
                <button className="icon" title="Delete" onClick={async () => (await run(call('library:remove-ref', r.id)), load())}><Icon name="trash" size={14} /></button>
              </div>
            </div>
          </article>
        ))}
      </div>

      {links.length > 0 && <h3 className="space-h">Saved reels <span className="muted">{links.length}</span></h3>}
      <div className="reel-grid">
        {links.map((l) => (
          <div key={l.id} className={`reel plat-bg-${l.platform.toLowerCase()}`}>
            <span className="reel-plat">{l.platform}</span>
            <a className="reel-url" onClick={() => call('open:external', l.url)} title={l.url}>{l.url.replace(/^https?:\/\/(www\.)?/, '')}</a>
            <div className="row">
              {l.refId ? <span className="reel-done"><Icon name="check" size={13} /> Studied</span> : <button className="ghost small" disabled={!!studying} onClick={() => study({url: l.url})}><Icon name="sparkles" size={13} /> Study</button>}
              <span className="spacer" />
              <button className="icon" title="Remove" onClick={async () => (await run(call('space:remove-link', l.id)), load())}><Icon name="x" size={14} /></button>
            </div>
          </div>
        ))}
      </div>
      <p className="muted tiny">Links are downloaded with yt-dlp when it is installed (brew install yt-dlp); otherwise save the video and use "Video file". Scout captures the style, never the content.</p>
    </>
  );
}

function Libraries({run, toast}: {run: Run; toast: Toast}) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [source, setSource] = useState<'all' | LibraryItem['source']>('all');
  const [q, setQ] = useState('');
  const [sync, setSync] = useState<{done: number; total: number} | null>(null);
  const [detail, setDetail] = useState<LibraryItem | null>(null);
  const load = () => call<LibraryItem[]>('library:get').then(setItems);
  useEffect(() => {
    load();
    const offs = [
      on('library:progress', (p: {done?: number; total?: number}) => p.done !== undefined && setSync({done: p.done, total: p.total ?? 0})),
      // preview-frame thumbnails arrive one by one in the background
      on('library:thumb', ({id, thumb}: {id: string; thumb: string}) => setItems((l) => l.map((i) => (i.id === id ? {...i, thumb} : i)))),
    ];
    return () => offs.forEach((f) => f());
  }, []);
  const counts = useMemo(() => ({preset: items.filter((i) => i.source === 'preset').length, 'prompt-motion': items.filter((i) => i.source === 'prompt-motion').length, reference: items.filter((i) => i.source === 'reference').length}), [items]);
  const shown = items.filter((i) => (source === 'all' || i.source === source) && (!q || `${i.title} ${i.categories.join(' ')} ${i.creator ?? ''}`.toLowerCase().includes(q.toLowerCase())));
  const doSync = async () => {
    setSync({done: 0, total: 0});
    const n = await run(call<number>('library:sync'));
    setSync(null);
    if (n !== undefined) (toast(`Synced ${n} entries from prompt-motion.com`, 'info'), load());
  };
  const install = async (repo: string) => {
    const names = await run(call<string[]>('skills:add-repo', repo));
    if (names) toast(`Installed skill${names.length > 1 ? 's' : ''}: ${names.join(', ')}`, 'info');
  };
  return (
    <>
      <div className="lib-packs">
        <Pack title="Storyforge presets" note="Ships with the app" count={counts.preset} on={source === 'preset'} onClick={() => setSource(source === 'preset' ? 'all' : 'preset')} />
        <Pack title="prompt-motion.com" note={counts['prompt-motion'] ? 'Synced to this Mac' : 'Not synced yet'} count={counts['prompt-motion']} on={source === 'prompt-motion'} onClick={() => setSource(source === 'prompt-motion' ? 'all' : 'prompt-motion')}
          action={<button className="ghost small" disabled={!!sync} onClick={(e) => (e.stopPropagation(), doSync())}><Icon name="retry" size={13} /> {sync ? `Syncing ${sync.done}/${sync.total || '…'}` : counts['prompt-motion'] ? 'Re-sync' : 'Sync now'}</button>} />
        <Pack title="My styles" note="Written by Scout" count={counts.reference} on={source === 'reference'} onClick={() => setSource(source === 'reference' ? 'all' : 'reference')} />
      </div>
      <div className="launch-head">
        <h2>{source === 'all' ? 'All entries' : source === 'preset' ? 'Presets' : source === 'reference' ? 'My styles' : 'prompt-motion'}</h2>
        <span className="muted">{shown.length}</span>
        <span className="spacer" />
        <label className="search"><Icon name="search" size={14} /><input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </div>
      <div className="proj-grid dense">
        {shown.map((i) => (
          <button key={i.id} className="proj-card" onClick={() => setDetail(i)}>
            <LibThumb item={i} />
            <div className="proj-meta">
              <b className="ellipsis">{i.title}</b>
              <span>{i.kind === 'skill' ? 'Skill · ' : ''}{i.source === 'preset' ? 'Preset' : i.source === 'reference' ? i.creator : i.creator ?? 'prompt-motion'}</span>
            </div>
          </button>
        ))}
      </div>
      <p className="muted tiny">prompt-motion entries belong to their creators. They stay on this Mac with credit links, and are never bundled into the app.</p>
      {detail && (
        <div className="modal" onClick={() => setDetail(null)}>
          <div className="modal-body wide" onClick={(e) => e.stopPropagation()}>
            <div className="row"><h2 className="ellipsis">{detail.title}</h2><span className="spacer" /><button className="icon" onClick={() => setDetail(null)}><Icon name="x" size={14} /></button></div>
            {detail.preview ? <video className="detail-video" src={detail.preview} poster={detail.poster} autoPlay muted loop controls /> : detail.poster && <img className="detail-video" src={detail.poster} alt="" />}
            {detail.credit && <a onClick={() => call('open:external', detail.credit!)}>By {detail.creator ?? 'creator'} on prompt-motion.com</a>}
            {detail.prompt && <pre className="prompt-text">{detail.prompt}</pre>}
            {detail.kind === 'skill' && detail.skill?.repo && (
              <div className="row"><span className="muted small">A Claude skill. Install it and every Storyforge agent can use it.</span><span className="spacer" /><button className="primary" onClick={() => install(detail.skill!.repo!)}><Icon name="download" /> Install skill</button></div>
            )}
            {detail.prompt && <div className="row"><span className="spacer" /><button className="ghost" onClick={() => (navigator.clipboard.writeText(detail.prompt!), toast('Prompt copied', 'info'))}>Copy prompt</button></div>}
          </div>
        </div>
      )}
    </>
  );
}

const Pack = ({title, note, count, on, onClick, action}: {title: string; note: string; count: number; on: boolean; onClick: () => void; action?: React.ReactNode}) => (
  <div className={`pack ${on ? 'on' : ''}`} onClick={onClick} role="button">
    <div><b>{title}</b><span className="muted small">{note}</span></div>
    <span className="pack-count">{count}</span>
    {action}
  </div>
);

// Posters are plain images (reliable for webp); the preview video only loads while hovered.
export function LibThumb({item: i}: {item: LibraryItem}) {
  const [hover, setHover] = useState(false);
  return (
    <div className="proj-thumb" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}>
      {i.thumb || i.poster ? <img src={i.thumb ?? i.poster} alt="" loading="lazy" /> : <span className="proj-empty"><span>{i.categories[0] ?? i.kind}</span></span>}
      {hover && i.preview && <video src={i.preview} autoPlay muted loop playsInline />}
      {i.palette && <span className="swatches">{i.palette.slice(0, 6).map((c) => <i key={c} style={{background: c}} />)}</span>}
    </div>
  );
}

function Skills({run, toast}: {run: Run; toast: Toast}) {
  const [skills, setSkills] = useState<Skill[]>([]);
  const [repo, setRepo] = useState('');
  const [busy, setBusy] = useState(false);
  const load = () => call<Skill[]>('skills:list').then(setSkills);
  useEffect(() => void load(), []);
  const add = async (p: Promise<string[]>) => {
    setBusy(true);
    const names = await run(p);
    setBusy(false);
    if (names?.length) (toast(`Added ${names.join(', ')}`, 'info'), setRepo(''), load());
  };
  return (
    <>
      <p className="muted">Skills are expert playbooks agents read when a task calls for them. Storyforge ships with its own; add any Claude skill from GitHub or a folder with a SKILL.md. Only add skills you trust: agents follow them.</p>
      <div className="space-add">
        <input placeholder="https://github.com/owner/repo or a /tree/main/skills/name link" value={repo} onChange={(e) => setRepo(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && repo.trim() && add(call('skills:add-repo', repo.trim()))} />
        <button className="primary" disabled={!repo.trim() || busy} onClick={() => add(call('skills:add-repo', repo.trim()))}><Icon name="download" /> {busy ? 'Installing…' : 'Install'}</button>
        <button className="ghost" disabled={busy} onClick={() => add(call('skills:add-folder'))}><Icon name="folder" /> Folder</button>
      </div>
      <div className="skill-list">
        {skills.map((k) => (
          <div key={k.id} className={`skill-row ${k.enabled ? '' : 'off'}`}>
            <label className="switch" title={k.enabled ? 'On for all agents' : 'Off'}><input type="checkbox" checked={k.enabled} onChange={async (e) => (await run(call('skills:toggle', k.id, e.target.checked)), load())} /><i /></label>
            <div className="skill-text">
              <b>{k.name}</b> {k.builtin ? <span className="tag-soft">Built in</span> : <span className="tag-soft">Added</span>}
              <span className="muted small">{k.description}</span>
            </div>
            {!k.builtin && <button className="icon" title="Remove" onClick={async () => (await run(call('skills:remove', k.id)), load())}><Icon name="trash" size={14} /></button>}
          </div>
        ))}
      </div>
    </>
  );
}

function Agents({run}: {run: Run}) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [creating, setCreating] = useState<CustomAgent | null>(null);
  const load = () => call<Settings>('settings:get').then(setSettings);
  useEffect(() => {
    load();
    window.addEventListener('vs-settings', load);
    return () => window.removeEventListener('vs-settings', load);
  }, []);
  if (!settings) return null;
  const team = teamOf(settings);
  const member = team.find((m) => m.key === open);
  const save = async () => {
    if (creating && (await run(call('agents:save', creating)))) (setCreating(null), window.dispatchEvent(new Event('vs-settings')));
  };
  return (
    <>
      <p className="muted">Your team. Click anyone to change their model or give them house rules. In a project, call them with @name.</p>
      <div className="crew">
        {team.map((m) => {
          const model = m.custom ? settings.customAgents.find((a) => a.name === m.name)?.model : settings.models[m.role];
          const rules = m.custom ? '' : settings.rules?.[m.role];
          return (
            <button key={m.key} className="crew-card" style={{['--c' as any]: m.color}} onClick={() => setOpen(m.key)}>
              <div className="crew-stage"><Avatar agent={{name: m.name, role: m.role, color: m.color, status: 'running'}} size={88} /></div>
              <b>{m.custom ? `@${m.name}` : m.name}</b>
              <span className="crew-handle">{m.custom ? 'your agent' : m.invocable ? `@${m.role}` : m.role === 'specialist' ? 'made on the fly' : 'works inside Generate'}</span>
              <p>{m.desc}</p>
              <span className="row crew-foot"><span className="pill">{model ? modelLabel(model) : ''}</span>{rules && <span className="pill rules">has your rules</span>}</span>
            </button>
          );
        })}
        <button className="crew-card new" onClick={() => setCreating({name: '', instructions: '', model: settings.models.editor})}>
          <div className="crew-stage"><Icon name="plus" size={30} /></div>
          <b>New agent</b>
          <p>A specialist with its own brief: captions, colour, pacing, brand rules…</p>
        </button>
      </div>
      {member && (
        <div className="modal" onClick={() => setOpen(null)}>
          <div onClick={(e) => e.stopPropagation()}><Card inline member={member} busy={[]} settings={settings} run={run} onClose={() => setOpen(null)} /></div>
        </div>
      )}
      {creating && (
        <div className="modal" onClick={() => setCreating(null)}>
          <div className="modal-body" onClick={(e) => e.stopPropagation()}>
            <div className="row"><h2>New agent</h2><span className="spacer" /><button className="icon" onClick={() => setCreating(null)}><Icon name="x" size={14} /></button></div>
            <label className="field col"><span>Name</span><input autoFocus value={creating.name} placeholder="captioner" onChange={(e) => setCreating({...creating, name: e.target.value.replace(/[^\w-]/g, '')})} /></label>
            <label className="field col"><span>What it does</span><textarea rows={7} value={creating.instructions} onChange={(e) => setCreating({...creating, instructions: e.target.value})} /></label>
            <label className="field"><span>Model</span><select value={creating.model} onChange={(e) => setCreating({...creating, model: e.target.value})}>{settings.available.map((m) => <option key={m} value={m}>{modelLabel(m)}</option>)}</select></label>
            <div className="row"><span className="spacer" /><button className="ghost" onClick={() => setCreating(null)}>Cancel</button><button className="primary" disabled={!creating.name || !creating.instructions.trim()} onClick={save}>Create</button></div>
          </div>
        </div>
      )}
    </>
  );
}

const Empty = ({icon, title, text}: {icon: IconName; title: string; text: string}) => (
  <div className="space-empty">
    <span className="empty-ico"><Icon name={icon} size={22} /></span>
    <b>{title}</b><span className="muted">{text}</span>
  </div>
);

const KIND: Record<string, string> = {start: 'Started', tool: 'Used', note: 'Said', edit: 'Edited', done: 'Finished', error: 'Failed', export: 'Exported', restore: 'Restored'};
const clock = (t: number) => new Date(t).toLocaleTimeString(undefined, {hour: '2-digit', minute: '2-digit', second: '2-digit'});
const dayLabel = (t: number) => {
  const d = new Date(t);
  const today = new Date();
  const y = new Date(Date.now() - 864e5);
  return d.toDateString() === today.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString(undefined, {weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric'});
};

// The action directory: every step agents took (and your own edits), newest first, across projects.
function Actions() {
  const [items, setItems] = useState<Action[] | null>(null);
  const [facets, setFacets] = useState<{projects: string[]; agents: string[]}>({projects: [], agents: []});
  const [filter, setFilter] = useState({project: '', agent: '', kind: '', q: ''});
  const [more, setMore] = useState(true);
  const load = (before?: number) =>
    call<Action[]>('space:actions', {...filter, before}).then((l) => {
      setItems((cur) => (before && cur ? [...cur, ...l] : l));
      setMore(l.length >= 300);
    });
  useEffect(() => void call('space:action-facets').then(setFacets), []);
  useEffect(() => {
    const t = setTimeout(() => load(), filter.q ? 250 : 0);
    return () => clearTimeout(t);
  }, [filter]);
  const groups = useMemo(() => {
    const g: [string, Action[]][] = [];
    for (const a of items ?? []) {
      const d = dayLabel(a.at);
      if (g.at(-1)?.[0] !== d) g.push([d, []]);
      g.at(-1)![1].push(a);
    }
    return g;
  }, [items]);
  const set = (k: keyof typeof filter) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFilter({...filter, [k]: e.target.value});
  return (
    <>
      <p className="muted">A log of every action: which agent started, what it looked at, every timeline change, what it said, and how it finished. Kept on this Mac across all projects.</p>
      <div className="launch-head act-filters">
        <select value={filter.project} onChange={set('project')}><option value="">All projects</option>{facets.projects.map((p) => <option key={p}>{p}</option>)}</select>
        <select value={filter.agent} onChange={set('agent')}><option value="">All agents</option>{facets.agents.map((p) => <option key={p}>{p}</option>)}</select>
        <select value={filter.kind} onChange={set('kind')}><option value="">All actions</option>{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        <span className="spacer" />
        <label className="search"><Icon name="search" size={14} /><input placeholder="Search actions" value={filter.q} onChange={set('q')} /></label>
      </div>
      {items === null ? <p className="muted">Loading…</p> : !items.length ? <Empty icon="history" title="No actions yet" text="When agents work in a project, every step they take shows up here." /> : (
        <div className="act-log">
          {groups.map(([d, list]) => (
            <section key={d}>
              <h3 className="space-h">{d}</h3>
              {list.map((a, i) => (
                <div key={`${a.at}-${i}`} className={`act-row k-${a.kind}`}>
                  <span className="act-time">{clock(a.at)}</span>
                  <span className="act-who" title={a.role}>{a.agent}{a.parent && <em> via {a.parent}</em>}</span>
                  <span className="act-kind">{KIND[a.kind] ?? a.kind}</span>
                  <span className="act-detail" title={a.detail}>{a.detail}</span>
                  <span className="act-proj">{a.project ?? 'Space'}</span>
                </div>
              ))}
            </section>
          ))}
          {more && <button className="ghost" onClick={() => load(items.at(-1)?.at)}>Load older</button>}
        </div>
      )}
    </>
  );
}
