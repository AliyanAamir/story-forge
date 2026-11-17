import React, {useEffect, useState} from 'react';
import {call, Commit, modelLabel, Role, ROLE_NAME, saveSettings, Settings} from '../api';
import {ContextMenu, MenuState} from './ContextMenu';
import {Icon} from './Icon';
import {Space, SpaceTab} from './Space';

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
  const [view, setView] = useState<'home' | 'space'>('home');
  const [spaceTab, setSpaceTab] = useState<SpaceTab>('videos');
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
        {view === 'space' ? <Space tab={spaceTab} setTab={setSpaceTab} run={run} toast={toast} /> : (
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
            {shown.map((p) => (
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
  {id: 'local', label: 'Claude Code login', hint: 'Uses the Claude Code you are already signed into on this Mac (run `claude` once and log in). Bills your Claude subscription.'},
  {id: 'token', label: 'Setup token', hint: 'Run `claude setup-token` in Terminal and paste the token. Bills your Claude subscription. Stored encrypted in your Keychain.'},
  {id: 'apiKey', label: 'API key', hint: 'A Claude Console API key (sk-ant-…). Billed per use. Stored encrypted in your Keychain.'},
];

export function SettingsModal({onClose, run}: {onClose: () => void; run: <T>(p: Promise<T>) => Promise<T | undefined>}) {
  const [mode, setMode] = useState('local');
  const [hasSecret, setHasSecret] = useState(false);
  const [secret, setSecret] = useState('');
  const [test, setTest] = useState<string | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => {
    call('auth:get').then((a) => (setMode(a.mode), setHasSecret(a.hasSecret)));
    call<Settings>('settings:get').then(setSettings);
  }, []);
  const save = async () => {
    await run(call('auth:set', {mode, secret: secret || undefined}));
    if (settings) await run(saveSettings({concurrency: settings.concurrency, models: settings.models}));
    setSecret('');
    setHasSecret(mode !== 'local' && (hasSecret || !!secret));
  };
  const doTest = async () => {
    await save();
    setTest('Testing…');
    const r = await run(call<{ok: boolean; error?: string}>('auth:test'));
    setTest(r?.ok ? '✓ Connected' : `✕ ${r?.error ?? 'Failed'}`);
  };
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body" onClick={(e) => e.stopPropagation()}>
        <div className="row"><h2>Claude access</h2><span className="spacer" /><button className="icon" onClick={onClose}><Icon name="x" size={14} /></button></div>
        {MODES.map((m) => (
          <label key={m.id} className={`auth-option ${mode === m.id ? 'on' : ''}`}>
            <input type="radio" name="mode" checked={mode === m.id} onChange={() => (setMode(m.id), setTest(null))} />
            <div><b>{m.label}</b><p className="muted small">{m.hint}</p></div>
          </label>
        ))}
        {mode !== 'local' && (
          <input type="password" placeholder={hasSecret ? '•••••••• saved (paste to replace)' : mode === 'token' ? 'Paste setup token' : 'Paste API key'} value={secret} onChange={(e) => setSecret(e.target.value.trim())} />
        )}
        {settings && (
          <>
            <h3>Agents</h3>
            <div className="role-grid">
              {(Object.keys(ROLE_NAME) as Role[]).map((r) => (
                <label key={r} className="field"><span>{ROLE_NAME[r]}</span>
                  <select value={settings.models[r]} onChange={(e) => setSettings({...settings, models: {...settings.models, [r]: e.target.value}})}>
                    {settings.available.map((m) => <option key={m} value={m}>{modelLabel(m)}</option>)}
                  </select>
                </label>
              ))}
            </div>
            <label className="field"><span>Parallel agents</span><input type="number" min={1} max={8} value={settings.concurrency} onChange={(e) => setSettings({...settings, concurrency: Number(e.target.value)})} /></label>
            <p className="muted small">Any model can do any job. Defaults: Fable plans and reviews, Opus builds and edits. Faster models (Sonnet, Haiku) save usage; more parallel agents use your limits faster.</p>
          </>
        )}
        <div className="row">
          <span className="small">{test}</span>
          <span className="spacer" />
          <button className="ghost" onClick={doTest}>Test connection</button>
          <button className="primary" onClick={async () => (await save(), onClose())}>Save</button>
        </div>
      </div>
    </div>
  );
}

export function HistoryModal({history, onClose, onRestore}: {history: Commit[]; onClose: () => void; onRestore: (sha: string) => void}) {
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body" onClick={(e) => e.stopPropagation()}>
        <div className="row"><h2>History</h2><span className="spacer" /><button className="icon" onClick={onClose}><Icon name="x" size={14} /></button></div>
        <p className="muted small">Every agent run, export and restore is saved as a version. Restoring brings back that version's timeline and scenes as a new version, so nothing is lost.</p>
        <div className="history">
          {history.map((h, i) => (
            <div key={h.sha} className="row hist-row">
              <code>{h.sha}</code>
              <span className="ellipsis">{h.message}</span>
              <span className="spacer" />
              <span className="muted small">{h.when}</span>
              {i > 0 && <button className="ghost small" onClick={() => onRestore(h.sha)}>Restore</button>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export type ExportOpts = {format: string; scale: number; quality: string};
type Formats = {formats: Record<string, {label: string; note: string; audio: boolean; quality: boolean}>; scales: number[]};

// Format, resolution and quality for an export; the choice is remembered for next time.
export function ExportModal({width, height, onClose, onExport}: {width: number; height: number; onClose: () => void; onExport: (o: ExportOpts) => void}) {
  const [info, setInfo] = useState<Formats | null>(null);
  const [opts, setOpts] = useState<ExportOpts>(() => {
    try {
      return {format: 'mp4', scale: 1, quality: 'standard', ...JSON.parse(localStorage.getItem('vs-export') ?? '{}')};
    } catch {
      return {format: 'mp4', scale: 1, quality: 'standard'};
    }
  });
  useEffect(() => void call<Formats>('export:formats').then(setInfo), []);
  if (!info) return null;
  const f = info.formats[opts.format] ?? info.formats.mp4;
  const go = () => (localStorage.setItem('vs-export', JSON.stringify(opts)), onExport(opts));
  const even = (n: number) => Math.round(n / 2) * 2;
  return (
    <div className="modal" onClick={onClose}>
      <div className="modal-body" onClick={(e) => e.stopPropagation()}>
        <div className="row"><h2>Export</h2><span className="spacer" /><button className="icon" onClick={onClose}><Icon name="x" size={14} /></button></div>
        <div className="format-grid">
          {Object.entries(info.formats).map(([k, x]) => (
            <button key={k} className={`format ${opts.format === k ? 'on' : ''}`} onClick={() => setOpts({...opts, format: k})}>
              <b>{x.label}</b><span>{x.note}</span>
            </button>
          ))}
        </div>
        {!f.audio && (
          <label className="field"><span>Resolution</span>
            <select value={opts.scale} onChange={(e) => setOpts({...opts, scale: Number(e.target.value)})}>
              {info.scales.map((sc) => <option key={sc} value={sc}>{even(width * sc)} × {even(height * sc)}{sc === 1 ? ' (project)' : ''}</option>)}
            </select>
          </label>
        )}
        {f.quality && (
          <label className="field"><span>Quality</span>
            <div className="seg grow">{['high', 'standard', 'small'].map((q) => <button key={q} className={opts.quality === q ? 'on' : ''} onClick={() => setOpts({...opts, quality: q})}>{q === 'small' ? 'Smaller file' : q[0].toUpperCase() + q.slice(1)}</button>)}</div>
          </label>
        )}
        <div className="row"><span className="muted small">Saved to the project's out folder and your Space.</span><span className="spacer" /><button className="ghost" onClick={onClose}>Cancel</button><button className="primary" onClick={go}><Icon name="download" /> Export</button></div>
      </div>
    </div>
  );
}
