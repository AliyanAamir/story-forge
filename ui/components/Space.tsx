import React, {useEffect, useMemo, useState} from 'react';
import {Agent, agentColor, call, CustomAgent, LibraryItem, modelLabel, on, platformOf, saveSettings, Settings, Skill} from '../api';
import {Avatar} from './Avatar';
import {AgentForm} from './AgentPanel';
import {Card, Member, teamOf} from './Roster';
import {CrewCard, NewAgentCard} from './CrewCard';
import {Icon, IconName} from './Icon';
import {PresetArt} from './PresetArt';
import {Sentinel, useInfinite} from './Virtual';

type Run = <T>(p: Promise<T>) => Promise<T | undefined>;
type Toast = (t: string, k?: 'error' | 'info') => void;
type Export = {project: string; name: string; path: string; modified: number; size: number; seconds: number; width?: number; height?: number; thumb: string | null};
type Link = {id: string; url: string; platform: string; note: string; createdAt: number; refId: string | null};
export type SpaceTab = 'videos' | 'inspiration' | 'taste' | 'libraries' | 'fonts' | 'skills' | 'agents' | 'actions';
type Action = {at: number; project: string | null; agent: string; agentId?: string; role: string; kind: string; detail?: string; parent?: string; cost?: number};

// Sections are plain and quiet like the rest of the app; colour and characters belong to the agents.
const TABS: {id: SpaceTab; label: string; icon: IconName; blurb: string}[] = [
  {id: 'videos', label: 'Videos', icon: 'film', blurb: 'Everything you exported'},
  {id: 'inspiration', label: 'Inspiration', icon: 'sparkles', blurb: 'Saved reels and found styles'},
  {id: 'taste', label: 'Taste Base', icon: 'chart', blurb: 'Top-tier reels studied into story and craft cards'},
  {id: 'libraries', label: 'Libraries', icon: 'layers', blurb: 'Presets and prompt packs'},
  {id: 'fonts', label: 'Fonts', icon: 'type', blurb: 'Type agents can use, and your own'},
  {id: 'skills', label: 'Skills', icon: 'list', blurb: 'Playbooks agents read'},
  {id: 'agents', label: 'Agents', icon: 'sliders', blurb: 'Your team and their rules'},
  {id: 'actions', label: 'Actions', icon: 'history', blurb: 'Everything agents did'},
];
const len = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const mb = (b: number) => `${(b / 1e6).toFixed(b > 1e8 ? 0 : 1)} MB`;
const day = (t: number) => new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});

const DESC: Record<SpaceTab, string> = {
  videos: 'Every video, GIF and audio file you exported, from all projects.',
  inspiration: 'Reels you saved and the styles Scout turned them into.',
  taste: 'Reels you rate as top-tier, studied into story and craft cards. The Director plans from them and aims for their numbers.',
  libraries: 'Motion prompts agents can build from: presets, prompt-motion and your own styles.',
  fonts: 'Every font agents can use, grouped by mood. Add your own font files and agents can use them too.',
  skills: 'Expert playbooks agents read when a task calls for one.',
  agents: 'Your team. Change models, add house rules, or create a specialist.',
  actions: 'Every step agents took and every edit you made, across projects.',
};

// The Space: everything made and collected in Storyforge, across projects.
export function Space({tab, setTab, run, toast}: {tab: SpaceTab; setTab: (t: SpaceTab) => void; run: Run; toast: Toast}) {
  const [counts, setCounts] = useState<Record<SpaceTab, number> | null>(null);
  useEffect(() => void call<Record<SpaceTab, number>>('space:summary').then(setCounts, () => {}), [tab]);
  const cur = TABS.find((t) => t.id === tab)!;
  return (
    <div className="launch-col space">
      <header className="sp-hero">
        <h1>Space</h1>
        <p className="muted">Everything you've made and collected{counts ? `: ${counts.videos} video${counts.videos === 1 ? '' : 's'}, ${counts.libraries} library entries, ${counts.agents} agents, ${counts.actions.toLocaleString()} actions.` : '.'}</p>
      </header>
      <nav className="sp-nav">
        {TABS.map((t) => (
          <button key={t.id} className={tab === t.id ? 'on' : ''} onClick={() => setTab(t.id)} title={t.blurb}>
            <Icon name={t.icon} size={14} /><span>{t.label}</span>{counts && counts[t.id] !== undefined && <em>{counts[t.id] > 9999 ? `${Math.round(counts[t.id] / 1000)}k` : counts[t.id]}</em>}
          </button>
        ))}
      </nav>
      <div className="sp-sec-head">
        <span className="sp-sec-ico"><Icon name={cur.icon} size={16} /></span>
        <div><h2>{cur.label}</h2><p className="muted">{DESC[tab]}</p></div>
      </div>
      <div className="sp-body" key={tab}>
        {tab === 'videos' && <Videos run={run} />}
        {tab === 'inspiration' && <Inspiration run={run} toast={toast} />}
        {tab === 'taste' && <Taste run={run} toast={toast} />}
        {tab === 'libraries' && <Libraries run={run} toast={toast} />}
        {tab === 'fonts' && <Fonts run={run} toast={toast} />}
        {tab === 'skills' && <Skills run={run} toast={toast} />}
        {tab === 'agents' && <Agents run={run} />}
        {tab === 'actions' && <Actions />}
      </div>
    </div>
  );
}

