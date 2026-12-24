import React, {lazy, Suspense, useEffect, useRef, useState} from 'react';
import {call, Commit, modelLabel, Role, ROLE_NAME, saveSettings, Settings} from '../api';
import {ContextMenu, MenuState} from './ContextMenu';
import higgsfieldIcon from '../assets/higgsfield.svg';
import {Icon, IconName} from './Icon';
import type {SpaceTab} from './Space';
// the Space is only needed on the home screen's Space view: its code loads the first time it opens
const Space = lazy(() => import('./Space').then((m) => ({default: m.Space})));
import {useInfinite} from './Virtual';

export type ProjectInfo = {name: string; title: string; modified: number; clips: number; scenes: string[]; seconds: number; thumb: string | null};
export type OpenIntent = {brief?: string; importMedia?: boolean; files?: string[]};

const ago = (t: number) => {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} d ago`;
};
const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').slice(0, 4).join('-') || 'untitled';

export function ProjectPicker({onOpen, run, toast, dragging, droppedPaths}: {onOpen: (name: string, intent?: OpenIntent) => Promise<void>; run: <T>(p: Promise<T>) => Promise<T | undefined>; toast: (t: string, k?: 'error' | 'info') => void; dragging: boolean; droppedPaths: (e: React.DragEvent) => string[]}) {
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [brief, setBrief] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [auth, setAuth] = useState<{mode: string} | null>(null);
  const [settings, setSettings] = useState(false);
  const [menu, setMenu] = useState<MenuState>(null);
  // "Models and rules…" in a project's Agents menu lands straight on Space → Agents
  const [jump] = useState(() => {
    const t = sessionStorage.getItem('vs-open-space') as SpaceTab | null;
    sessionStorage.removeItem('vs-open-space');
    return t;
  });
  const [view, setView] = useState<'home' | 'space'>(jump ? 'space' : 'home');
  const [spaceTab, setSpaceTab] = useState<SpaceTab>(jump ?? 'videos');
  const load = () => call<ProjectInfo[]>('projects:list').then(setProjects);
  useEffect(() => {
    load();
    call('auth:get').then(setAuth);
  }, []);

  const unique = (base: string) => {
    const taken = new Set(projects?.map((p) => p.name));
    let n = base.replace(/[^\w-]/g, '-').slice(0, 40) || 'untitled';
    for (let i = 2; taken.has(n); i++) n = `${base}-${i}`;
    return n;
  };
  const open = async (n: string, intent?: OpenIntent) => {
    setBusy(n);
    await onOpen(n, intent);
    setBusy(null);
  };
  const shown = (projects ?? []).filter((p) => !query || `${p.name} ${p.title} ${p.scenes.join(' ')}`.toLowerCase().includes(query.toLowerCase()));
  const projPage = useInfinite(shown, 24, query);
  const cardMenu = (e: React.MouseEvent, p: ProjectInfo) => {
    e.preventDefault();
    setMenu({x: e.clientX, y: e.clientY, items: [
      {label: 'Open', onClick: () => open(p.name)},
      {label: 'Reveal in Finder', onClick: () => call('project:reveal', p.name)},
      '-',
      {label: 'Move to Trash…', danger: true, onClick: async () => (await run(call('project:trash', p.name))) && load()},
    ]});
  };

  const total = (projects ?? []).length;
  return (
    <div className="launcher">
      <aside className="launch-side">
        <div className="launch-brand"><img src="./logo.png" alt="" /><b>Storyforge</b></div>
        <nav className="launch-nav">
          <button className={view === 'home' ? 'on' : ''} onClick={() => (setView('home'), load())}><Icon name="home" /> Home</button>
          <button className={view === 'space' ? 'on' : ''} onClick={() => setView('space')}><Icon name="layers" /> Space</button>
          <button onClick={() => setSettings(true)}><Icon name="sliders" /> Settings</button>
        </nav>
        <span className="spacer" />
        <button className="launch-auth" onClick={() => setSettings(true)} title="Claude access">
          <span className={`dot ${auth?.mode ?? ''}`} />
          <span className="ellipsis">{auth ? (auth.mode === 'local' ? 'Claude Code login' : auth.mode === 'token' ? 'Setup token' : 'API key') : '…'}</span>
        </button>
      </aside>

      <main className="launch-main">
        {view === 'space' ? <Suspense fallback={<div className="launch-col"><i className="spin" /></div>}><Space tab={spaceTab} setTab={setSpaceTab} run={run} toast={toast} /></Suspense> : (
        <div className="launch-col">
          <p className="eyebrow">New video</p>
          <h1>Describe it. The agents plan and build it.</h1>
          <form className="composer-bar" onSubmit={(e) => (e.preventDefault(), brief.trim() && open(unique(slug(brief)), {brief: brief.trim()}))}>
            <textarea
              rows={3}
              placeholder="A 15-second launch teaser for a habit-tracking app. Dark navy, mint accents, a phone mockup that assembles itself…"
              value={brief}
              onChange={(e) => setBrief(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.currentTarget.form?.requestSubmit()}
            />
            <div className="composer-row">
              <button type="button" className="ghost" disabled={!!busy} onClick={() => open(unique('footage-edit'), {importMedia: true})}><Icon name="upload" /> Import footage</button>
              <button type="button" className="ghost" disabled={!!busy} onClick={() => open(unique('untitled'))}><Icon name="plus" /> Blank project</button>
              <span className="spacer" />
              <span className="muted tiny">You approve the shot list before anything is built</span>
              <button className="primary" disabled={!brief.trim() || !!busy}><Icon name="sparkles" /> Plan <kbd>⌘↵</kbd></button>
            </div>
          </form>

          <div className="launch-head">
            <h2>Projects</h2>
            {total > 0 && <span className="muted">{total}</span>}
            <span className="spacer" />
            <label className="search"><Icon name="search" size={14} /><input placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} /></label>
          </div>
          {projects && !total && <p className="muted">Nothing here yet. Describe a video above or import footage.</p>}
          <div className="proj-grid">
            {projPage.shown.map((p) => (
              <button key={p.name} className="proj-card" disabled={!!busy} onClick={() => open(p.name)} onContextMenu={(e) => cardMenu(e, p)}>
                <div className="proj-thumb" style={p.thumb ? {backgroundImage: `url("${p.thumb}")`} : undefined}>
                  {!p.thumb && (
                    <div className="proj-empty">
                      <Icon name={p.scenes.length ? 'sparkles' : 'film'} size={18} />
                      {p.scenes.length > 0 && <span>{p.scenes.join(' · ')}</span>}
                    </div>
                  )}
                  {busy === p.name && <span className="proj-opening">Opening…</span>}
                </div>
                <div className="proj-meta">
                  <b className="ellipsis">{p.title}</b>
                  <span>{p.seconds > 0 ? `${Math.floor(p.seconds / 60)}:${String(Math.round(p.seconds % 60)).padStart(2, '0')} · ` : ''}{p.clips} clip{p.clips === 1 ? '' : 's'} · {ago(p.modified)}</span>
                </div>
              </button>
            ))}
          </div>
          {projPage.sentinel}
        </div>
        )}
      </main>
      {dragging && (
        <div
          className="launch-drop"
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const paths = droppedPaths(e);
            if (paths.length) open(unique('footage-edit'), {files: paths});
          }}
        >
          <Icon name="upload" size={28} /><b>Drop to start a new project</b><span className="muted">Your clips go straight onto the timeline</span>
        </div>
      )}
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
      {settings && <SettingsModal run={run} onClose={async () => (setSettings(false), setAuth(await call('auth:get')))} />}
    </div>
  );
}

const MODES = [
  {id: 'local', label: 'Claude Code login', tag: 'Subscription', blurb: 'Use the Claude Code you are signed into on this Mac.'},
  {id: 'token', label: 'Setup token', tag: 'Subscription', blurb: 'A long-lived token from your Claude subscription.'},
  {id: 'apiKey', label: 'API key', tag: 'Pay per use', blurb: 'A Claude Console key, billed per request.'},
] as const;
type Mode = (typeof MODES)[number]['id'];

const ROLE_JOB: Record<Role, string> = {
  orchestrator: 'Divides the goal into tasks and hands them out',
  director: 'In charge of the reel: makes the creative calls',
  builder: 'Write each scene',
  reviewer: 'Checks scenes and asks for fixes',
  editor: 'Makes the changes you ask for',
  scout: 'Studies reference videos',
  specialist: 'Experts brought in when needed',
  music: 'Researches what the soundtrack should be',
  soundtrack: 'Finds a free licensed track and lays it in',
  visual: 'Picks the signature frames: impact, aura, slides, 3D titles',
  slop: 'Checks every result for AI slop and fixes it',
};

function CopyCmd({cmd}: {cmd: string}) {
  const [done, setDone] = useState(false);
  return (
    <span className="cmd">
      <code>{cmd}</code>
      <button className="icon" title="Copy" onClick={() => navigator.clipboard.writeText(cmd).then(() => (setDone(true), setTimeout(() => setDone(false), 1400)))}>
        <Icon name={done ? 'check' : 'copy'} size={13} />
      </button>
    </span>
  );
}

const SETTINGS_TABS = {
  access: {title: 'Claude access', blurb: 'How Storyforge signs in to Claude.'},
  agents: {title: 'Agents', blurb: 'Which model each agent runs on, and how many work at once.'},
  connections: {title: 'Connections', blurb: 'Services your agents can use on your own accounts.'},
  usage: {title: 'Usage', blurb: 'What each agent used of your plan, and which skills it loaded.'},
};

type HiggsStatus = {connected: boolean; ready: boolean; credits: number | null; plan: string | null; balanceRaw: string | null; account: string | null; tools: string[]; error: string | null; checkedAt: number | null};

const checkedAgo = (t: number | null) => {
  if (!t) return '';
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

function ConnectionsTab({run}: {run: <T>(p: Promise<T>) => Promise<T | undefined>}) {
  const [hf, setHf] = useState<HiggsStatus | null>(null);
  const [busy, setBusy] = useState<'' | 'connect' | 'refresh' | 'disconnect'>('');
  const [open, setOpen] = useState(false);
  const [showTools, setShowTools] = useState(false);
  useEffect(() => {
    call<HiggsStatus>('higgsfield:status').then((s) => (setHf(s), setOpen(!!s?.connected)));
  }, []);
  const act = async (kind: 'connect' | 'refresh' | 'disconnect') => {
    setBusy(kind);
    const r = await run(call<HiggsStatus>(`higgsfield:${kind}`));
    if (r) (setHf(r), kind === 'connect' && setOpen(true), kind === 'disconnect' && setOpen(false));
    setBusy('');
  };
  const state = !hf?.connected ? 'off' : hf.error ? 'error' : hf.credits === 0 ? 'empty' : 'on';
  return (
    <div className="connectors">
      <div className="conn-list">
        <div className={`conn-row ${open ? 'open' : ''}`}>
          <button className="conn-head" onClick={() => hf?.connected && setOpen(!open)} disabled={!hf?.connected}>
            <img className="conn-logo" src={higgsfieldIcon} alt="" />
            <span className="conn-text">
              <span className="conn-name">Higgsfield</span>
              <span className="conn-desc">Generate images, video and audio on your Higgsfield account</span>
            </span>
            {state === 'off' ? null : (
              <span className={`conn-state ${state}`}>
                <i />
                {state === 'on' ? 'Connected' : state === 'empty' ? 'No credits' : 'Needs attention'}
              </span>
            )}
            {hf?.connected && <Icon name={open ? 'chevronLeft' : 'chevronRight'} size={14} className={`conn-chev ${open ? 'down' : ''}`} />}
          </button>
          {!hf?.connected && (
            <button className="primary small conn-connect" disabled={!!busy} onClick={() => act('connect')}>
              {busy === 'connect' ? 'Waiting for browser…' : 'Connect'}
            </button>
          )}

          {hf?.connected && open && (
            <div className="conn-detail">
              <dl className="conn-facts">
                <dt>Account</dt><dd>{hf.account ?? 'Signed in'}</dd>
                {hf.plan && (<><dt>Plan</dt><dd>{hf.plan}</dd></>)}
                <dt>Credits</dt><dd className={hf.credits === 0 ? 'warn' : ''}>{hf.credits ?? 'Unknown'}</dd>
                <dt>Last checked</dt><dd>{checkedAgo(hf.checkedAt) || '–'}</dd>
              </dl>
              {state === 'empty' && (
                <p className="conn-note warn">
                  Agents won't generate until your account has credits.{' '}
                  <a onClick={() => call('open:external', 'https://higgsfield.ai/pricing')}>Add credits</a>, then check again.
                </p>
              )}
              {hf.error && <p className="conn-note fail">{hf.error}</p>}
              <p className="conn-note">The Editor, Director, Orchestrator and @agents with the generate ability can use it. They ask you before any job of more than a few generations. Billing, deleting, sharing and publishing tools are never offered to agents.</p>
              <button className="conn-tools-toggle" onClick={() => setShowTools(!showTools)}>
                <Icon name={showTools ? 'chevronLeft' : 'chevronRight'} size={12} className={showTools ? 'down' : ''} /> Tools agents can use <span className="muted">{hf.tools.length}</span>
              </button>
              {showTools && <div className="conn-tools">{hf.tools.map((t) => <code key={t}>{t}</code>)}</div>}
              <div className="conn-actions">
                <button className="ghost small" disabled={!!busy} onClick={() => act('refresh')}>{busy === 'refresh' ? 'Checking…' : 'Check again'}</button>
                <span className="spacer" />
                <button className="ghost small danger-text" disabled={!!busy} onClick={() => act('disconnect')}>{busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}</button>
              </div>
            </div>
          )}
          {!hf?.connected && hf?.error && <p className="conn-note fail conn-pad">{hf.error}</p>}
        </div>
        <EpidemicRow run={run} />
      </div>
      <p className="muted small hint">Higgsfield opens its sign-in in your browser. Epidemic Sound uses an API key. Both are encrypted in your Keychain.</p>
    </div>
  );
}

type EpidemicStatus = {connected: boolean; tools: string[]; error: string | null; checkedAt: number | null; keyHint: string | null};

// Epidemic Sound allows OAuth only for a fixed list of apps, so Storyforge connects with an MCP Server API key.
function EpidemicRow({run}: {run: <T>(p: Promise<T>) => Promise<T | undefined>}) {
  const [es, setEs] = useState<EpidemicStatus | null>(null);
  const [key, setKey] = useState('');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  useEffect(() => {
    call<EpidemicStatus>('epidemic:status').then(setEs);
  }, []);
  const act = async (kind: 'connect' | 'refresh' | 'disconnect') => {
    setBusy(kind);
    const r = await run(call<EpidemicStatus>(`epidemic:${kind}`, kind === 'connect' ? key : undefined));
    if (r) (setEs(r), kind === 'connect' && (setKey(''), setAdding(false), setOpen(true)), kind === 'disconnect' && setOpen(false));
    setBusy('');
  };
  const state = !es?.connected ? 'off' : es.error ? 'error' : 'on';
  return (
    <div className={`conn-row ${open || adding ? 'open' : ''}`}>
      <button className="conn-head" onClick={() => es?.connected && setOpen(!open)} disabled={!es?.connected}>
        <span className="conn-logo conn-logo-text">ES</span>
        <span className="conn-text">
          <span className="conn-name">Epidemic Sound</span>
          <span className="conn-desc">Licensed music, stems, cut-to-length edits and sound effects on your subscription</span>
        </span>
        {state !== 'off' && <span className={`conn-state ${state}`}><i />{state === 'on' ? 'Connected' : 'Needs attention'}</span>}
        {es?.connected && <Icon name={open ? 'chevronLeft' : 'chevronRight'} size={14} className={`conn-chev ${open ? 'down' : ''}`} />}
      </button>
      {!es?.connected && !adding && <button className="primary small conn-connect" onClick={() => setAdding(true)}>Connect</button>}
      {!es?.connected && adding && (
        <div className="conn-detail">
          <p className="conn-note">Create an MCP Server API key on <a onClick={() => call('open:external', 'https://www.epidemicsound.com/account/')}>epidemicsound.com → Account → API keys</a> and paste it here. Downloads need a paid subscription.</p>
          <div className="row conn-key">
            <input type="password" placeholder="MCP Server API key" value={key} onChange={(e) => setKey(e.target.value.trim())} onKeyDown={(e) => e.key === 'Enter' && key && act('connect')} />
            <button className="primary small" disabled={!key || !!busy} onClick={() => act('connect')}>{busy === 'connect' ? 'Checking…' : 'Connect'}</button>
            <button className="ghost small" onClick={() => (setAdding(false), setKey(''))}>Cancel</button>
          </div>
        </div>
      )}
      {es?.connected && open && (
        <div className="conn-detail">
          <dl className="conn-facts">
            <dt>Key</dt><dd>{es.keyHint}</dd>
            <dt>Last checked</dt><dd>{checkedAgo(es.checkedAt) || '–'}</dd>
          </dl>
          {es.error && <p className="conn-note fail">{es.error}</p>}
          <p className="conn-note">The Music Researcher, Soundtrack Finder, Editor, Director and Orchestrator use it for music and sound effects, ahead of the free libraries. Tools: {es.tools.length}.</p>
          <div className="conn-actions">
            <button className="ghost small" disabled={!!busy} onClick={() => act('refresh')}>{busy === 'refresh' ? 'Checking…' : 'Check again'}</button>
            <span className="spacer" />
            <button className="ghost small danger-text" disabled={!!busy} onClick={() => act('disconnect')}>{busy === 'disconnect' ? 'Disconnecting…' : 'Disconnect'}</button>
          </div>
        </div>
      )}
    </div>
  );
}

type Usage = {days: number; roles: {name: string; runs: number; tokens: number; cacheRead: number; skillLoads: number; avgOffered: number | null; models: Record<string, number>; limitHits: number}[]; skills: {name: string; loads: number}[]};
const kTokens = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

function UsageTab() {
  const [days, setDays] = useState(7);
  const [u, setU] = useState<Usage | null>(null);
  useEffect(() => {
    call<Usage>('usage:summary', days).then(setU);
  }, [days]);
  return (
    <>
      <div className="seg usage-days">
        {[1, 7, 30].map((d) => <button key={d} className={days === d ? 'on' : ''} onClick={() => setDays(d)}>{d === 1 ? 'Today' : `${d} days`}</button>)}
      </div>
      {u && (
        <table className="usage-table">
          <thead><tr><th>Agent</th><th>Runs</th><th>Tokens</th><th>Per run</th><th>Skills offered</th><th>Skills loaded</th><th>Limit hits</th></tr></thead>
          <tbody>
            {u.roles.map((r) => (
              <tr key={r.name}>
                <td>{r.name}</td><td>{r.runs}</td><td>{r.tokens ? kTokens(r.tokens) : '–'}</td><td>{r.tokens ? kTokens(Math.round(r.tokens / r.runs)) : '–'}</td>
                <td>{r.avgOffered ?? '–'}</td><td>{r.skillLoads}</td><td>{r.limitHits || ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {u && !!u.skills.length && <p className="small">Most loaded skills: {u.skills.slice(0, 8).map((s) => `${s.name} (${s.loads})`).join(', ')}</p>}
      <p className="muted small hint">Tokens are fresh input, cache writes and output: what counts most against your plan. Runs before this update show no token counts.</p>
    </>
  );
}

export function SettingsModal({onClose, run}: {onClose: () => void; run: <T>(p: Promise<T>) => Promise<T | undefined>}) {
  const [tab, setTab] = useState<'access' | 'agents' | 'connections' | 'usage'>('access');
  const [mode, setMode] = useState<Mode>('local');
  const [savedMode, setSavedMode] = useState<Mode>('local');
  const [hasSecret, setHasSecret] = useState(false);
  const [secret, setSecret] = useState('');
  const [reveal, setReveal] = useState(false);
  const [test, setTest] = useState<{state: 'busy' | 'ok' | 'fail'; text: string} | null>(null);
  const [saving, setSaving] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    call('auth:get').then((a) => (setMode(a.mode), setSavedMode(a.mode), setHasSecret(a.hasSecret)));
    call<Settings>('settings:get').then(setSettings);
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const needsSecret = mode !== 'local' && !secret && !(hasSecret && mode === savedMode);
  const save = async () => {
    await run(call('auth:set', {mode, secret: secret || undefined}));
    if (settings) await run(saveSettings({concurrency: settings.concurrency, models: settings.models, slopAuto: settings.slopAuto !== false, fablePlan: settings.fablePlan === true, stepByStep: settings.stepByStep === true}));
    setHasSecret(mode !== 'local' && (secret ? true : hasSecret && mode === savedMode));
    setSavedMode(mode);
    setSecret('');
  };
  const doTest = async () => {
    setTest({state: 'busy', text: 'Testing…'});
    await save();
    const r = await run(call<{ok: boolean; error?: string}>('auth:test'));
    setTest(r?.ok ? {state: 'ok', text: 'Connected'} : {state: 'fail', text: r?.error ?? 'Could not connect'});
  };
  const saveAndClose = async () => {
    setSaving(true);
    await save();
    setSaving(false);
    onClose();
  };
  const pick = (m: Mode) => (setMode(m), setSecret(''), setReveal(false), setTest(null));

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body settings" onClick={(e) => e.stopPropagation()}>
        <nav className="settings-nav">
          <h2>Settings</h2>
          <button className={tab === 'access' ? 'on' : ''} onClick={() => setTab('access')}><Icon name="lock" size={14} /> Claude access</button>
          <button className={tab === 'agents' ? 'on' : ''} onClick={() => setTab('agents')}><Icon name="sparkles" size={14} /> Agents</button>
          <button className={tab === 'connections' ? 'on' : ''} onClick={() => setTab('connections')}><Icon name="external" size={14} /> Connections</button>
          <button className={tab === 'usage' ? 'on' : ''} onClick={() => setTab('usage')}><Icon name="chart" size={14} /> Usage</button>
        </nav>
        <div className="settings-main">
          <div className="settings-head">
            <div>
              <h3>{SETTINGS_TABS[tab].title}</h3>
              <p className="muted small">{SETTINGS_TABS[tab].blurb}</p>
            </div>
            <button className="icon" onClick={onClose} title="Close"><Icon name="x" size={14} /></button>
          </div>

          <div className="settings-scroll">
            {tab === 'access' && (
              <>
                <div className="mode-grid" role="radiogroup">
                  {MODES.map((m) => (
                    <button key={m.id} role="radio" aria-checked={mode === m.id} className={`mode-card ${mode === m.id ? 'on' : ''}`} onClick={() => pick(m.id)}>
                      <span className="mode-top"><b>{m.label}</b>{savedMode === m.id && <span className="pill ok">In use</span>}</span>
                      <span className="muted small">{m.blurb}</span>
                      <span className={`pill ${m.id === 'apiKey' ? 'warn' : ''}`}>{m.tag}</span>
                    </button>
                  ))}
                </div>

                <div className="mode-detail">
                  {mode === 'local' && (
                    <ol className="steps">
                      <li>Open Terminal and run <CopyCmd cmd="claude" /></li>
                      <li>Log in once. Storyforge will use that session.</li>
                    </ol>
                  )}
                  {mode !== 'local' && (
                    <>
                      <ol className="steps">
                        {mode === 'token'
                          ? <li>In Terminal, run <CopyCmd cmd="claude setup-token" /></li>
                          : <li>Create a key at <a onClick={() => call('open:external', 'https://console.anthropic.com/settings/keys')}>console.anthropic.com</a></li>}
                        <li>Paste it below. It is encrypted in your Keychain.</li>
                      </ol>
                      <div className="secret">
                        <Icon name="lock" size={14} />
                        <input
                          autoFocus
                          type={reveal ? 'text' : 'password'}
                          spellCheck={false}
                          placeholder={hasSecret && mode === savedMode ? 'Saved. Paste a new one to replace it' : mode === 'token' ? 'sk-ant-oat…' : 'sk-ant-api…'}
                          value={secret}
                          onChange={(e) => (setSecret(e.target.value.trim()), setTest(null))}
                          onKeyDown={(e) => e.key === 'Enter' && !needsSecret && saveAndClose()}
                        />
                        <button className="icon" title={reveal ? 'Hide' : 'Show'} onClick={() => setReveal(!reveal)}><Icon name={reveal ? 'eyeOff' : 'eye'} size={14} /></button>
                      </div>
                      {hasSecret && mode === savedMode && !secret && <p className="small saved-note"><Icon name="check" size={12} /> A {mode === 'token' ? 'token' : 'key'} is saved</p>}
                    </>
                  )}
                  <div className="row test-row">
                    <button className="ghost small" disabled={needsSecret || test?.state === 'busy'} onClick={doTest}>Test connection</button>
                    {test && <span className={`test ${test.state}`}>{test.state === 'ok' && <Icon name="check" size={12} />}{test.text}</span>}
                  </div>
                </div>
              </>
            )}

            {tab === 'agents' && settings && (
              <>
                <div className="role-list">
                  {(Object.keys(ROLE_NAME) as Role[]).map((r) => {
                    const rec = settings.recommended?.[r];
                    const fableOff = settings.models[r]?.includes('fable') && !settings.fablePlan;
                    return (
                      <div key={r} className="role-row">
                        <div className="role-info">
                          <b>{ROLE_NAME[r]}</b>
                          <span className="muted small">{ROLE_JOB[r]}</span>
                          {rec && <span className="muted small role-why" title={rec.why}>Best: {modelLabel(rec.model)}. {rec.why}</span>}
                          {fableOff && <span className="small role-why warn">Runs on Opus until your plan includes Fable.</span>}
                        </div>
                        <div className="seg model-seg">
                          {settings.available.map((m) => (
                            <button key={m} className={`${settings.models[r] === m ? 'on' : ''} ${rec?.model === m ? 'rec' : ''}`} title={rec?.model === m ? 'Recommended for this job' : undefined} onClick={() => setSettings({...settings, models: {...settings.models, [r]: m}})}>{modelLabel(m)}</button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="row model-actions">
                  <button className="ghost small" disabled={!settings.recommended || (Object.keys(ROLE_NAME) as Role[]).every((r) => settings.models[r] === settings.recommended?.[r]?.model)} onClick={() => setSettings({...settings, models: Object.fromEntries((Object.keys(ROLE_NAME) as Role[]).map((r) => [r, settings.recommended?.[r]?.model ?? settings.models[r]])) as Record<Role, string>})}>Use recommended models</button>
                </div>
                <div className="role-row parallel">
                  <div className="role-info"><b>My plan includes Fable</b><span className="muted small">Fable 5.2 is the most capable model but needs usage credits on Pro and Max. Off: jobs set to Fable run on Opus 5.6.</span></div>
                  <input type="checkbox" checked={settings.fablePlan === true} onChange={(e) => setSettings({...settings, fablePlan: e.target.checked})} />
                </div>
                <div className="role-row parallel">
                  <div className="role-info"><b>Parallel agents</b><span className="muted small">More agents finish sooner but use your limits faster.</span></div>
                  <div className="stepper">
                    <button disabled={settings.concurrency <= 1} onClick={() => setSettings({...settings, concurrency: settings.concurrency - 1})}>−</button>
                    <span>{settings.concurrency}</span>
                    <button disabled={settings.concurrency >= 8} onClick={() => setSettings({...settings, concurrency: settings.concurrency + 1})}><Icon name="plus" size={12} /></button>
                  </div>
                </div>
                <div className="role-row parallel">
                  <div className="role-info"><b>Slop Killer after every job</b><span className="muted small">Free code checks after each agent run; the agent looks and fixes when they find slop, and after every full video.</span></div>
                  <input type="checkbox" checked={settings.slopAuto !== false} onChange={(e) => setSettings({...settings, slopAuto: e.target.checked})} />
                </div>
                <div className="role-row parallel">
                  <div className="role-info"><b>Stop after each step</b><span className="muted small">On: a full video waits after the cut, the graphics and the effects until you have watched them. Off: it runs through in five to ten minutes.</span></div>
                  <input type="checkbox" checked={settings.stepByStep === true} onChange={(e) => setSettings({...settings, stepByStep: e.target.checked})} />
                </div>
                <p className="muted small hint">Any model can do any job. The dotted model is the one recommended for that job: Opus 5.6 where taste and code quality decide the result, Sonnet 5.6 for everyday tool work and checks, Haiku for short jobs such as picking presets, connection checks and text help. Sonnet and Haiku are faster and use less of your plan. Opus 5.6 needs an account with 30-day data retention; without it, its jobs run on Opus 5.5.</p>
              </>
            )}

            {tab === 'connections' && <ConnectionsTab run={run} />}
            {tab === 'usage' && <UsageTab />}
          </div>

          <div className="settings-foot">
            <span className="spacer" />
            <button className="ghost" onClick={onClose}>Cancel</button>
            <button className="primary" disabled={needsSecret || saving} onClick={saveAndClose}>{saving ? 'Saving…' : 'Save'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

type Kind = 'edit' | 'export' | 'restore' | 'autosave' | 'build' | 'other';
const KINDS: Record<Kind, {label: string; icon: IconName}> = {
  edit: {label: 'Agent edit', icon: 'sparkles'}, build: {label: 'Build', icon: 'layers'}, export: {label: 'Export', icon: 'download'},
  restore: {label: 'Restore', icon: 'history'}, autosave: {label: 'Autosave', icon: 'check'}, other: {label: 'Change', icon: 'scissors'},
};
const kindOf = (m: string): Kind =>
  /^(Quit|Autosave|Save)\b/i.test(m) ? 'autosave' : /^Export/i.test(m) ? 'export' : /^Restore/i.test(m) ? 'restore'
    : /^(Edit|Orchestrate|@)/i.test(m) ? 'edit' : /^(Build|Plan|Scene)/i.test(m) ? 'build' : 'other';
const titleOf = (m: string) => m.replace(/^(Edit|Orchestrate|Build):\s*/i, '').trim() || m;
const since = (t: number) => {
  const s = Math.round((Date.now() - t) / 1000);
  return s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : new Date(t).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
};
const dayOf = (t: number) => {
  const d = new Date(t), now = new Date(), y = new Date(Date.now() - 864e5);
  return d.toDateString() === now.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString(undefined, {weekday: 'long', month: 'short', day: 'numeric'});
};
const FILE_STATUS: Record<string, string> = {A: 'added', M: 'changed', D: 'removed', R: 'renamed'};

// Version history: grouped by day, filterable, with a details pane (what changed) and a confirmed restore.
export function HistoryModal({onClose, onRestore}: {history?: Commit[]; onClose: () => void; onRestore: (sha: string) => void}) {
  const [items, setItems] = useState<Commit[]>([]);
  const [more, setMore] = useState(true);
  const [loading, setLoading] = useState(false);
  const [filter, setFilter] = useState<'all' | Kind>('all');
  const [autos, setAutos] = useState(false);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<string | null>(null);
  const [files, setFiles] = useState<{status: string; file: string}[] | null>(null);
  const [confirm, setConfirm] = useState(false);
  const sentinel = useRef<HTMLDivElement>(null);
  const page = async (skip: number) => {
    setLoading(true);
    const l = await call<Commit[]>('history', {skip, limit: 60}).catch(() => []);
    setLoading(false);
    setItems((cur) => (skip ? [...cur, ...l] : l));
    setMore(l.length >= 60);
  };
  useEffect(() => void page(0), []);
  // infinite scroll: the next page loads as the end of the list comes into view
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !more || loading) return;
    const io = new IntersectionObserver(([e]) => e.isIntersecting && page(items.length), {rootMargin: '300px'});
    io.observe(el);
    return () => io.disconnect();
  }, [items.length, more, loading]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const current = items[0]?.sha;
  const shown = items.filter((h) => {
    const k = kindOf(h.message);
    return (autos || k !== 'autosave' || h.sha === current) && (filter === 'all' || k === filter) && (!q || h.message.toLowerCase().includes(q.toLowerCase()));
  });
  const picked = items.find((h) => h.sha === sel) ?? shown[0];
  useEffect(() => {
    setConfirm(false);
    setFiles(null);
    if (picked) call<{status: string; file: string}[]>('history:files', picked.sha).then(setFiles, () => setFiles([]));
  }, [picked?.sha]);
  const groups: [string, Commit[]][] = [];
  for (const h of shown) {
    const d = h.at ? dayOf(h.at) : 'Earlier';
    if (groups.at(-1)?.[0] !== d) groups.push([d, []]);
    groups.at(-1)![1].push(h);
  }
  const counts = (k: Kind) => items.filter((h) => kindOf(h.message) === k).length;
  const pk = picked && kindOf(picked.message);
  return (
    <div className="modal" onClick={onClose}>
      <div className="hist" onClick={(e) => e.stopPropagation()}>
        <div className="hist-head">
          <div>
            <h2>Version history</h2>
            <span className="muted small">Every agent run, export and restore is a version. Restoring adds a new version, so nothing is lost.</span>
          </div>
          <span className="spacer" />
          <button className="icon" title="Close (Esc)" onClick={onClose}><Icon name="x" size={15} /></button>
        </div>
        <div className="hist-bar">
          <div className="hist-tabs">
            {(['all', 'edit', 'build', 'export', 'restore'] as const).map((k) => (
              <button key={k} className={filter === k ? 'on' : ''} onClick={() => setFilter(k)}>{k === 'all' ? 'All' : KINDS[k].label + 's'}{k !== 'all' && <em>{counts(k)}</em>}</button>
            ))}
          </div>
          <span className="spacer" />
          <label className="hist-auto"><input type="checkbox" checked={autos} onChange={(e) => setAutos(e.target.checked)} /> Show autosaves</label>
          <label className="search"><Icon name="search" size={13} /><input placeholder="Search versions" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        </div>
        <div className="hist-body">
          <div className="hist-list">
            {groups.map(([d, list]) => (
              <section key={d}>
                <h3>{d}</h3>
                {list.map((h) => {
                  const k = kindOf(h.message);
                  return (
                    <button key={h.sha} className={`hist-item k-${k} ${picked?.sha === h.sha ? 'on' : ''}`} onClick={() => setSel(h.sha)}>
                      <span className="hist-ico"><Icon name={KINDS[k].icon} size={13} /></span>
                      <span className="hist-text">
                        <b>{titleOf(h.message)}</b>
                        <span>{KINDS[k].label}{h.sha === current ? ' · current' : ''}</span>
                      </span>
                      <span className="hist-time" title={h.at ? new Date(h.at).toLocaleString() : h.when}>{h.at ? since(h.at) : h.when}</span>
                    </button>
                  );
                })}
              </section>
            ))}
            {!shown.length && !loading && <div className="muted small hist-empty">{items.length ? 'No versions match.' : 'No versions yet.'}</div>}
            <div ref={sentinel} className="sentinel">{loading && <i className="spin" />}</div>
          </div>
          <div className="hist-detail">
            {picked ? (
              <>
                <div className={`hist-d-kind k-${pk}`}><Icon name={KINDS[pk!].icon} size={14} /> {KINDS[pk!].label}{picked.sha === current && <span> · current version</span>}</div>
                <h3 className="hist-d-title">{titleOf(picked.message)}</h3>
                <dl className="hist-meta">
                  <dt>When</dt><dd>{picked.at ? new Date(picked.at).toLocaleString(undefined, {weekday: 'short', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'}) : picked.when}</dd>
                  <dt>Version</dt><dd><code>{picked.sha}</code> <button className="icon" title="Copy version id" onClick={() => navigator.clipboard.writeText(picked.sha)}><Icon name="copy" size={12} /></button></dd>
                </dl>
                <h4>Files changed {files && <span className="muted">{files.length}</span>}</h4>
                <div className="hist-files">
                  {files === null ? <span className="muted small">Loading…</span> : !files.length ? <span className="muted small">No file changes.</span> : files.slice(0, 200).map((f) => (
                    <div key={f.file} className={`hist-file s-${f.status}`}><i>{f.status}</i><span className="ellipsis" title={`${f.file} (${FILE_STATUS[f.status] ?? f.status})`}>{f.file}</span></div>
                  ))}
                </div>
                <div className="hist-actions">
                  {picked.sha === current ? <span className="muted small">This is the version you're on.</span> : confirm ? (
                    <>
                      <span className="small">Restore the timeline and scenes from this version?</span>
                      <span className="spacer" />
                      <button className="ghost small" onClick={() => setConfirm(false)}>Cancel</button>
                      <button className="primary small" onClick={() => onRestore(picked.sha)}>Restore</button>
                    </>
                  ) : (
                    <>
                      <span className="spacer" />
                      <button className="primary" onClick={() => setConfirm(true)}><Icon name="history" size={14} /> Restore this version</button>
                    </>
                  )}
                </div>
              </>
            ) : <div className="muted small">Pick a version to see what changed.</div>}
          </div>
        </div>
      </div>
    </div>
  );
}

export type ExportOpts = {format: string; scale: number; quality: string; motionBlur?: boolean};
type Formats = {formats: Record<string, {label: string; note: string; audio: boolean; quality: boolean}>; scales: number[]};

// Format, resolution and quality for an export; the choice is remembered for next time.
const QUALITY_HINT: Record<string, string> = {high: 'Best for posting, larger file', standard: 'Looks the same to most people', small: 'For quick shares and previews'};
const FORMAT_ICON = (k: string, audio: boolean) => (audio ? 'music' : k === 'gif' ? 'image' : 'film');

export function ExportModal({width, height, frames = 0, fps = 30, onClose, onExport}: {width: number; height: number; frames?: number; fps?: number; onClose: () => void; onExport: (o: ExportOpts) => void}) {
  const [info, setInfo] = useState<Formats | null>(null);
  const [opts, setOpts] = useState<ExportOpts>(() => {
    try {
      return {format: 'mp4', scale: 1, quality: 'standard', ...JSON.parse(localStorage.getItem('vs-export') ?? '{}')};
    } catch {
      return {format: 'mp4', scale: 1, quality: 'standard'};
    }
  });
  useEffect(() => void call<Formats>('export:formats').then(setInfo), []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  if (!info) return null;
  const key = info.formats[opts.format] ? opts.format : 'mp4';
  const f = info.formats[key];
  const go = () => (localStorage.setItem('vs-export', JSON.stringify({...opts, format: key})), onExport({...opts, format: key}));
  const even = (n: number) => Math.round(n / 2) * 2;
  const secs = Math.round(frames / fps);
  const length = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
  const qualityName = (q: string) => (q === 'small' ? 'Smaller file' : q[0].toUpperCase() + q.slice(1));
  const groups: [string, string, [string, Formats['formats'][string]][]][] = [
    ['Video', 'video', Object.entries(info.formats).filter(([, x]) => !x.audio)],
    ['Audio only', 'audio', Object.entries(info.formats).filter(([, x]) => x.audio)],
  ];
  const summary = [f.label, !f.audio && `${even(width * opts.scale)} × ${even(height * opts.scale)}`, f.quality && qualityName(opts.quality), !f.audio && opts.motionBlur && 'motion blur', frames > 0 && length].filter(Boolean);

  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body export-modal" onClick={(e) => e.stopPropagation()}>
        <div className="settings-head">
          <div>
            <h3>Export</h3>
            <p className="muted small">{width} × {height}{frames > 0 && ` · ${length} · ${fps} fps`}</p>
          </div>
          <button className="icon" onClick={onClose} title="Close"><Icon name="x" size={14} /></button>
        </div>

        <div className="settings-scroll">
          {groups.map(([title, kind, list]) => list.length > 0 && (
            <section key={kind} className="export-sec">
              <h4>{title}</h4>
              <div className="fmt-grid" role="radiogroup">
                {list.map(([k, x]) => (
                  <button key={k} role="radio" aria-checked={key === k} className={`fmt ${key === k ? 'on' : ''}`} onClick={() => setOpts({...opts, format: k})}>
                    <span className="fmt-ico"><Icon name={FORMAT_ICON(k, x.audio)} size={16} /></span>
                    <span className="fmt-text"><b>{x.label}{k === 'mp4' && <span className="pill ok">Recommended</span>}</b><span className="muted small">{x.note}</span></span>
                    {key === k && <Icon name="check" size={14} />}
                  </button>
                ))}
              </div>
            </section>
          ))}

          {!f.audio && (
            <section className="export-sec">
              <h4>Size</h4>
              <div className="seg size-seg">
                {info.scales.map((sc) => (
                  <button key={sc} className={opts.scale === sc ? 'on' : ''} onClick={() => setOpts({...opts, scale: sc})}>
                    <b>{sc === 1 ? 'Original' : `${sc}×`}</b><span>{even(width * sc)} × {even(height * sc)}</span>
                  </button>
                ))}
              </div>
            </section>
          )}

          {f.quality && (
            <section className="export-sec">
              <h4>Quality</h4>
              <div className="seg size-seg">
                {['high', 'standard', 'small'].map((q) => (
                  <button key={q} className={opts.quality === q ? 'on' : ''} onClick={() => setOpts({...opts, quality: q})}>
                    <b>{qualityName(q)}</b><span>{QUALITY_HINT[q]}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
          {!f.audio && (
            <section className="export-sec">
              <h4>Motion blur</h4>
              <div className="seg size-seg">
                {[false, true].map((on) => (
                  <button key={String(on)} className={!!opts.motionBlur === on ? 'on' : ''} onClick={() => setOpts({...opts, motionBlur: on})}>
                    <b>{on ? 'Cinematic' : 'Off'}</b><span>{on ? 'Real blur on fast moves, like a camera shutter. Takes several times longer.' : 'Every frame sharp. Fastest.'}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </div>

        <div className="settings-foot export-foot">
          <div className="export-summary">
            <span className="small">{summary.join(' · ')}</span>
            <span className="muted small"><Icon name="folder" size={12} /> Saved to the project's out folder and your Space</span>
          </div>
          <span className="spacer" />
          <button className="ghost" onClick={onClose}>Cancel</button>
          <button className="primary" onClick={go}><Icon name="download" /> Export</button>
        </div>
      </div>
    </div>
  );
}

// Leaving a project while agents or jobs are working: say what will stop, make staying the easy choice.
export function LeaveDialog({agents, jobs, onStay, onLeave}: {agents: {name: string; color: string; role: string; status: string; focus?: string | null}[]; jobs: {label: string}[]; onStay: () => void; onLeave: () => Promise<void> | void}) {
  const [stopping, setStopping] = useState(false);
  const stay = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    stay.current?.focus();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onStay();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const n = agents.length + jobs.length;
  return (
    <div className="modal leave-modal" onClick={onStay} role="alertdialog" aria-modal="true" aria-labelledby="leave-title">
      <div className="modal-body leave-body" onClick={(e) => e.stopPropagation()}>
        <div className="leave-icon"><Icon name="stop" size={20} /></div>
        <h2 id="leave-title">Your team is still working</h2>
        <p className="muted">Going back to all projects stops {n === 1 ? 'it' : `all ${n}`} and loses the work in progress. Anything already on the timeline stays.</p>
        <ul className="leave-list">
          {agents.slice(0, 6).map((a, i) => (
            <li key={`a${i}`}><i className="leave-dot" style={{background: a.color}} /><b>{a.name}</b><span className="muted ellipsis">{a.focus ?? 'working…'}</span></li>
          ))}
          {jobs.slice(0, 4).map((j, i) => (
            <li key={`j${i}`}><i className="leave-dot job" /><b>{j.label}</b><span className="muted">in the queue</span></li>
          ))}
          {n > 10 && <li className="muted">and {n - 10} more</li>}
        </ul>
        <div className="row leave-actions">
          <button className="ghost danger" disabled={stopping} onClick={async () => (setStopping(true), await onLeave())}>{stopping ? <><i className="spin" /> Stopping…</> : 'Stop everything and leave'}</button>
          <span className="spacer" />
          <button ref={stay} className="primary" onClick={onStay}>Keep working</button>
        </div>
      </div>
    </div>
  );
}
