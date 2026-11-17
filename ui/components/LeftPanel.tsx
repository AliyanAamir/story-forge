import React, {useEffect, useMemo, useState} from 'react';
import {Icon} from './Icon';
import {call, Direction, LibraryItem, on, Project} from '../api';

type Props = {
  project: Project; previewUrl: string; frame: number; directions: Direction[]; setDirections: (d: Direction[]) => void;
  run: <T>(p: Promise<T>) => Promise<T | undefined>; toast: (t: string, k?: 'error' | 'info') => void;
};

const CATS = ['product-ui', 'phone', 'charts', 'diagrams', 'kinetic-type', 'shapes', 'particles', 'characters', 'photos', 'music', 'code'];

export function LeftPanel(props: Props) {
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
}

function Library({directions, setDirections, run, toast}: Props) {
  const [items, setItems] = useState<LibraryItem[]>([]);
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<string | null>(null);
  const [source, setSource] = useState<'all' | LibraryItem['source']>('all');
  const [detail, setDetail] = useState<LibraryItem | null>(null);
  const [hover, setHover] = useState<string | null>(null);

  // Scout can add styles while a project is open; reload when it does
  const load = () => call<LibraryItem[]>('library:get').then(setItems);
  useEffect(() => {
    load();
    window.addEventListener('vs-library', load);
    const off = on('library:thumb', ({id, thumb}: {id: string; thumb: string}) => setItems((l) => l.map((i) => (i.id === id ? {...i, thumb} : i))));
    return () => (window.removeEventListener('vs-library', load), off());
  }, []);

  const shown = useMemo(() => {
    const needle = q.toLowerCase();
    return items.filter((i) => (source === 'all' || i.source === source) && (!cat || i.categories.includes(cat)) && (!needle || `${i.title} ${i.prompt ?? ''} ${i.creator ?? ''}`.toLowerCase().includes(needle)));
  }, [items, q, cat, source]);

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
      <div className="lib-grid">
        {shown.map((i) => (
          <div key={i.id} className={`lib-card ${picked(i) ? 'picked' : ''}`} onClick={() => toggle(i)}>
            {i.thumb || i.poster ? (
              // poster as a plain image (reliable for webp); the preview video only loads while hovered
              <div className="thumb" onMouseEnter={() => setHover(i.id)} onMouseLeave={() => setHover(null)}>
                <img src={i.thumb ?? i.poster} alt="" loading="lazy" />
                {hover === i.id && i.preview && <video src={i.preview} autoPlay muted loop playsInline />}
              </div>
            ) : (
              <div className="thumb preset-thumb">{i.categories[0]?.replace('-', ' ')}</div>
            )}
            <div className="lib-meta">
              <b>{i.title}</b>
              <span className="muted small">{i.kind === 'skill' ? 'Skill · ' : ''}{i.creator ? `@${i.creator}` : 'Preset'}</span>
            </div>
            <button className="info" onClick={(e) => (e.stopPropagation(), setDetail(i))} title="Details">i</button>
            {picked(i) && <span className="check">✓</span>}
          </div>
        ))}
        {!shown.length && <div className="muted small pad">Nothing matches.</div>}
      </div>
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

function MediaBin({project, previewUrl, frame, run}: Props) {
  const [over, setOver] = useState(false);
  const importPaths = (paths: string[]) => run(call('media:import', paths, {place: false}));
  return (
    <div
      className={`media-bin ${over ? 'over' : ''}`}
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const paths = [...e.dataTransfer.files].map((f) => window.studio.pathForFile(f)).filter(Boolean);
        if (paths.length) importPaths(paths);
      }}
    >
      <div className="row pad">
        <button className="primary" onClick={() => run(call('media:pick', {place: false}))}>Import media</button>
        <span className="muted small">or drop files here</span>
      </div>
      <div className="media-list">
        {project.media.map((m) => (
          <div
            key={m.src}
            className="media-item"
            draggable
            onDragStart={(e) => e.dataTransfer.setData('application/x-vs-media', m.src)}
            onDoubleClick={() => run(call('op', 'addClip', {clip: {type: m.type, src: m.src, name: m.src.split('/').pop(), start: frame, duration: m.type === 'image' ? project.fps * 5 : Math.max(1, Math.round(m.duration * project.fps)), ...(m.type !== 'image' && {sourceDuration: Math.round(m.duration * project.fps), trimBefore: 0, volume: 1})}}))}
            title="Drag onto the timeline, or double-click to place at the playhead"
          >
            {m.type === 'audio' ? <div className="media-thumb audio"><Icon name="music" /></div> : <img className="media-thumb" src={m.type === 'image' ? `${previewUrl}${m.src}` : `${previewUrl}.cache/thumbs/${m.src.split('/').pop()}.jpg`} />}
            <div>
              <div className="ellipsis">{m.src.split('/').pop()}</div>
              <div className="muted small">{m.type}{m.duration ? ` · ${m.duration.toFixed(1)}s` : ''}{m.width ? ` · ${m.width}×${m.height}` : ''}</div>
            </div>
          </div>
        ))}
        {!project.media.length && <div className="muted small pad">No media yet. Import video, audio or images to edit them on the timeline.</div>}
      </div>
    </div>
  );
}
