import React, {memo, useEffect, useMemo, useState} from 'react';
import {createPortal} from 'react-dom';
import {ContextMenu, MenuItem, MenuState} from './ContextMenu';
import {VirtualGrid} from './Virtual';
import {PresetArt} from './PresetArt';
import {Icon} from './Icon';
import {call, Direction, LibraryItem, Media, on, Project} from '../api';

type Props = {
  project: Project; previewUrl: string; getFrame: () => number; directions: Direction[]; setDirections: (d: Direction[]) => void;
  run: <T>(p: Promise<T>) => Promise<T | undefined>; toast: (t: string, k?: 'error' | 'info') => void;
};

const CATS = ['product-ui', 'phone', 'charts', 'diagrams', 'kinetic-type', 'shapes', 'particles', 'characters', 'photos', 'music', 'code'];

export const LeftPanel = memo(function LeftPanel(props: Props) {
  const [tab, setTab] = useState<'library' | 'media'>('library');
  return (
    <div className="left-panel">
      <div className="tabs">
        <button className={tab === 'library' ? 'on' : ''} onClick={() => setTab('library')}>Library</button>
        <button className={tab === 'media' ? 'on' : ''} onClick={() => setTab('media')}>Media <span className="count">{props.project.media.length}</span></button>
      </div>
      {tab === 'library' ? <Library {...props} /> : <MediaBin {...props} />}
    </div>
  );
});