function Videos({run}: {run: Run}) {
  const [items, setItems] = useState<Export[] | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<'all' | 'video' | 'gif' | 'audio'>('all');
  useEffect(() => void call<Export[]>('space:exports').then(setItems), []);
  const kindOf = (n: string) => (/\.gif$/i.test(n) ? 'gif' : /\.(mp3|wav|m4a|aac)$/i.test(n) ? 'audio' : 'video');
  const shown = (items ?? []).filter((v) => (kind === 'all' || kindOf(v.name) === kind) && (!q || `${v.project} ${v.name}`.toLowerCase().includes(q.toLowerCase())));
  const page = useInfinite(shown, 36, `${q}|${kind}`);
  if (!items) return <p className="muted">Loading exports…</p>;
  if (!items.length) return <Empty icon="film" title="Nothing exported yet" text="Hit Export in any project and your videos, GIFs and audio land here." />;
  const total = items.reduce((n, v) => n + v.size, 0);
  return (
    <>
      <div className="sp-toolbar">
        <div className="sp-chips">
          {(['all', 'video', 'gif', 'audio'] as const).map((k) => {
            const n = k === 'all' ? items.length : items.filter((v) => kindOf(v.name) === k).length;
            return <button key={k} className={kind === k ? 'on' : ''} disabled={!n} onClick={() => setKind(k)}>{k === 'all' ? 'All' : k === 'gif' ? 'GIFs' : k[0].toUpperCase() + k.slice(1) + 's'} <em>{n}</em></button>;
          })}
        </div>
        <span className="muted small">{mb(total)} on disk</span>
        <span className="spacer" />
        <label className="search"><Icon name="search" size={14} /><input placeholder="Search exports" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </div>
      <div className="vid-grid">
        {page.shown.map((v) => {
          const portrait = !!(v.width && v.height && v.height > v.width);
          return (
            <div key={v.path} className="vid-card" onMouseEnter={() => setHover(v.path)} onMouseLeave={() => setHover(null)}>
              <div className={`vid-thumb ${portrait ? 'portrait' : ''}`} onClick={() => run(call('space:open', v.path))} title="Open in your video player">
                {v.thumb && <span className="vid-blur" style={{backgroundImage: `url("${v.thumb}")`}} />}
                {v.thumb && <img src={v.thumb} alt="" loading="lazy" />}
                {hover === v.path && /\.(mp4|mov|webm)$/i.test(v.name) && <video src={`file://${encodeURI(v.path)}`} autoPlay muted loop playsInline />}
                {!v.thumb && <span className="proj-empty"><Icon name={kindOf(v.name) === 'audio' ? 'music' : 'film'} size={22} /></span>}
                <span className="ext-badge">{v.name.split('.').pop()}</span>
                {v.seconds > 0 && <span className="proj-len">{len(v.seconds)}</span>}
                <div className="vid-actions">
                  <button className="vid-play" title="Play"><Icon name="play" size={16} /></button>
                </div>
              </div>
              <div className="vid-meta">
                <div className="grow">
                  <b className="ellipsis">{v.project}</b>
                  <span>{day(v.modified)}{v.width && v.height ? ` · ${v.width}×${v.height}` : ''} · {mb(v.size)}</span>
                </div>
                <button className="icon" title="Show in Finder" onClick={() => call('space:reveal', v.path)}><Icon name="folder" size={14} /></button>
              </div>
            </div>
          );
        })}
        {!shown.length && <p className="muted">Nothing matches.</p>}
      </div>
      {page.sentinel}
    </>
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

type Beat = {name: string; at: number; line: string; visual: string; intent: string};
type StyleCard = {
  id: string; type: 'image'; kind: string; title: string; summary: string; tags: string[]; tier: 'S' | 'A' | 'B' | null; addedAt: number; poster: string | null; note?: string | null;
  fonts: {role: string; looksLike: string; closest: string[]}[]; treatment: string; effect: string; palette: string[]; recipe: string[]; useFor: string; avoid: string;
};
type PastedImage = {name: string; type: string; base64: string};
const readImage = (f: File) => new Promise<PastedImage>((ok, bad) => {
  const r = new FileReader();
  r.onload = () => ok({name: f.name || 'Pasted image', type: f.type, base64: String(r.result).split(',')[1] ?? ''});
  r.onerror = () => bad(r.error);
  r.readAsDataURL(f);
});
type TasteCard = {
  id: string; title: string; url: string | null; tier: 'S' | 'A' | 'B' | null; tierGuess?: 'S' | 'A' | 'B'; niche: string; summary: string; addedAt: number; poster: string | null; creator?: string | null;
  story?: {archetype: string; premise: string; hook: {type: string; line: string; at: number; mode: string; visual: string}; beats: Beat[]; loops: {question: string; opensAt: number; closesAt: number | null}[]; payoff: {what: string; at: number; pictureAndSoundPeak: boolean}; emotion: {at: number; intensity: number; feeling: string}[]; ending: string; density: string};
  craft?: {techniques: string[]; typography: string; motion: string; color: string; palette: string[]; sound: {music: string; sfx: string; voice: string}};
  links?: {beat: string; at: number; technique: string; sound: string}[];
  measured?: {duration: number; cuts: number; avgShot: number; hookFirstCut: number | null; onBeatPct: number | null; bpm: number | null; drops: number[]; wordsPerSec: number};
  script?: {at: number; text: string}[]; whyItWorks: string;
  moves?: {at: number; kind: string; name: string; what: string; how: string; build: string; gap: string | null; signature: boolean}[];
  type?: {faces: {role: string; look: string; closest: string}[]; rules: string}; playfulness?: string;
};
type Targets = {niche: string; reels: number; duration: number | null; avgShot: number | null; hookFirstCut: number | null; hookAt: number | null; onBeatPct: number | null; wordsPerSec: number | null; beatsPer10s: number | null; payoffPosition: number | null; archetypes: Record<string, number>[]; hooks: Record<string, number>[]; endings: Record<string, number>[]; techniques: Record<string, number>[]};
type Addon = {name: string; title: string; kind: string; what: string; usage: string; needs: string; matches: string; frames: number; previews: string[]; reference: string | null; from: {reel: string; at: number} | null};
type Gap = {key: string; reel: string; at: number; kind: string; name: string; what: string; gap: string; signature: boolean; strip: string | null};
type Workshop = {busy: boolean; addons: Addon[]; gaps: Gap[]; moves: number; studied: number; reels: number};
type AddonEvent = {type: 'start' | 'step' | 'done' | 'error' | 'finished'; name?: string; text?: string; title?: string; built?: string[]; failed?: {name: string; error: string}[]};
type TasteEvent = {type: 'start' | 'step' | 'done' | 'error' | 'finished'; url?: string; index?: number; total?: number; text?: string; title?: string; studied?: string[]; skipped?: number; failed?: {url: string; error: string}[]};
const BROWSERS = ['', 'chrome', 'safari', 'arc', 'brave', 'firefox', 'edge'];
const pairs = (l: Record<string, number>[] = [], n = 5) => l.slice(0, n).map((o) => Object.entries(o)[0]);
const tierOf = (c: TasteCard) => c.tier ?? c.tierGuess ?? null;
const BEAT_HUE: Record<string, string> = {hook: '#ff6b6b', setup: '#8ea0b8', escalation: '#ffa94d', turn: '#ffd43b', payoff: '#51cf66', cta: '#74c0fc', loop: '#b197fc'};
const secs = (n?: number | null) => (n == null ? '–' : `${n}s`);

// The Taste Base: reels the user rates as top tier, each studied into a story + craft card the Director plans from.
function Taste({run, toast}: {run: Run; toast: Toast}) {
  const [all, setAll] = useState<(TasteCard | StyleCard)[]>([]);
  const cards = useMemo(() => all.filter((c): c is TasteCard => (c as StyleCard).type !== 'image'), [all]);
  const styles = useMemo(() => all.filter((c): c is StyleCard => (c as StyleCard).type === 'image'), [all]);
  const [view, setView] = useState<'reels' | 'styles' | 'workshop'>('reels');
  const [shop, setShop] = useState<Workshop | null>(null);
  const [making, setMaking] = useState<{name?: string; step?: string} | null>(null);
  const [idea, setIdea] = useState('');
  const loadShop = () => void call<Workshop>('addons:list').then((w) => (setShop(w), w.busy || setMaking(null)), () => {});
  useEffect(loadShop, [all.length]);
  useEffect(() => on('addons', (e: AddonEvent) => {
    if (e.type === 'start') setMaking({name: e.name, step: 'Starting'});
    else if (e.type === 'step') setMaking((m) => ({...m, step: e.text}));
    else if (e.type === 'done') (loadShop(), toast(`Add-on built: ${e.title ?? e.name}`, 'info'));
    else if (e.type === 'error') toast(`${e.name ? `${e.name}: ` : ''}${e.text ?? 'The build failed'}`, 'error');
    if (e.type === 'finished' || (e.type === 'error' && !e.name)) (setMaking(null), loadShop());
  }), []);
  const build = async (args: {key?: string; what?: string; name?: string; top?: number}) => {
    if (await run(call('addons:build', args))) setMaking({name: args.name, step: 'Starting'});
  };
  const [kind, setKind] = useState('');
  const [failed, setFailed] = useState<{url: string; error: string}[]>([]);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<{url?: string; index?: number; total?: number; step?: string} | null>(null);
  const [niche, setNiche] = useState('');
  const [arch, setArch] = useState('');
  const [q, setQ] = useState('');
  const [targets, setTargets] = useState<Targets | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const load = () => {
    call<(TasteCard | StyleCard)[]>('taste:list').then(setAll);
    call<{url: string; error: string}[]>('taste:failed').then(setFailed);
  };
  useEffect(load, []);
  useEffect(() => void call<Targets>('taste:targets', niche || undefined).then(setTargets, () => {}), [niche, cards.length]);
  useEffect(() => on('taste', (e: TasteEvent) => {
    if (e.type === 'start') setBusy({url: e.url, index: e.index, total: e.total, step: 'Starting'});
    else if (e.type === 'step') setBusy((b) => ({...b, step: e.text}));
    else if (e.type === 'done') load();
    else if (e.type === 'finished') (setBusy(null), load(), toast(`Taste Base: ${e.studied?.length ?? 0} studied, ${e.skipped ?? 0} already there, ${e.failed?.length ?? 0} failed`, 'info'));
    else if (e.type === 'error' && !e.url) (setBusy(null), toast(e.text ?? 'Failed', 'error'));
  }), []);
  const niches = useMemo(() => [...new Set(cards.map((c) => c.niche).filter(Boolean))].sort(), [cards]);
  const archetypes = useMemo(() => [...new Set(cards.map((c) => c.story?.archetype).filter(Boolean) as string[])].sort(), [cards]);
  const shown = cards.filter((c) => (!niche || c.niche === niche) && (!arch || c.story?.archetype === arch) && (!q || `${c.title} ${c.summary} ${c.story?.hook.line} ${c.craft?.techniques.join(' ')}`.toLowerCase().includes(q.toLowerCase())));
  const idx = shown.findIndex((c) => c.id === open);
  const kinds = useMemo(() => [...new Set(styles.map((c) => c.kind))].sort(), [styles]);
  const shownStyles = styles.filter((c) => (!kind || c.kind === kind) && (!q || `${c.title} ${c.summary} ${c.tags.join(' ')} ${c.fonts.map((f) => `${f.looksLike} ${f.closest.join(' ')}`).join(' ')}`.toLowerCase().includes(q.toLowerCase())));
  const sidx = shownStyles.findIndex((c) => c.id === open);
  const setTier = async (id: string, t: string | null) => {
    if (await run(call('taste:tier', {id, tier: t}))) load();
  };
  const remove = async (id: string) => {
    if (!confirm('Remove this from the Taste Base?')) return;
    await run(call('taste:remove', id));
    setOpen(null);
    load();
  };
  return (
    <div className="tb">
      <section className="tb-hero">
        <div className="tb-hero-copy">
          <span className="tb-kicker">Your taste, measured</span>
          <h3>{cards.length ? <>{cards.length} reel{cards.length === 1 ? '' : 's'} the Director plans from</> : 'Teach the Director what top tier looks like'}</h3>
          <p className="muted">Every reel becomes a story and craft card. The Story Architect borrows from them, and the Critic scores each render against their numbers.</p>
        </div>
        <div className="tb-hero-actions">
          <button className="primary" onClick={() => setAdding(true)} disabled={!!busy}><Icon name="plus" /> Add references</button>
        </div>
        {busy && (
          <div className="tb-progress">
            <div className="tb-bar"><i style={{width: `${busy.total ? (((busy.index ?? 0) + 0.5) / busy.total) * 100 : 8}%`}} /></div>
            <div className="row">
              <i className="spin" />
              <span className="ellipsis">{busy.total ? <b>{(busy.index ?? 0) + 1} of {busy.total}</b> : null} {busy.step}{busy.url ? ` · ${busy.url.replace(/^https?:\/\/(www\.)?/, '')}` : ''}</span>
              <span className="spacer" />
              <button className="ghost small" onClick={() => call('taste:stop')}><Icon name="stop" size={12} /> Stop</button>
            </div>
          </div>
        )}
      </section>

      {all.length > 0 && (
        <div className="tb-seg tb-view" role="tablist">
          <button role="tab" aria-selected={view === 'reels'} className={view === 'reels' ? 'on' : ''} onClick={() => setView('reels')}>Reels {cards.length}</button>
          <button role="tab" aria-selected={view === 'styles'} className={view === 'styles' ? 'on' : ''} onClick={() => setView('styles')}>Style references {styles.length}</button>
          <button role="tab" aria-selected={view === 'workshop'} className={view === 'workshop' ? 'on' : ''} onClick={() => setView('workshop')}>Workshop {shop?.addons.length ?? 0}</button>
        </div>
      )}

      {view === 'reels' && targets && targets.reels > 0 && (
        <section className="tb-profile">
          <div className="tb-metrics">
            {[
              ['Hook lands', secs(targets.hookAt), 'first words or image that stop the scroll'],
              ['Avg shot', secs(targets.avgShot), 'time between cuts'],
              ['Cuts on beat', targets.onBeatPct != null ? `${targets.onBeatPct}%` : '–', 'cuts that land on the music'],
              ['Payoff at', targets.payoffPosition != null ? `${Math.round(targets.payoffPosition * 100)}%` : '–', 'of the length'],
              ['Beats / 10s', targets.beatsPer10s ?? '–', 'story beats'],
              ['Length', secs(targets.duration), 'median'],
            ].map(([k, v, hint]) => (
              <div key={k as string} className="tb-metric" title={hint as string}><b>{v}</b><em>{k}</em></div>
            ))}
          </div>
          <div className="tb-mix">
            {([['Story', targets.archetypes], ['Hook', targets.hooks], ['Technique', targets.techniques]] as [string, Record<string, number>[]][]).map(([label, list]) => (
              <div key={label} className="tb-mix-row">
                <span className="tb-mix-label">{label}</span>
                <div className="tb-mix-bars">
                  {pairs(list, label === 'Technique' ? 6 : 4).map(([k, v]) => (
                    <span key={k} className="tb-mix-bar" title={`${k}: ${v}% of top reels`}><i style={{width: `${Math.max(6, v)}%`}} /><em>{k}</em><b>{v}%</b></span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {view === 'styles' && styles.length > 0 && (
        <div className="tb-filters">
          <div className="sp-chips">
            <button className={!kind ? 'on' : ''} onClick={() => setKind('')}>All <em>{styles.length}</em></button>
            {kinds.map((k) => <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>{k} <em>{styles.filter((c) => c.kind === k).length}</em></button>)}
          </div>
          <span className="spacer" />
          <label className="tb-search"><Icon name="search" size={13} /><input placeholder="Search fonts, effects…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        </div>
      )}
      {view === 'reels' && cards.length > 0 && (
        <div className="tb-filters">
          <div className="sp-chips">
            <button className={!niche ? 'on' : ''} onClick={() => setNiche('')}>All <em>{cards.length}</em></button>
            {niches.map((n) => <button key={n} className={niche === n ? 'on' : ''} onClick={() => setNiche(n)}>{n} <em>{cards.filter((c) => c.niche === n).length}</em></button>)}
          </div>
          <span className="spacer" />
          <select value={arch} onChange={(e) => setArch(e.target.value)} className="tb-select">
            <option value="">Every story type</option>
            {archetypes.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
          <label className="tb-search"><Icon name="search" size={13} /><input placeholder="Search hooks, techniques…" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        </div>
      )}

      {view === 'workshop' && shop && (
        <div className="ws">
          <p className="muted ws-lead">Every reel is taken apart move by move: {shop.moves} moves found in {shop.studied} of {shop.reels} reels. Moves the studio could not make are listed here. The Toolsmith builds each one once as an add-on (it writes the scene, checks it, renders it and compares it with the reference), and every later video can use it.{shop.studied < shop.reels ? ' Reels studied before this version have no moves yet: add them again to re-study.' : ''}</p>
          {making && (
            <div className="tb-progress">
              <div className="row"><i className="spin" /><span className="ellipsis"><b>{making.name ?? 'Add-on'}</b> {making.step}</span><span className="spacer" /><button className="ghost small" onClick={() => call('addons:stop')}><Icon name="stop" size={12} /> Stop</button></div>
            </div>
          )}
          <div className="ws-new">
            <input placeholder="Describe a move to build: what is on screen and how it moves…" value={idea} onChange={(e) => setIdea(e.target.value)} />
            <button disabled={!!making || idea.trim().length < 12} onClick={() => (build({what: idea.trim(), name: idea.trim().split(/\s+/).slice(0, 4).join(' ')}), setIdea(''))}>Build it</button>
            {shop.gaps.length > 0 && <button className="primary" disabled={!!making} onClick={() => build({top: 3})}>Build the top {Math.min(3, shop.gaps.length)}</button>}
          </div>
          {shop.addons.length > 0 && <h4 className="ws-h">Add-ons {shop.addons.length}</h4>}
          <div className="ws-list">
            {shop.addons.map((a) => (
              <div key={a.name} className="ws-item">
                <div className="ws-shots">{a.previews.map((p, i) => <img key={i} src={p} alt="" loading="lazy" />)}</div>
                <div className="ws-body">
                  <div className="row"><b>{a.title}</b><span className="tb-chip">{a.kind}</span><span className="tb-chip ghost">{a.name}</span><span className="spacer" /><button className="ghost small" onClick={async () => confirm(`Remove the add-on ${a.title}?`) && (await run(call('addons:remove', a.name)), loadShop())}>Remove</button></div>
                  <p>{a.what}</p>
                  <p className="muted">{a.usage}</p>
                  {a.needs && !/^nothing/i.test(a.needs) && <p className="muted">Needs: {a.needs}</p>}
                  {a.matches && <p className="muted">Against the reference: {a.matches}</p>}
                  {a.from && <p className="muted">From “{a.from.reel}” at {a.from.at}s</p>}
                  {a.reference && <img className="ws-strip" src={a.reference} alt="Reference strip" loading="lazy" />}
                </div>
              </div>
            ))}
          </div>
          {shop.gaps.length > 0 && <h4 className="ws-h">Found in your reels, not built yet {shop.gaps.length}</h4>}
          <div className="ws-list">
            {shop.gaps.map((g) => (
              <div key={g.key} className="ws-item">
                <div className="ws-body">
                  <div className="row"><b>{g.name}</b><span className="tb-chip">{g.kind}</span>{g.signature && <span className="tb-chip">signature</span>}<span className="spacer" /><button className="small" disabled={!!making} onClick={() => build({key: g.key, name: g.name})}>Build</button></div>
                  <p>{g.what}</p>
                  <p className="muted">Missing: {g.gap}</p>
                  <p className="muted">From “{g.reel}” at {g.at}s</p>
                  {g.strip && <img className="ws-strip" src={g.strip} alt="Six frames across the move" loading="lazy" />}
                </div>
              </div>
            ))}
          </div>
          {!shop.addons.length && !shop.gaps.length && <Empty icon="chart" title="Nothing to build yet" text="When a reel shows a move the studio cannot make, it appears here and the Toolsmith builds it." />}
        </div>
      )}
      {view === 'styles' && !styles.length && !busy && <Empty icon="image" title="No style references yet" text="Add screenshots of a font, a text treatment or an effect you want. Each becomes a card with a recipe, and the agents see the image itself." />}
      {view === 'styles' && (
        <div className="tb-styles">
          {shownStyles.map((c) => (
            <button key={c.id} className="tb-style" onClick={() => setOpen(c.id)}>
              {c.poster && <img src={c.poster} alt={c.title} loading="lazy" />}
              <div className="tb-style-body">
                <b>{c.title}</b>
                <div className="tb-meta"><span className="tb-chip">{c.kind}</span>{c.fonts[0] && <span className="tb-chip ghost">{c.fonts[0].closest[0]}</span>}</div>
                <div className="tb-swatches">{c.palette.map((p) => <i key={p} style={{background: p}} title={p} />)}</div>
              </div>
            </button>
          ))}
        </div>
      )}
      {view === 'reels' && !cards.length && !busy && <Empty icon="chart" title="No reels yet" text="Paste the reels you think are top tier, or import your Instagram saved posts. Each takes about two minutes to study." />}
      {view === 'reels' && <div className="tb-grid">
        {shown.map((c) => {
          const t = tierOf(c);
          return (
            <button key={c.id} className="tb-card" onClick={() => setOpen(c.id)}>
              <div className="tb-poster" style={c.poster ? {backgroundImage: `url("${c.poster}")`} : undefined}>
                {t && <span className={`tb-tier tier-${t} ${c.tier ? '' : 'guess'}`} title={c.tier ? `You rated it ${t}` : `The analyst guessed ${t}`}>{t}</span>}
                {c.measured && <span className="tb-dur">{Math.round(c.measured.duration)}s</span>}
                <div className="tb-shade">
                  <b>{c.title}</b>
                  {c.story?.hook.line && <p>“{c.story.hook.line.replace(/^\(|\)$/g, '')}”</p>}
                </div>
              </div>
              <div className="tb-meta">
                <span className="tb-chip">{c.story?.archetype}</span>
                <span className="tb-chip ghost">{c.niche}</span>
                {c.measured && <span className="tb-mono">{c.measured.avgShot}s shots</span>}
              </div>
            </button>
          );
        })}
      </div>}

      {failed.length > 0 && (
        <details className="taste-failed">
          <summary className="muted small">{failed.length} reel{failed.length === 1 ? '' : 's'} could not be studied</summary>
          {failed.slice(0, 50).map((f) => <p key={f.url} className="tiny"><a onClick={() => call('open:external', f.url)}>{f.url.replace(/^https?:\/\/(www\.)?/, '')}</a> <span className="muted">{f.error}</span></p>)}
        </details>
      )}

      {adding && <AddReels busy={!!busy} failed={failed} run={run} onClose={() => setAdding(false)} start={view === 'styles' ? 'styles' : 'reels'} onQueued={(n, what) => (setBusy({step: `Queued ${n} ${what}${n === 1 ? '' : 's'}`}), setView(what === 'image' ? 'styles' : 'reels'), setAdding(false))} />}
      {view === 'styles' && sidx >= 0 && (
        <StyleModal
          card={shownStyles[sidx]}
          onClose={() => setOpen(null)}
          onPrev={sidx > 0 ? () => setOpen(shownStyles[sidx - 1].id) : undefined}
          onNext={sidx < shownStyles.length - 1 ? () => setOpen(shownStyles[sidx + 1].id) : undefined}
          onTier={(t) => setTier(shownStyles[sidx].id, t)}
          onRemove={() => remove(shownStyles[sidx].id)}
        />
      )}
      {view === 'reels' && open && idx >= 0 && (
        <ReelModal
          card={shown[idx]}
          onClose={() => setOpen(null)}
          onPrev={idx > 0 ? () => setOpen(shown[idx - 1].id) : undefined}
          onNext={idx < shown.length - 1 ? () => setOpen(shown[idx + 1].id) : undefined}
          onTier={(t) => setTier(shown[idx].id, t)}
          onRemove={() => remove(shown[idx].id)}
        />
      )}
    </div>
  );
}

function AddReels({busy, failed, run, start, onClose, onQueued}: {busy: boolean; failed: {url: string}[]; run: Run; start: 'reels' | 'styles'; onClose: () => void; onQueued: (n: number, what: 'reel' | 'image') => void}) {
  const [what, setWhat] = useState(start);
  const [images, setImages] = useState<PastedImage[]>([]);
  const [note, setNote] = useState('');
  const [hot, setHot] = useState(false);
  const take = async (files: File[]) => {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    const read = await Promise.all(imgs.map(readImage));
    setImages((x) => [...x, ...read].slice(0, 40));
  };
  const goImages = async (opts: {data?: PastedImage[]; pick?: boolean}) => {
    const r = await run(call<{queued: number} | null>('taste:add-images', {...opts, tier: tier || null, note: note.trim() || undefined}));
    if (r) onQueued(r.queued, 'image');
  };
  const [text, setText] = useState('');
  const [tier, setTier] = useState<'' | 'S' | 'A' | 'B'>('S');
  const [cookies, setCookies] = useState('');
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const links = (text.match(/https?:\/\/\S+/g) ?? []).length;
  const go = async (opts: {text?: string; pick?: boolean}) => {
    const r = await run(call<{queued: number} | null>('taste:ingest', {...opts, tier: tier || null, cookies: cookies || null}));
    if (r) onQueued(r.queued, 'reel');
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body tb-add" onClick={(e) => e.stopPropagation()} onPaste={(e) => {
        const files = [...e.clipboardData.files];
        if (files.some((f) => f.type.startsWith('image/'))) (e.preventDefault(), setWhat('styles'), take(files));
      }}>
        <div className="row"><h2>Add references</h2><span className="spacer" /><button className="icon" onClick={onClose} title="Close"><Icon name="x" /></button></div>
        <div className="tb-seg"><button className={what === 'reels' ? 'on' : ''} onClick={() => setWhat('reels')}>Reels</button><button className={what === 'styles' ? 'on' : ''} onClick={() => setWhat('styles')}>Style images</button></div>
        {what === 'styles' ? <>
          <p className="muted small">Screenshots of a font, a text style, an effect or a colour look. Each is read into a card with the closest fonts, the palette and a rebuild recipe, and agents see the image.</p>
          <div className={`tb-drop ${hot ? 'hot' : ''}`} tabIndex={0} onDragOver={(e) => (e.preventDefault(), e.stopPropagation(), setHot(true))} onDragLeave={() => setHot(false)} onDrop={(e) => (e.preventDefault(), e.stopPropagation(), setHot(false), take([...e.dataTransfer.files]))}>
            {images.length ? <div className="tb-drop-grid">{images.map((im, i) => <figure key={i}><img src={`data:${im.type};base64,${im.base64}`} alt={im.name} /><button onClick={() => setImages(images.filter((_, j) => j !== i))} title="Remove"><Icon name="x" size={10} /></button></figure>)}</div> : <><Icon name="image" size={22} /><b>Paste (⌘V) or drop images here</b></>}
          </div>
          <input className="tb-note" placeholder="Optional: what to take from them, e.g. the chrome text on the hook word" value={note} onChange={(e) => setNote(e.target.value)} />
          <div className="tb-add-opts"><label><span>Rate them</span><div className="tb-seg">{(['S', 'A', 'B', ''] as const).map((t) => <button key={t || 'none'} className={tier === t ? 'on' : ''} onClick={() => setTier(t)}>{t || 'None'}</button>)}</div></label></div>
          <div className="row tb-add-actions">
            <button className="ghost" disabled={busy} onClick={() => goImages({pick: true})}><Icon name="upload" /> Choose files…</button>
            <span className="spacer" />
            <button className="primary" disabled={!images.length || busy} onClick={() => goImages({data: images})}><Icon name="sparkles" /> Study {images.length || ''} image{images.length === 1 ? '' : 's'}</button>
          </div>
        </> : <>
        <p className="muted small">Paste links from Instagram, TikTok or YouTube Shorts. Each reel is downloaded, measured, transcribed and read into a story card; only the card and one still are kept.</p>
        <textarea autoFocus rows={7} placeholder={'https://www.instagram.com/reel/…\nhttps://www.instagram.com/reel/…'} value={text} onChange={(e) => setText(e.target.value)} />
        <div className="tb-add-opts">
          <label><span>Rate them</span>
            <div className="tb-seg">{(['S', 'A', 'B', ''] as const).map((t) => <button key={t || 'auto'} className={tier === t ? 'on' : ''} onClick={() => setTier(t)}>{t || 'Auto'}</button>)}</div>
          </label>
          <label title="Instagram blocks some downloads without a login: read it from your own browser"><span>Instagram login from</span>
            <select value={cookies} onChange={(e) => setCookies(e.target.value)}>{BROWSERS.map((b) => <option key={b} value={b}>{b || 'none (try without)'}</option>)}</select>
          </label>
        </div>
        <div className="row tb-add-actions">
          <button className="ghost" disabled={busy} onClick={() => go({pick: true})} title="Instagram: Settings → Your activity → Download your information (JSON), then pick saved_posts.json"><Icon name="upload" /> Instagram export…</button>
          {failed.length > 0 && <button className="ghost" disabled={busy} onClick={() => go({text: failed.map((f) => f.url).join('\n')})}><Icon name="retry" size={13} /> Retry {failed.length} failed</button>}
          <span className="spacer" />
          <button className="primary" disabled={!links || busy} onClick={() => go({text})}><Icon name="sparkles" /> Study {links || ''} reel{links === 1 ? '' : 's'}</button>
        </div>
        </>}
      </div>
    </div>
  );
}

function StyleModal({card: c, onClose, onPrev, onNext, onTier, onRemove}: {card: StyleCard; onClose: () => void; onPrev?: () => void; onNext?: () => void; onTier: (t: string | null) => void; onRemove: () => void}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && onPrev) onPrev();
      else if (e.key === 'ArrowRight' && onNext) onNext();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onPrev, onNext, onClose]);
  return (
    <div className="modal tb-modal-wrap" onClick={onClose}>
      {onPrev && <button className="tb-nav prev" onClick={(e) => (e.stopPropagation(), onPrev())} title="Previous (←)"><Icon name="chevronLeft" /></button>}
      <div className="tb-modal style" onClick={(e) => e.stopPropagation()}>
        <div className="tb-style-media">{c.poster && <img src={c.poster} alt={c.title} />}</div>
        <div className="tb-modal-body">
          <header className="tb-modal-head">
            <div><div className="tb-meta"><span className="tb-chip">{c.kind}</span></div><h2>{c.title}</h2><p className="muted">{c.summary}</p></div>
            <button className="icon" onClick={onClose} title="Close (Esc)"><Icon name="x" /></button>
          </header>
          <div className="tb-rate"><span className="muted small">Your rating</span><div className="tb-seg">{(['S', 'A', 'B'] as const).map((x) => <button key={x} className={c.tier === x ? 'on' : ''} onClick={() => onTier(c.tier === x ? null : x)}>{x}</button>)}</div></div>
          {c.fonts.length > 0 && <section className="tb-sec"><h4>Fonts</h4>{c.fonts.map((f, i) => <p key={i} className="small"><b>{f.role}</b> <span className="muted">{f.looksLike}</span><br />{f.closest.map((x) => <span key={x} className="trait" style={{fontFamily: x}}>{x}</span>)}</p>)}</section>}
          <section className="tb-sec"><h4>Look</h4><dl className="tb-dl"><dt>Text</dt><dd>{c.treatment}</dd><dt>Effect</dt><dd>{c.effect}</dd><dt>Use for</dt><dd>{c.useFor}</dd><dt>Avoid</dt><dd>{c.avoid}</dd></dl><div className="tb-swatches big">{c.palette.map((p) => <span key={p}><i style={{background: p}} />{p}</span>)}</div></section>
          <section className="tb-sec"><h4>How to rebuild it</h4><ol className="tb-recipe">{c.recipe.map((r, i) => <li key={i}>{r}</li>)}</ol></section>
          {c.note && <p className="small"><span className="muted">Your note</span> {c.note}</p>}
          <footer className="row tb-modal-foot"><span className="spacer" /><button className="ghost small danger" onClick={onRemove}><Icon name="trash" size={13} /> Remove</button></footer>
        </div>
      </div>
      {onNext && <button className="tb-nav next" onClick={(e) => (e.stopPropagation(), onNext())} title="Next (→)"><Icon name="chevronRight" /></button>}
    </div>
  );
}

function ReelModal({card: c, onClose, onPrev, onNext, onTier, onRemove}: {card: TasteCard; onClose: () => void; onPrev?: () => void; onNext?: () => void; onTier: (t: string | null) => void; onRemove: () => void}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && onPrev) onPrev();
      else if (e.key === 'ArrowRight' && onNext) onNext();
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onPrev, onNext]);
  const [frames, setFrames] = useState<{at: number; label: string; src: string}[]>([]);
  const [shot, setShot] = useState<number | null>(null);
  useEffect(() => {
    setFrames([]);
    setShot(null);
    let live = true;
    call<{at: number; label: string; src: string}[]>('taste:frames', c.id).then((f) => live && setFrames(f), () => {});
    return () => void (live = false);
  }, [c.id]);
  const near = (t: number) => frames.reduce((b, f, i) => (Math.abs(f.at - t) < Math.abs(frames[b].at - t) ? i : b), 0);
  const big = shot != null ? frames[shot] : null;
  const dur = c.measured?.duration ?? Math.max(1, ...(c.story?.beats ?? []).map((b) => b.at + 1));
  const pos = (t: number) => `${Math.min(100, Math.max(0, (t / dur) * 100))}%`;
  const t = tierOf(c);
  return (
    <div className="modal tb-modal-wrap" onClick={onClose}>
      {onPrev && <button className="tb-nav prev" onClick={(e) => (e.stopPropagation(), onPrev())} title="Previous (←)"><Icon name="chevronLeft" /></button>}
      <div className="tb-modal" onClick={(e) => e.stopPropagation()}>
        <div className="tb-modal-media" style={big ? {backgroundImage: `url("${big.src}")`} : c.poster ? {backgroundImage: `url("${c.poster}")`} : undefined}>
          {big && <div className="tb-shot-cap"><span className="tb-mono">{big.at}s</span> {big.label}</div>}
          <div className="tb-modal-media-shade">
            {c.craft?.palette?.length ? <div className="tb-palette">{c.craft.palette.map((p) => <i key={p} style={{background: p}} title={p} />)}</div> : null}
          </div>
        </div>
        <div className="tb-modal-body">
          <header className="tb-modal-head">
            <div>
              <div className="tb-meta">
                <span className="tb-chip">{c.story?.archetype}</span>
                <span className="tb-chip ghost">{c.niche}</span>
                {c.creator && <span className="muted tiny">@{c.creator}</span>}
              </div>
              <h2>{c.title}</h2>
              <p className="muted">{c.summary}</p>
            </div>
            <button className="icon" onClick={onClose} title="Close (Esc)"><Icon name="x" /></button>
          </header>

          <div className="tb-rate">
            <span className="muted small">Your rating</span>
            <div className="tb-seg">
              {(['S', 'A', 'B'] as const).map((x) => <button key={x} className={`${c.tier === x ? 'on' : ''} ${!c.tier && t === x ? 'guess' : ''}`} onClick={() => onTier(c.tier === x ? null : x)}>{x}</button>)}
            </div>
            {!c.tier && t && <span className="muted tiny">analyst guessed {t}</span>}
          </div>

          {c.story && (
            <section className="tb-sec">
              <div className="tb-hook">
                <em>{c.story.hook.type} hook · {c.story.hook.at}s · {c.story.hook.mode}</em>
                <blockquote>{c.story.hook.line}</blockquote>
                <p className="muted small">{c.story.premise}</p>
              </div>
            </section>
          )}

          {c.story && c.story.beats.length > 0 && (
            <section className="tb-sec">
              <h4>Story</h4>
              <div className="tb-timeline">
                <div className="tb-track">
                  {c.story.emotion?.length > 1 && (
                    <svg className="tb-curve" viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden>
                      <polyline points={c.story.emotion.map((e) => `${(e.at / dur) * 100},${30 - e.intensity * 26}`).join(' ')} />
                    </svg>
                  )}
                  {c.story.beats.map((b, i) => <i key={i} className={`tb-tick ${frames.length ? 'live' : ''}`} style={{left: pos(b.at), background: BEAT_HUE[b.name]}} title={`${b.at}s ${b.name}`} onClick={() => frames.length && setShot(near(b.at))} />)}
                  {big && <i className="tb-playhead" style={{left: pos(big.at)}} />}
                  {(c.measured?.drops ?? []).map((d, i) => <i key={`d${i}`} className="tb-drop" style={{left: pos(d)}} title={`music drop ${d}s`} />)}
                </div>
                <div className="tb-scale"><span>0s</span><span>{Math.round(dur)}s</span></div>
              </div>
              {frames.length > 0 && (
                <div className="tb-strip" role="list">
                  {frames.map((f, i) => (
                    <button key={i} role="listitem" className={`tb-frame ${shot === i ? 'on' : ''}`} onClick={() => setShot(shot === i ? null : i)} title={f.label}>
                      <img src={f.src} alt={f.label} loading="lazy" />
                      <span><b style={{color: BEAT_HUE[f.label.split(':')[0]] ?? 'var(--muted)'}}>{f.label.split(':')[0]}</b> {f.at}s</span>
                    </button>
                  ))}
                </div>
              )}
              <ol className="tb-beats">
                {c.story.beats.map((b, i) => (
                  <li key={i}>
                    <span className="tb-beat-dot" style={{background: BEAT_HUE[b.name]}} />
                    <span className="tb-mono">{b.at}s</span>
                    <div><b>{b.name}</b> {b.line && <span>“{b.line}”</span>}<p className="muted">{b.visual}{b.intent ? ` · ${b.intent}` : ''}</p></div>
                  </li>
                ))}
              </ol>
              {c.story.loops.length > 0 && <div className="tb-loops">{c.story.loops.map((l, i) => <span key={i} className="tb-loop">? {l.question} <em>{l.opensAt}s → {l.closesAt ?? 'open'}{l.closesAt != null ? 's' : ''}</em></span>)}</div>}
              <p className="small"><span className="muted">Payoff</span> {c.story.payoff.what} <span className="tb-mono">{c.story.payoff.at}s</span>{c.story.payoff.pictureAndSoundPeak ? ' · picture and sound peak together' : ''} · <span className="muted">ends</span> {c.story.ending}</p>
            </section>
          )}

          {c.measured && (
            <section className="tb-sec tb-numbers">
              {[['Length', `${c.measured.duration}s`], ['Cuts', c.measured.cuts], ['Avg shot', `${c.measured.avgShot}s`], ['First cut', secs(c.measured.hookFirstCut)], ['On beat', c.measured.onBeatPct != null ? `${c.measured.onBeatPct}%` : '–'], ['BPM', c.measured.bpm ?? '–'], ['Words/s', c.measured.wordsPerSec || '–']].map(([k, v]) => <div key={k as string}><b>{v}</b><em>{k}</em></div>)}
            </section>
          )}

          {c.craft && (
            <section className="tb-sec">
              <h4>Craft</h4>
              <div className="traits">{c.craft.techniques.map((x) => <span key={x} className="trait">{x}</span>)}</div>
              <dl className="tb-dl">
                <dt>Type</dt><dd>{c.craft.typography}</dd>
                <dt>Motion</dt><dd>{c.craft.motion}</dd>
                <dt>Colour</dt><dd>{c.craft.color}</dd>
                <dt>Music</dt><dd>{c.craft.sound.music}</dd>
                <dt>SFX</dt><dd>{c.craft.sound.sfx}</dd>
              </dl>
              {c.links && c.links.length > 0 && (
                <div className="tb-links">{c.links.map((l, i) => <span key={i}><b style={{color: BEAT_HUE[l.beat]}}>{l.beat}</b> <span className="tb-mono">{l.at}s</span> {l.technique}{l.sound ? ` + ${l.sound}` : ''}</span>)}</div>
              )}
            </section>
          )}

          <section className="tb-sec tb-why"><h4>Why it works</h4><p>{c.whyItWorks}</p></section>
          {c.type && (
            <section className="tb-sec"><h4>Type</h4>
              <p>{c.type.rules}</p>
              <div className="tb-meta">{c.type.faces.map((f, i) => <span key={i} className="tb-chip" title={f.look}>{f.role}: {f.closest}</span>)}</div>
              {c.playfulness && <p className="muted">{c.playfulness}</p>}
            </section>
          )}
          {!!c.moves?.length && (
            <section className="tb-sec"><h4>Moves {c.moves.length}</h4>
              <div className="tb-moves">
                {c.moves.map((m, i) => (
                  <details key={i} className={m.gap ? 'gap' : ''}>
                    <summary><em>{m.at}s</em><span className="tb-chip ghost">{m.kind}</span><b>{m.name}</b>{m.signature && <span className="tb-chip">signature</span>}{m.gap && <span className="tb-chip">not built yet</span>}</summary>
                    <p>{m.what}</p>
                    <p className="muted">How: {m.how}</p>
                    <p className="muted">{m.gap ? `Missing: ${m.gap}` : `Build: ${m.build}`}</p>
                  </details>
                ))}
              </div>
            </section>
          )}

          {c.script && c.script.length > 0 && (
            <details className="tb-sec"><summary><h4>Script</h4></summary>{c.script.map((l, i) => <p key={i} className="small"><span className="tb-mono">{l.at}s</span> {l.text}</p>)}</details>
          )}

          <footer className="row tb-modal-foot">
            {c.url && <button className="ghost small" onClick={() => call('open:external', c.url)}><Icon name="external" size={13} /> Open the reel</button>}
            <span className="spacer" />
            <button className="ghost small danger" onClick={onRemove}><Icon name="trash" size={13} /> Remove</button>
          </footer>
        </div>
      </div>
      {onNext && <button className="tb-nav next" onClick={(e) => (e.stopPropagation(), onNext())} title="Next (→)"><Icon name="chevronRight" /></button>}
    </div>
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
  const libPage = useInfinite(shown, 60, `${q}|${source}`);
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
        <Pack icon="sparkles" title="Storyforge presets" note="Ships with the app" count={counts.preset} on={source === 'preset'} onClick={() => setSource(source === 'preset' ? 'all' : 'preset')} />
        <Pack icon="film" title="prompt-motion.com" note={counts['prompt-motion'] ? 'Synced to this Mac' : 'Not synced yet'} count={counts['prompt-motion']} on={source === 'prompt-motion'} onClick={() => setSource(source === 'prompt-motion' ? 'all' : 'prompt-motion')}
          action={<button className="ghost small" disabled={!!sync} onClick={(e) => (e.stopPropagation(), doSync())}><Icon name="retry" size={13} /> {sync ? `Syncing ${sync.done}/${sync.total || '…'}` : counts['prompt-motion'] ? 'Re-sync' : 'Sync now'}</button>} />
        <Pack icon="image" title="My styles" note="Written by Scout" count={counts.reference} on={source === 'reference'} onClick={() => setSource(source === 'reference' ? 'all' : 'reference')} />
      </div>
      <div className="sp-toolbar">
        <b>{source === 'all' ? 'All entries' : source === 'preset' ? 'Presets' : source === 'reference' ? 'My styles' : 'prompt-motion'}</b>
        <span className="muted small">{shown.length}</span>
        <span className="spacer" />
        <label className="search"><Icon name="search" size={14} /><input placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      </div>
      <div className="proj-grid dense">
        {libPage.shown.map((i) => (
          <button key={i.id} className="proj-card" onClick={() => setDetail(i)}>
            <LibThumb item={i} />
            <div className="proj-meta">
              <b className="ellipsis">{i.title}</b>
              <span>{i.kind === 'skill' ? 'Skill · ' : ''}{i.source === 'preset' ? 'Preset' : i.source === 'reference' ? i.creator : i.creator ?? 'prompt-motion'}</span>
            </div>
          </button>
        ))}
      </div>
      {libPage.sentinel}
      <p className="muted tiny">prompt-motion entries belong to their creators. They stay on this Mac with credit links, and are never bundled into the app.</p>
      {detail && (
        <div className="modal" onClick={() => setDetail(null)}>
          <div className="modal-body wide" onClick={(e) => e.stopPropagation()}>
            <div className="row"><h2 className="ellipsis">{detail.title}</h2><span className="spacer" /><button className="icon" onClick={() => setDetail(null)}><Icon name="x" size={14} /></button></div>
            {detail.preview ? <video className="detail-video" src={detail.preview} poster={detail.poster} autoPlay muted loop controls /> : detail.poster && <img loading="lazy" className="detail-video" src={detail.poster} alt="" />}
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

const Pack = ({title, note, count, on, onClick, action, icon = 'layers'}: {title: string; note: string; count: number; on: boolean; onClick: () => void; action?: React.ReactNode; icon?: IconName}) => (
  <div className={`pack ${on ? 'on' : ''}`} onClick={onClick} role="button">
    <span className="pack-ico"><Icon name={icon} size={16} /></span>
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
      {i.thumb || i.poster ? <img src={i.thumb ?? i.poster} alt="" loading="lazy" /> : <PresetArt item={i} size={34} />}
      {hover && i.preview && <video src={i.preview} autoPlay muted loop playsInline />}
      {i.palette && <span className="swatches">{i.palette.slice(0, 6).map((c) => <i key={c} style={{background: c}} />)}</span>}
    </div>
  );
}

type UserFont = {name: string; file: string; size: number; preview: string | null};
// Fonts: the curated set by mood, and the user's own files (TTF, OTF, WOFF), previewed in their own type.
function Fonts({run, toast}: {run: Run; toast: Toast}) {
  const [data, setData] = useState<{groups: Record<string, string[]>; user: UserFont[]} | null>(null);
  const [sample, setSample] = useState('The quick reel jumps over the lazy feed');
  const load = () => call<{groups: Record<string, string[]>; user: UserFont[]}>('fonts:list').then(setData, () => {});
  useEffect(() => void load(), []);
  // register each user font under its own name so the rows can show it
  useEffect(() => {
    for (const f of data?.user ?? []) if (f.preview) new FontFace(`sf-${f.file}`, `url(${f.preview})`).load().then((ff) => document.fonts.add(ff), () => {});
  }, [data]);
  const add = async () => {
    const names = await run(call<string[]>('fonts:add'));
    if (names?.length) (toast(`Added ${names.join(', ')}. Agents can use ${names.length === 1 ? 'it' : 'them'} now.`, 'info'), load());
  };
  return (
    <>
      <p className="sp-note"><Icon name="type" size={13} /> Agents pick type by the mood of the video from these groups. Fonts you add work in every project: in titles, captions and motion graphics. Check a font's licence before using it commercially.</p>
      <div className="space-add">
        <input value={sample} onChange={(e) => setSample(e.target.value)} placeholder="Preview text" />
        <button className="primary" onClick={add}><Icon name="plus" /> Add font files</button>
      </div>
      <h3 className="font-h">Your fonts</h3>
      {data?.user.length ? (
        <div className="font-list">
          {data.user.map((f) => (
            <div key={f.file} className="font-row">
              <div className="font-meta"><b>{f.name}</b><span className="muted small">{f.file} · {(f.size / 1024).toFixed(0)} KB</span></div>
              <span className="font-sample" style={{fontFamily: `"sf-${f.file}"`}}>{sample}</span>
              <button className="icon" title="Remove" onClick={async () => (await run(call('fonts:remove', f.file)), load())}><Icon name="trash" size={14} /></button>
            </div>
          ))}
        </div>
      ) : <p className="muted small">None yet. Add TTF, OTF or WOFF files (for example from Fontshare or Google Fonts).</p>}
      {data && Object.entries(data.groups).map(([g, list]) => (
        <div key={g} className="font-group">
          <h3 className="font-h">{g}</h3>
          <div className="font-chips">{list.map((f) => <span key={f}>{f}</span>)}</div>
        </div>
      ))}
    </>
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
      <p className="sp-note"><Icon name="lock" size={13} /> Storyforge ships with its own skills. Add any Claude skill from GitHub or a folder with a SKILL.md. Only add skills you trust: agents follow them.</p>
      <div className="space-add">
        <input placeholder="https://github.com/owner/repo or a /tree/main/skills/name link" value={repo} onChange={(e) => setRepo(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && repo.trim() && add(call('skills:add-repo', repo.trim()))} />
        <button className="primary" disabled={!repo.trim() || busy} onClick={() => add(call('skills:add-repo', repo.trim()))}><Icon name="download" /> {busy ? 'Installing…' : 'Install'}</button>
        <button className="ghost" disabled={busy} onClick={() => add(call('skills:add-folder'))}><Icon name="folder" /> Folder</button>
      </div>
      <div className="skill-list">
        {[...skills].sort((a, b) => Number(!!b.roles?.length) - Number(!!a.roles?.length)).map((k) => (
          <div key={k.id} className={`skill-row ${k.enabled ? '' : 'off'}`}>
            <label className="switch" title={k.enabled ? (k.roles?.includes('all') ? 'On for every agent' : k.roles?.length ? `On for: ${k.roles.join(', ')}` : 'On, but no agent is offered it') : 'Off'}><input type="checkbox" checked={k.enabled} onChange={async (e) => (await run(call('skills:toggle', k.id, e.target.checked)), load())} /><i /></label>
            <span className="skill-ico"><Icon name={k.builtin ? 'sparkles' : 'download'} size={14} /></span>
            <div className="skill-text">
              <b>{k.name}</b> {k.builtin ? <span className="tag-soft">Built in</span> : <span className="tag-soft">Added</span>}
              <span className="muted small">{k.description}</span>
              <span className="skill-roles">{k.roles?.includes('all') ? <em>Every agent</em> : k.roles?.length ? k.roles.map((r) => <em key={r} style={{['--c' as any]: agentColor(r)}}>{r}</em>) : <em className="none" title="Built for a pipeline Storyforge doesn't use (HyperFrames HTML video, GSAP, project setup), so no agent loads it and it costs nothing">Not used by agents</em>}</span>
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
  const [form, setForm] = useState<CustomAgent | 'new' | null>(null);
  const load = () => call<Settings>('settings:get').then(setSettings);
  useEffect(() => {
    load();
    window.addEventListener('vs-settings', load);
    return () => window.removeEventListener('vs-settings', load);
  }, []);
  if (!settings) return null;
  const team = teamOf(settings);
  const member = team.find((m) => m.key === open);
  const groups: {title: string; blurb: string; keys: string[]}[] = [
    {title: 'Core team', blurb: 'Call them from the agent box', keys: ['orchestrator', 'director', 'visual', 'editor', 'scout', 'slop']},
    {title: 'Music team', blurb: 'The Director sends them the soundtrack', keys: ['music', 'soundtrack']},
    {title: 'Behind the scenes', blurb: 'Started by the others when needed', keys: ['builder', 'reviewer', 'specialist']},
  ];
  const mine = team.filter((m) => m.custom);
  const card = (m: Member) => {
    const custom = m.custom ? settings.customAgents.find((a) => a.name === m.name) : undefined;
    return <CrewCard key={m.key} member={m} model={custom ? custom.model : settings.models[m.role]} capabilities={custom?.capabilities} rules={!m.custom && !!settings.rules?.[m.role]} onOpen={() => setOpen(m.key)} onEdit={custom ? () => setForm(custom) : undefined} />;
  };
  return (
    <>
      {groups.map((g) => (
        <section key={g.title} className="cc-group">
          <h3>{g.title}<span>{g.blurb}</span></h3>
          <div className="cc-grid">{g.keys.map((k) => team.find((m) => m.key === k)).filter((m): m is Member => !!m).map(card)}</div>
        </section>
      ))}
      <section className="cc-group">
        <h3>Your agents<span>{mine.length ? `${mine.length} saved, available in every project` : 'Make your own specialists'}</span></h3>
        <div className="cc-grid">
          {mine.map(card)}
          <NewAgentCard onClick={() => setForm('new')} />
        </div>
      </section>
      {member && (
        <div className="modal" onClick={() => setOpen(null)}>
          <div onClick={(e) => e.stopPropagation()}><Card inline member={member} busy={[]} settings={settings} run={run} onClose={() => setOpen(null)} /></div>
        </div>
      )}
      {form && (
        <AgentForm
          key={form === 'new' ? 'new' : form.name}
          initial={form === 'new' ? '' : form.name}
          instructionsInit={form === 'new' ? '' : form.instructions}
          capsInit={form === 'new' ? undefined : form.capabilities}
          title={form === 'new' ? 'New agent' : `Edit @${form.name}`}
          note={form === 'new' ? undefined : 'Changes apply everywhere this agent is used: every project, pipeline and the @ box.'}
          models={settings.available}
          defaultModel={form === 'new' ? settings.models.editor : form.model}
          run={run}
          onClose={async (name) => {
            const was = form === 'new' ? null : form.name;
            setForm(null);
            if (name && was && was !== name) await call('agents:delete', was).catch(() => {});
            if (name) window.dispatchEvent(new Event('vs-settings'));
          }}
        />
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

const KIND_ICON: Record<string, IconName> = {start: 'play', tool: 'sliders', note: 'message', edit: 'scissors', done: 'check', error: 'x', export: 'download', restore: 'history'};

// The action directory: every step agents took (and your own edits), newest first, across projects.
function Actions() {
  const [items, setItems] = useState<Action[] | null>(null);
  const [facets, setFacets] = useState<{projects: string[]; agents: string[]}>({projects: [], agents: []});
  const [filter, setFilter] = useState({project: '', agent: '', kind: '', q: ''});
  const [more, setMore] = useState(true);
  const [paging, setPaging] = useState(false);
  const load = (before?: number) => {
    if (before) setPaging(true);
    return call<Action[]>('space:actions', {...filter, before}).then((l) => {
      setItems((cur) => (before && cur ? [...cur, ...l] : l));
      setMore(l.length >= 300);
    }).finally(() => setPaging(false));
  };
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
  const stats = useMemo(() => {
    const l = items ?? [];
    const agents = l.filter((a) => a.role !== 'user');
    const runs = l.filter((a) => a.kind === 'done' || a.kind === 'error');
    // busiest agents and the last 14 days of activity (failures stacked on top)
    const by = new Map<string, {n: number; role: string}>();
    for (const a of agents) by.set(a.agent, {n: (by.get(a.agent)?.n ?? 0) + 1, role: a.role});
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const days = Array.from({length: 14}, (_, i) => ({t: start.getTime() - (13 - i) * 864e5, n: 0, bad: 0}));
    for (const a of l) {
      const d = days.find((x) => a.at >= x.t && a.at < x.t + 864e5);
      if (d) (d.n++, a.kind === 'error' && d.bad++);
    }
    return {
      agents: by.size,
      edits: l.filter((a) => a.kind === 'edit').length,
      errors: l.filter((a) => a.kind === 'error').length,
      success: runs.length ? Math.round((runs.filter((a) => a.kind === 'done').length / runs.length) * 100) : null,
      cost: l.reduce((n, a) => n + (a.cost ?? 0), 0),
      top: [...by].sort((a, b) => b[1].n - a[1].n).slice(0, 5),
      days,
      kinds: l.reduce((m, a) => ((m[a.kind] = (m[a.kind] ?? 0) + 1), m), {} as Record<string, number>),
    };
  }, [items]);
  const set = (k: keyof typeof filter) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setFilter({...filter, [k]: e.target.value});
  const any = filter.project || filter.agent || filter.kind || filter.q;
  const peak = Math.max(1, ...stats.days.map((d) => d.n));
  const topMax = Math.max(1, ...stats.top.map(([, v]) => v.n));
  const colorOf = (a: {agent: string; role: string}) => (a.role === 'user' ? '#8d8d95' : agentColor(a.agent.replace(/\s.*$/, '')));
  const tiles: {icon: IconName; value: string; label: string; tone?: 'bad' | 'ok'}[] = [
    {icon: 'history', value: `${(items?.length ?? 0).toLocaleString()}${more ? '+' : ''}`, label: 'Actions loaded'},
    {icon: 'smile', value: String(stats.agents), label: 'Agents active'},
    {icon: 'scissors', value: stats.edits.toLocaleString(), label: 'Timeline edits'},
    {icon: stats.errors ? 'x' : 'check', value: stats.success === null ? '—' : `${stats.success}%`, label: stats.errors ? `Success · ${stats.errors} failed` : 'Success rate', tone: stats.success !== null && stats.success < 80 ? 'bad' : stats.success !== null ? 'ok' : undefined},
    {icon: 'chart', value: stats.cost ? `$${stats.cost.toFixed(2)}` : '—', label: 'Equivalent cost'},
  ];
  return (
    <div className="acts">
      <div className="acts-tiles">
        {tiles.map((t) => (
          <div key={t.label} className={`acts-tile ${t.tone ?? ''}`}>
            <span className="acts-tile-ico"><Icon name={t.icon} size={14} /></span>
            <b>{t.value}</b>
            <span>{t.label}</span>
          </div>
        ))}
      </div>

      {!!items?.length && (
        <div className="acts-overview">
          <div className="acts-card">
            <div className="acts-card-head"><b>Activity</b><span>last 14 days</span></div>
            <div className="acts-chart">
              {stats.days.map((d) => (
                <div key={d.t} className="acts-bar" title={`${new Date(d.t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})}: ${d.n} action${d.n === 1 ? '' : 's'}${d.bad ? `, ${d.bad} failed` : ''}`}>
                  <span className="acts-bar-col" style={{height: `${(d.n / peak) * 100}%`}}>
                    {d.bad > 0 && <i style={{height: `${(d.bad / d.n) * 100}%`}} />}
                  </span>
                  <em>{new Date(d.t).toLocaleDateString(undefined, {weekday: 'narrow'})}</em>
                </div>
              ))}
            </div>
          </div>
          <div className="acts-card">
            <div className="acts-card-head"><b>Busiest agents</b><span>by actions</span></div>
            <div className="acts-top">
              {stats.top.map(([name, v]) => (
                <button key={name} className={`acts-top-row ${filter.agent === name ? 'on' : ''}`} style={{['--c' as any]: colorOf({agent: name, role: v.role})}} onClick={() => setFilter({...filter, agent: filter.agent === name ? '' : name})} title={`Show only ${name}`}>
                  <Avatar agent={{name: name.replace(/\s.*$/, ''), role: v.role as Agent['role'], color: colorOf({agent: name, role: v.role}), status: 'done'}} size={22} />
                  <span className="acts-top-name">{name}</span>
                  <span className="acts-top-bar"><i style={{width: `${(v.n / topMax) * 100}%`}} /></span>
                  <em>{v.n}</em>
                </button>
              ))}
              {!stats.top.length && <p className="muted small">Only your own edits so far.</p>}
            </div>
          </div>
        </div>
      )}

      <div className="acts-filters">
        <label className="acts-search"><Icon name="search" size={14} /><input placeholder="Search what agents did" value={filter.q} onChange={set('q')} />{filter.q && <button className="icon" onClick={() => setFilter({...filter, q: ''})}><Icon name="x" size={12} /></button>}</label>
        <select value={filter.project} onChange={set('project')}><option value="">All projects</option>{facets.projects.map((p) => <option key={p}>{p}</option>)}</select>
        <select value={filter.agent} onChange={set('agent')}><option value="">All agents</option>{facets.agents.map((p) => <option key={p}>{p}</option>)}</select>
        {any && <button className="ghost small acts-clear" onClick={() => setFilter({project: '', agent: '', kind: '', q: ''})}><Icon name="x" size={12} /> Clear</button>}
      </div>
      <div className="acts-chips">
        <button className={!filter.kind ? 'on' : ''} onClick={() => setFilter({...filter, kind: ''})}>All</button>
        {Object.entries(KIND).map(([k, v]) => (
          <button key={k} className={`k-${k} ${filter.kind === k ? 'on' : ''}`} onClick={() => setFilter({...filter, kind: filter.kind === k ? '' : k})}>
            <Icon name={KIND_ICON[k] ?? 'chevronRight'} size={11} />{v}{!filter.kind && stats.kinds[k] ? <em>{stats.kinds[k]}</em> : null}
          </button>
        ))}
      </div>

      {items === null ? <p className="muted">Loading…</p> : !items.length ? <Empty icon="history" title={any ? 'Nothing matches' : 'No actions yet'} text={any ? 'Try another filter.' : 'When agents work in a project, every step they take shows up here.'} /> : (
        <div className="acts-log">
          {groups.map(([d, list]) => (
            <section key={d}>
              <h3 className="acts-day"><span>{d}</span><em>{list.length} action{list.length === 1 ? '' : 's'}</em></h3>
              <div className="acts-list">
                {list.map((a, i) => (
                  <div key={`${a.at}-${i}`} className={`acts-row k-${a.kind}`} style={{['--c' as any]: colorOf(a)}}>
                    <span className="acts-time">{clock(a.at)}</span>
                    <span className="acts-who" title={a.role}>
                      <span className="acts-badge">{a.role === 'user' ? <Icon name="cursor" size={10} /> : a.agent.slice(0, 1).toUpperCase()}</span>
                      <span className="acts-who-name">{a.agent}{a.parent && <em> via {a.parent}</em>}</span>
                    </span>
                    <span className="acts-kind"><Icon name={KIND_ICON[a.kind] ?? 'chevronRight'} size={11} />{KIND[a.kind] ?? a.kind}</span>
                    <span className="acts-detail" title={a.detail}>{a.detail}</span>
                    <span className="acts-proj" title={a.project ?? 'Space'}>{a.project ?? 'Space'}</span>
                  </div>
                ))}
              </div>
            </section>
          ))}
          <Sentinel active={more} loading={paging} onVisible={() => load(items.at(-1)?.at)} />
        </div>
      )}
    </div>
  );
}