function Library({directions, setDirections, run, toast}: Props) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string | null>(null);
  const [source, setSource] = useState<'all' | LibraryItem['source']>('all');
  const [detail, setDetail] = useState<LibraryItem | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [sync, setSync] = useState<{done: number; total: number} | null>(null);

  // Scout can add styles while a project is open; reload when it does
  const load = () => call<LibraryItem[]>('library:get').then(setItems);
  useEffect(() => {
    load();
    window.addEventListener('vs-library', load);
    const off = on('library:thumb', ({id, thumb}: {id: string; thumb: string}) => setItems((l) => l.map((i) => (i.id === id ? {...i, thumb} : i))));
    const offP = on('library:progress', (p: {done?: number; total?: number}) => p.done !== undefined && setSync({done: p.done, total: p.total ?? 0}));
    return () => (window.removeEventListener('vs-library', load), off(), offP());
  }, []);

  const shown = useMemo(() => {
    const needle = q.toLowerCase();
    return items.filter((i) => (source === 'all' || i.source === source) && (!cat || i.categories.includes(cat)) && (!needle || `${i.title} ${i.prompt ?? ''} ${i.creator ?? ''}`.toLowerCase().includes(needle)));
  }, [items, q, cat, source]);

  const synced = items.some((i) => i.source === 'prompt-motion');
  const doSync = async () => {
    setSync({done: 0, total: 0});
    const n = await run(call<number>('library:sync'));
    setSync(null);
    if (n !== undefined) (toast(`Synced ${n} entries from prompt-motion.com`, 'info'), load(), window.dispatchEvent(new Event('vs-library')));
  };
  const picked = (i: LibraryItem) => directions.some((d) => d.title === i.title);
  const toggle = (i: LibraryItem) => {
    if (!i.prompt) return setDetail(i);
    setDirections(picked(i) ? directions.filter((d) => d.title !== i.title) : [...directions, {title: i.title, prompt: i.prompt}]);
  };

  return (
    <>
      <div className="lib-controls">
        <input placeholder="Search prompts…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="seg">
          {(['all', 'reference', 'preset', 'prompt-motion'] as const).map((s) => <button key={s} className={source === s ? 'on' : ''} onClick={() => setSource(s)}>{s === 'all' ? 'All' : s === 'reference' ? 'Mine' : s === 'preset' ? 'Presets' : 'prompt-motion'}</button>)}
        </div>
        <div className="cats">
          {CATS.map((c) => <button key={c} className={cat === c ? 'on' : ''} onClick={() => setCat(cat === c ? null : c)}>{c.replace('-', ' ')}</button>)}
        </div>
        {directions.length > 0 && <div className="muted small">{directions.length} direction{directions.length > 1 ? 's' : ''} selected. They will be blended into one style.</div>}
      </div>
      {!synced && (source === 'all' || source === 'prompt-motion') && (
        <div className="lib-sync">
          <div className="grow">
            <b>prompt-motion.com library</b>
            <span className="muted small">Hundreds of community motion prompts with previews. Synced to this Mac only.</span>
          </div>
          <button className="primary small" disabled={!!sync} onClick={doSync}><Icon name="download" size={13} /> {sync ? `Syncing ${sync.done}/${sync.total || '…'}` : 'Sync'}</button>
        </div>
      )}
      <VirtualGrid
        className="lib-vgrid"
        items={shown}
        minCol={130}
        gap={8}
        rowHeight={(w) => Math.round((w * 10) / 16) + 54}
        render={(i) => (
          <div className={`lib-card ${picked(i) ? 'picked' : ''}`} onClick={() => toggle(i)}>
            {i.thumb || i.poster ? (
              // poster as a plain image (reliable for webp); the preview video only loads while hovered
              <div className="thumb" onMouseEnter={() => setHover(i.id)} onMouseLeave={() => setHover(null)}>
                <img src={i.thumb ?? i.poster} alt="" loading="lazy" decoding="async" />
                {hover === i.id && i.preview && <video src={i.preview} autoPlay muted loop playsInline />}
              </div>
            ) : (
              <div className="thumb"><PresetArt item={i} /></div>
            )}
            <div className="lib-meta">
              <b>{i.title}</b>
              <span className="muted small">{i.kind === 'skill' ? 'Skill · ' : ''}{i.creator ? `@${i.creator}` : i.source === 'reference' ? 'My style' : 'Preset'}</span>
            </div>
            <button className="info" onClick={(e) => (e.stopPropagation(), setDetail(i))} title="Details">i</button>
            {picked(i) && <span className="check">✓</span>}
          </div>
        )}
        empty={<div className="muted small pad">{source === 'prompt-motion' && !synced ? '' : 'Nothing matches.'}</div>}
      />
      <div className="lib-foot">
        <span className="muted tiny">Sync prompt-motion, save reels and manage libraries in the Space (home screen). Type @ in the agent box to attach a style.</span>
      </div>

      {detail && (
        <div className="drawer" onClick={() => setDetail(null)}>
          <div className="drawer-body" onClick={(e) => e.stopPropagation()}>
            <div className="row"><b>{detail.title}</b><span className="spacer" /><button className="icon" onClick={() => setDetail(null)}><Icon name="x" /></button></div>
            {detail.preview && <video src={detail.preview} poster={detail.poster} controls autoPlay muted loop className="detail-video" />}
            {detail.creator && (
              <div className="muted small">
                by @{detail.creator} · <a onClick={() => call('open:external', detail.credit ?? detail.url)}>original post</a>
                {detail.url && <> · <a onClick={() => call('open:external', detail.url)}>prompt-motion</a></>}
              </div>
            )}
            {detail.prompt && <pre className="prompt-text">{detail.prompt}</pre>}
            {detail.skill && (
              <div className="skill">
                <p className="muted small">This entry is a Claude skill, not a prompt. Install it for Claude Code:</p>
                {detail.skill.install && <pre className="prompt-text">{detail.skill.install}</pre>}
                {detail.skill.repo && <a onClick={() => call('open:external', detail.skill!.repo)}>{detail.skill.repo}</a>}
              </div>
            )}
            {detail.prompt && (
              <div className="row">
                <span className="spacer" />
                <button className="primary" onClick={() => (toggle(detail), setDetail(null))}>{picked(detail) ? 'Remove direction' : 'Use as direction'}</button>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}

type MediaView = 'grid' | 'list';
type MediaFilter = 'all' | Media['type'];
const fmtDur = (s: number) => (s >= 60 ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : `${s.toFixed(1)}s`);
const nameOf = (src: string) => src.split('/').pop()!;

// Project media: grid or list, search, type filter, multi-select and actions; windowed so big bins stay fast.
function MediaBin({project, previewUrl, getFrame, run, toast}: Props) {
  const [over, setOver] = useState(false);
  const [view, setView] = useState<MediaView>(() => (localStorage.getItem('vs-media-view') as MediaView) || 'grid');
  const [filter, setFilter] = useState<MediaFilter>('all');
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'recent' | 'name' | 'type'>('recent');
  const [sel, setSel] = useState<string[]>([]);
  const [anchor, setAnchor] = useState<string | null>(null);
  const [menu, setMenu] = useState<MenuState>(null);
  const [peek, setPeek] = useState<Media | null>(null);
  const [cutting, setCutting] = useState<string[]>([]);
  useEffect(() => localStorage.setItem('vs-media-view', view), [view]);

  const used = useMemo(() => {
    const n = new Map<string, number>();
    for (const c of project.clips) if (c.src) n.set(c.src, (n.get(c.src) ?? 0) + 1);
    return n;
  }, [project.clips]);
  const counts = useMemo(() => {
    const c = {all: project.media.length, video: 0, image: 0, audio: 0};
    for (const m of project.media) c[m.type]++;
    return c;
  }, [project.media]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const l = project.media.filter((m) => (filter === 'all' || m.type === filter) && (!needle || nameOf(m.src).toLowerCase().includes(needle)));
    if (sort === 'recent') return [...l].reverse();
    if (sort === 'name') return [...l].sort((a, b) => nameOf(a.src).localeCompare(nameOf(b.src), undefined, {numeric: true}));
    return [...l].sort((a, b) => a.type.localeCompare(b.type) || nameOf(a.src).localeCompare(nameOf(b.src), undefined, {numeric: true}));
  }, [project.media, filter, q, sort]);
  // drop selections that left the bin
  useEffect(() => setSel((s) => s.filter((x) => project.media.some((m) => m.src === x))), [project.media]);

  const importPaths = (paths: string[]) => run(call('media:import', paths, {place: false}));
  const thumbOf = (m: Media) => (m.type === 'audio' ? null : `${previewUrl}.cache/thumbs/${nameOf(m.src)}.jpg`);
  const frames = (m: Media) => (m.type === 'image' ? project.fps * 5 : Math.max(1, Math.round(m.duration * project.fps)));
  const place = async (list: Media[], at: number) => {
    for (const m of list) {
      await run(call('op', 'addClip', {clip: {type: m.type, src: m.src, name: nameOf(m.src), start: at, duration: frames(m), ...(m.type !== 'image' && {sourceDuration: frames(m), trimBefore: 0, volume: 1})}}));
      at += frames(m);
    }
  };
  const ask = (list: Media[]) => window.dispatchEvent(new CustomEvent('vs-tag-assets', {detail: list.map((m) => m.src)}));
  const cutout = async (list: Media[]) => {
    const srcs = list.filter((m) => m.type === 'image').map((m) => m.src);
    if (!srcs.length) return;
    setCutting((c) => [...c, ...srcs]);
    toast(`Cutting out ${srcs.length} image${srcs.length > 1 ? 's' : ''}. The first run sets up the model, which takes a few minutes.`, 'info');
    const r = await run(call<string[]>('media:cutout', {srcs}));
    setCutting((c) => c.filter((x) => !srcs.includes(x)));
    if (r) toast(r.length ? `Added ${r.length} cutout${r.length > 1 ? 's' : ''} to the bin` : 'No clear subject found', 'info');
  };
  const remove = async (list: Media[]) => {
    const n = list.reduce((s, m) => s + (used.get(m.src) ?? 0), 0);
    if (n && !confirm(`${n} clip${n > 1 ? 's' : ''} on the timeline use ${list.length > 1 ? 'this media' : nameOf(list[0].src)}. Remove ${n > 1 ? 'them' : 'it'} too? You can undo this.`)) return;
    const r = await run(call('media:remove', {srcs: list.map((m) => m.src), withClips: n > 0}));
    if (r) (setSel([]), toast(`Removed ${list.length} item${list.length > 1 ? 's' : ''} from the bin. ⌘Z brings ${list.length > 1 ? 'them' : 'it'} back.`, 'info'));
  };

  const click = (e: React.MouseEvent, m: Media) => {
    if (e.shiftKey && anchor) {
      const a = shown.findIndex((x) => x.src === anchor);
      const b = shown.findIndex((x) => x.src === m.src);
      const range = shown.slice(Math.min(a, b), Math.max(a, b) + 1).map((x) => x.src);
      setSel([...new Set([...sel, ...range])]);
    } else if (e.metaKey || e.ctrlKey) setSel(sel.includes(m.src) ? sel.filter((x) => x !== m.src) : [...sel, m.src]);
    else setSel(sel.length === 1 && sel[0] === m.src ? [] : [m.src]);
    setAnchor(m.src);
  };
  const openMenu = (e: React.MouseEvent, m: Media) => {
    e.preventDefault();
    e.stopPropagation();
    const ids = sel.includes(m.src) ? sel : [m.src];
    if (!sel.includes(m.src)) setSel([m.src]);
    const list = project.media.filter((x) => ids.includes(x.src));
    const many = list.length > 1;
    const end = project.clips.reduce((n, c) => Math.max(n, c.start + c.duration), 0);
    const imgs = list.filter((x) => x.type === 'image').length;
    const items: MenuItem[] = [
      ...(!many ? [{label: 'Preview', hint: 'Space', onClick: () => setPeek(m)} as MenuItem, '-' as MenuItem] : []),
      {label: many ? `Add ${list.length} at playhead` : 'Add at playhead', onClick: () => place(list, getFrame())},
      {label: many ? `Add ${list.length} at the end` : 'Add at the end', onClick: () => place(list, end)},
      {label: many ? `Ask an agent about these ${list.length}…` : 'Ask an agent about this…', onClick: () => ask(list)},
      ...(!many && m.type === 'video' ? [{label: 'Break down with Scout', onClick: () => run(call('agent:inspire', {src: m.src})).then((r) => r && window.dispatchEvent(new Event('vs-library')))} as MenuItem] : []),
      ...(imgs ? [{label: imgs > 1 ? `Cut out subject (${imgs} images)` : 'Cut out subject', onClick: () => cutout(list)} as MenuItem] : []),
      '-',
      ...(!many ? [
        {label: 'Show in Finder', onClick: () => run(call('media:reveal', m.src))} as MenuItem,
        {label: 'Open in default app', onClick: () => run(call('media:open', m.src))} as MenuItem,
        {label: 'Copy name', onClick: () => navigator.clipboard.writeText(nameOf(m.src)).then(() => toast('Copied', 'info'))} as MenuItem,
        '-' as MenuItem,
      ] : []),
      {label: many ? `Remove ${list.length} from project` : 'Remove from project', hint: '⌫', danger: true, onClick: () => remove(list)},
    ];
    setMenu({x: e.clientX, y: e.clientY, items});
  };

  // keys while the bin has focus: space previews, delete removes, ⌘A selects all, Esc clears
  const onKey = (e: React.KeyboardEvent) => {
    if ((e.target as HTMLElement).closest('input, textarea, select')) return;
    const list = project.media.filter((x) => sel.includes(x.src));
    if (e.key === ' ' && list.length === 1) (e.preventDefault(), e.stopPropagation(), setPeek(peek ? null : list[0]));
    else if ((e.key === 'Backspace' || e.key === 'Delete') && list.length) (e.preventDefault(), e.stopPropagation(), remove(list));
    else if ((e.metaKey || e.ctrlKey) && e.key === 'a') (e.preventDefault(), e.stopPropagation(), setSel(shown.map((x) => x.src)));
    else if (e.key === 'Escape' && sel.length) (e.stopPropagation(), setSel([]));
  };

  const badge = (m: Media) => (
    <span className="mt-badges">
      <span className="mt-type"><Icon name={m.type === 'video' ? 'film' : m.type === 'audio' ? 'music' : 'image'} size={11} /></span>
      {(used.get(m.src) ?? 0) > 0 && <span className="mt-used" title={`On the timeline ${used.get(m.src)}×`}>{used.get(m.src)}</span>}
    </span>
  );
  const tile = (m: Media) => {
    const on = sel.includes(m.src);
    const t = thumbOf(m);
    const meta = m.type === 'image' ? (m.width ? `${m.width}×${m.height}` : 'image') : fmtDur(m.duration);
    return (
      <div
        className={`mtile ${view} ${on ? 'on' : ''} ${cutting.includes(m.src) ? 'busy' : ''}`}
        draggable
        onDragStart={(e) => e.dataTransfer.setData('application/x-vs-media', m.src)}
        onClick={(e) => click(e, m)}
        onDoubleClick={() => place([m], getFrame())}
        onContextMenu={(e) => openMenu(e, m)}
        title={`${nameOf(m.src)}\nDouble-click to add at the playhead, drag onto the timeline, right-click for more`}
      >
        <div className={`mt-thumb ${m.type}`}>
          {t ? <Thumb src={t} fallback={m.type === 'image' ? `${previewUrl}${m.src}` : undefined} /> : <Icon name="music" size={view === 'grid' ? 22 : 14} />}
          {view === 'grid' && badge(m)}
          {view === 'grid' && m.type !== 'image' && <span className="mt-dur">{fmtDur(m.duration)}</span>}
          {cutting.includes(m.src) && <span className="mt-spin"><i className="spin" /></span>}
        </div>
        <div className="mt-meta">
          <span className="mt-name ellipsis">{nameOf(m.src)}</span>
          {view === 'list' && <span className="mt-sub">{m.type} · {meta}{m.width && m.type === 'video' ? ` · ${m.width}×${m.height}` : ''}{(used.get(m.src) ?? 0) > 0 ? ` · on timeline` : ''}</span>}
        </div>
        <div className="mt-actions">
          <button className="mt-btn" title="Add at playhead" onClick={(e) => (e.stopPropagation(), place([m], getFrame()))}><Icon name="plus" size={13} /></button>
          <button className="mt-btn" title="More" onClick={(e) => openMenu(e, m)}><Icon name="more" size={13} /></button>
        </div>
      </div>
    );
  };

  const picked = project.media.filter((x) => sel.includes(x.src));
  return (
    <div
      className={`media-bin ${over ? 'over' : ''}`}
      tabIndex={-1}
      onKeyDown={onKey}
      onDragOver={(e) => e.dataTransfer.types.includes('Files') && (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const paths = [...e.dataTransfer.files].map((f) => window.studio.pathForFile(f)).filter(Boolean);
        if (paths.length) importPaths(paths);
      }}
    >
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
      <div className="mb-bar">
        <label className="mb-search"><Icon name="search" size={13} /><input placeholder="Search media" value={q} onChange={(e) => setQ(e.target.value)} /></label>
        <button className="icon" title="Import media" onClick={() => run(call('media:pick', {place: false}))}><Icon name="upload" size={15} /></button>
        <div className="seg mb-view">
          <button className={view === 'grid' ? 'on' : ''} title="Grid" onClick={() => setView('grid')}><Icon name="grid" size={13} /></button>
          <button className={view === 'list' ? 'on' : ''} title="List" onClick={() => setView('list')}><Icon name="list" size={13} /></button>
        </div>
      </div>
      <div className="mb-filters">
        {(['all', 'video', 'image', 'audio'] as const).map((f) => (
          <button key={f} className={filter === f ? 'on' : ''} disabled={f !== 'all' && !counts[f]} onClick={() => setFilter(f)}>
            {f === 'all' ? 'All' : f[0].toUpperCase() + f.slice(1) + 's'} <span>{counts[f]}</span>
          </button>
        ))}
        <span className="spacer" />
        <select className="mb-sort" value={sort} onChange={(e) => setSort(e.target.value as any)} title="Sort">
          <option value="recent">Newest</option>
          <option value="name">Name</option>
          <option value="type">Type</option>
        </select>
      </div>
      <VirtualGrid
        className={`mb-grid ${view}`}
        items={shown}
        minCol={view === 'grid' ? 120 : 10000}
        gap={view === 'grid' ? 10 : 2}
        rowHeight={(w) => (view === 'grid' ? Math.round(w * 0.62) + 26 : 48)}
        render={(m) => tile(m)}
        empty={
          <div className="mb-empty" onClick={() => !project.media.length && run(call('media:pick', {place: false}))}>
            <Icon name="upload" size={22} />
            <b>{project.media.length ? 'Nothing matches' : 'Drop footage, audio or images'}</b>
            <span className="muted small">{project.media.length ? 'Try another search or filter.' : 'or click to browse. Agents can use everything here.'}</span>
          </div>
        }
      />
      {picked.length > 1 && (
        <div className="mb-selbar">
          <b>{picked.length} selected</b>
          <span className="spacer" />
          <button className="ghost small" title="Add at playhead" onClick={() => place(picked, getFrame())}><Icon name="plus" size={13} /> Add</button>
          <button className="ghost small" title="Ask an agent about these" onClick={() => ask(picked)}><Icon name="sparkles" size={13} /> Ask</button>
          <button className="ghost small danger" title="Remove from project" onClick={() => remove(picked)}><Icon name="trash" size={13} /></button>
          <button className="icon" title="Clear selection" onClick={() => setSel([])}><Icon name="x" size={13} /></button>
        </div>
      )}
      {peek && <MediaPeek m={peek} url={`${previewUrl}${peek.src}`} used={used.get(peek.src) ?? 0} onClose={() => setPeek(null)} onAdd={() => (place([peek], getFrame()), setPeek(null))} />}
    </div>
  );
}

// Lazy thumbnail; images fall back to the original file when no cached thumbnail exists.
function Thumb({src, fallback}: {src: string; fallback?: string}) {
  const [url, setUrl] = useState(src);
  const [dead, setDead] = useState(false);
  useEffect(() => (setUrl(src), setDead(false)), [src]);
  if (dead) return <Icon name="image" size={18} />;
  return <img src={url} alt="" loading="lazy" decoding="async" draggable={false} onError={() => (fallback && url !== fallback ? setUrl(fallback) : setDead(true))} />;
}

function MediaPeek({m, url, used, onClose, onAdd}: {m: Media; url: string; used: number; onClose: () => void; onAdd: () => void}) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => (e.key === 'Escape' || (e.key === ' ' && !(e.target as HTMLElement).closest('video, audio'))) && (e.preventDefault(), onClose());
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return createPortal(
    <div className="peek-bg" onClick={onClose}>
      <div className="peek" onClick={(e) => e.stopPropagation()}>
        <div className="peek-stage">
          {m.type === 'video' ? <video src={url} controls autoPlay /> : m.type === 'audio' ? <audio src={url} controls autoPlay /> : <img src={url} alt="" />}
        </div>
        <div className="peek-bar">
          <div className="grow">
            <b className="ellipsis">{nameOf(m.src)}</b>
            <span className="muted small">{m.type}{m.duration ? ` · ${fmtDur(m.duration)}` : ''}{m.width ? ` · ${m.width}×${m.height}` : ''}{used ? ` · on the timeline ${used}×` : ''}</span>
          </div>
          <button className="primary small" onClick={onAdd}><Icon name="plus" size={13} /> Add at playhead</button>
          <button className="icon" title="Close (Esc)" onClick={onClose}><Icon name="x" size={15} /></button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
