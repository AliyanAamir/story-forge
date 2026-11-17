import React, {useEffect, useMemo, useRef, useState} from 'react';
import {Icon} from './Icon';
import {Agent, Clip, end, Gesture, op, Project, projectDuration, snap, tc} from '../api';
import {Cursor} from './Preview';
import {Avatar} from './Avatar';
import {ContextMenu, MenuItem, MenuState} from './ContextMenu';

const HEADER = 132;
const RULER = 28;
const ROW = {video: 58, audio: 46};
const TYPE_COLOR: Record<Clip['type'], string> = {scene: '#c9a24a', video: '#4a7bd0', image: '#3a9a92', audio: '#3f9a68', text: '#c8704a'};

type Ghost = {id: string; start: number; duration: number; track: string};
type Props = {
  project: Project; frame: number; seek: (f: number) => void; selection: string[]; setSelection: (s: string[]) => void;
  agents: Agent[]; previewUrl: string; doOp: (name: string, args: object) => Promise<any>; run: <T>(p: Promise<T>) => Promise<T | undefined>;
  onSplit: () => void; onDelete: (ripple: boolean) => void; onAddText: () => void;
  onAskAgent: (ids: string[]) => void; toast: (t: string, k?: 'error' | 'info') => void; gestures: Gesture[];
};

// shortcut: clipboard lives in memory for this window only, use the system clipboard if cross-project paste is wanted
let clipboard: Clip[] = [];

export function Timeline({project, frame, seek, selection, setSelection, agents, previewUrl, doOp, run, onSplit, onDelete, onAddText, onAskAgent, toast, gestures}: Props) {
  const [menu, setMenu] = useState<MenuState>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [ppf, setPpf] = useState(3); // pixels per frame
  const [snapOn, setSnapOn] = useState(true);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [dropHint, setDropHint] = useState<{frame: number; track?: string} | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const lanes = useRef<HTMLDivElement>(null);

  const rows = useMemo(() => {
    let y = 0;
    return project.tracks.map((t) => {
      const r = {track: t, top: y, height: ROW[t.kind]};
      y += r.height;
      return r;
    });
  }, [project.tracks]);
  const rowsHeight = rows.reduce((n, r) => n + r.height, 0);
  const total = projectDuration(project);
  const width = Math.max((total + project.fps * 20) * ppf, 1200);
  const clips = project.clips.map((c) => (ghost?.id === c.id ? {...c, ...ghost} : c));

  // keep the playhead in view while playing
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const x = frame * ppf;
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - HEADER - 40) el.scrollLeft = Math.max(0, x - 80);
  }, [frame, ppf]);

  const frameAt = (clientX: number) => {
    const rect = lanes.current!.getBoundingClientRect();
    return Math.max(0, Math.round((clientX - rect.left) / ppf));
  };
  const rowAt = (clientY: number) => {
    const y = clientY - lanes.current!.getBoundingClientRect().top;
    return rows.find((r) => y >= r.top && y < r.top + r.height);
  };

  const scrub = (e: React.PointerEvent) => {
    seek(frameAt(e.clientX));
    const move = (ev: PointerEvent) => seek(frameAt(ev.clientX));
    const up = () => (window.removeEventListener('pointermove', move), window.removeEventListener('pointerup', up));
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // one drag handler for move, trim-left and trim-right; commits a single op on release
  const drag = (e: React.PointerEvent, c: Clip, mode: 'move' | 'left' | 'right') => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (project.tracks.find((t) => t.id === c.track)?.locked) return;
    const additive = e.shiftKey || e.metaKey;
    if (!selection.includes(c.id)) setSelection(additive ? [...selection, c.id] : [c.id]);
    const x0 = e.clientX;
    const pts = [0, frame, ...project.clips.filter((o) => o.id !== c.id).flatMap((o) => [o.start, end(o)])];
    const thr = snapOn ? 8 / ppf : 0;
    let g: Ghost = {id: c.id, start: c.start, duration: c.duration, track: c.track};
    let moved = false;
    const kind = project.tracks.find((t) => t.id === c.track)!.kind;
    const maxLen = c.sourceDuration ? c.sourceDuration - (c.trimBefore ?? 0) : Infinity;
    const move = (ev: PointerEvent) => {
      const df = Math.round((ev.clientX - x0) / ppf);
      if (!moved && Math.abs(ev.clientX - x0) < 3) return;
      moved = true;
      if (mode === 'move') {
        let start = Math.max(0, c.start + df);
        const sStart = snap(start, pts, thr);
        const sEnd = snap(start + c.duration, pts, thr) - c.duration;
        start = sStart !== start ? sStart : sEnd !== start ? sEnd : start;
        const row = rowAt(ev.clientY);
        g = {...g, start: Math.max(0, start), track: row && row.track.kind === kind && !row.track.locked ? row.track.id : g.track};
      } else if (mode === 'left') {
        const minStart = c.type === 'video' || c.type === 'audio' ? c.start - (c.trimBefore ?? 0) : 0;
        const start = Math.min(Math.max(snap(c.start + df, pts, thr), minStart, 0), end(c) - 1);
        g = {...g, start, duration: end(c) - start};
      } else {
        const e2 = Math.max(snap(end(c) + df, pts, thr), c.start + 1);
        g = {...g, duration: Math.min(e2 - c.start, maxLen)};
      }
      setGhost(g);
    };
    const up = async () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!moved) return setGhost(null);
      if (mode === 'move') await doOp('updateClip', {id: c.id, patch: {start: g.start, track: g.track}});
      else if (mode === 'left') await doOp('trimClip', {id: c.id, edges: {start: g.start}});
      else await doOp('trimClip', {id: c.id, edges: {end: g.start + g.duration}});
      setGhost(null);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  // drops: files from Finder, or media dragged from the bin
  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDropHint(null);
    const at = frameAt(e.clientX);
    const row = rowAt(e.clientY);
    const binSrc = e.dataTransfer.getData('application/x-vs-media');
    if (binSrc) {
      const m = project.media.find((x) => x.src === binSrc);
      if (!m) return;
      const frames = m.type === 'image' ? project.fps * 5 : Math.max(1, Math.round(m.duration * project.fps));
      const wantKind = m.type === 'audio' ? 'audio' : 'video';
      const track = row?.track.kind === wantKind ? row.track.id : undefined;
      const id = await doOp('addClip', {clip: {type: m.type, src: m.src, name: m.src.split('/').pop(), start: at, duration: frames, track, ...(m.type !== 'image' && {sourceDuration: frames, trimBefore: 0, volume: 1})}});
      if (typeof id === 'string') setSelection([id]);
      return;
    }
    const paths = [...e.dataTransfer.files].map((f) => window.studio.pathForFile(f)).filter(Boolean);
    if (paths.length) await run(window.studio.call('media:import', paths, {place: true, at}));
  };

  const ticks = useMemo(() => {
    const secPx = project.fps * ppf;
    const step = [1, 2, 5, 10, 15, 30, 60].find((s) => s * secPx >= 70) ?? 120;
    const out: number[] = [];
    for (let s = 0; s * project.fps * ppf < width; s += step) out.push(s);
    return out;
  }, [ppf, project.fps, width]);

  const focusOf = (clipId: string) => agents.filter((a) => a.focus === clipId);

  const copy = (ids: string[]) => {
    clipboard = project.clips.filter((c) => ids.includes(c.id));
    if (clipboard.length) toast(`Copied ${clipboard.length} clip${clipboard.length > 1 ? 's' : ''}`, 'info');
  };
  // paste keeps the clips' spacing, starts at `at`, prefers their old track and falls back to any free one
  const paste = async (at: number, track?: string) => {
    if (!clipboard.length) return;
    const first = Math.min(...clipboard.map((c) => c.start));
    const ids: string[] = [];
    for (const {id: _, ...c} of clipboard) {
      const kind = project.tracks.find((t) => t.id === c.track)?.kind;
      const want = track && project.tracks.find((t) => t.id === track)?.kind === kind ? track : c.track;
      const clip = {...c, start: at + c.start - first};
      const id = await op('addClip', {clip: {...clip, track: want}}).catch(() => op('addClip', {clip: {...clip, track: undefined}})).catch((e) => toast(String(e.message ?? e)));
      if (typeof id === 'string') ids.push(id);
    }
    setSelection(ids);
  };

  // ⌘C / ⌘X / ⌘V for clips; everything else is handled by the app-wide shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || (e.target as HTMLElement).closest('input, textarea, select, [contenteditable]')) return;
      const k = e.key.toLowerCase();
      if (k === 'c' && selection.length) (e.preventDefault(), copy(selection));
      else if (k === 'x' && selection.length) (e.preventDefault(), copy(selection), onDelete(false));
      else if (k === 'v' && clipboard.length) (e.preventDefault(), paste(frame));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const clipMenu = (e: React.MouseEvent, c: Clip) => {
    e.preventDefault();
    e.stopPropagation();
    const ids = selection.includes(c.id) ? selection : [c.id];
    if (!selection.includes(c.id)) setSelection([c.id]);
    const targets = project.clips.filter((x) => ids.includes(x.id));
    const many = targets.length > 1;
    const media = targets.every((x) => x.type === 'video' || x.type === 'audio');
    const visual = targets.every((x) => x.type !== 'audio');
    const locked = targets.some((x) => project.tracks.find((t) => t.id === x.track)?.locked);
    const each = (patch: (x: Clip) => Partial<Clip>) => () => targets.forEach((x) => doOp('updateClip', {id: x.id, patch: patch(x)}));
    const under = targets.filter((x) => x.start < frame && end(x) > frame);
    const items: MenuItem[] = [
      {label: c.type === 'scene' ? 'Ask an agent to revise…' : many ? `Ask an agent about these ${targets.length} clips…` : 'Ask an agent to edit…', onClick: () => onAskAgent(ids)},
      '-',
      {label: 'Split at playhead', hint: 'S', disabled: !under.length || locked, onClick: () => under.forEach((x) => doOp('splitClip', {id: x.id, frame}))},
      {label: 'Duplicate', hint: '⌘D', disabled: locked, onClick: () => ids.forEach((id) => doOp('duplicateClip', {id}))},
      {label: 'Copy', hint: '⌘C', onClick: () => copy(ids)},
      {label: 'Cut', hint: '⌘X', disabled: locked, onClick: () => (copy(ids), doOp('deleteClips', {ids}).then(() => setSelection([])))},
      {label: 'Paste at playhead', hint: '⌘V', disabled: !clipboard.length, onClick: () => paste(frame, c.track)},
      '-',
      ...(media ? [{label: 'Speed', disabled: locked, sub: [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4].map((v) => ({label: `${v}×`, checked: targets.every((x) => (x.speed ?? 1) === v), onClick: each((x) => ({speed: v, duration: Math.max(1, Math.round((x.duration * (x.speed ?? 1)) / v))}))}))} as MenuItem,
        {label: targets.every((x) => (x.volume ?? 1) === 0) ? 'Unmute clip' : 'Mute clip', disabled: locked, onClick: each((x) => ({volume: (x.volume ?? 1) === 0 ? 1 : 0}))} as MenuItem] : []),
      ...(visual ? [{label: 'Transition', disabled: locked, sub: (['fade', 'slide', 'zoom', 'wipe'] as const).map((t) => ({label: t[0].toUpperCase() + t.slice(1), checked: targets.every((x) => (x.fadeIn || x.fadeOut) && (x.transition ?? 'fade') === t), onClick: each((x) => ({transition: t, fadeIn: x.fadeIn || Math.round(project.fps / 2), fadeOut: x.fadeOut || Math.round(project.fps / 2)}))})).concat([{label: 'None', checked: targets.every((x) => !x.fadeIn && !x.fadeOut), onClick: each(() => ({fadeIn: 0, fadeOut: 0}))}])} as MenuItem] : []),
      {label: 'Fade in and out', hint: '½s', disabled: locked, onClick: each(() => ({fadeIn: Math.round(project.fps / 2), fadeOut: Math.round(project.fps / 2)}))},
      '-',
      {label: 'Move to new track', disabled: many || locked, onClick: () => doOp('clipToNewTrack', {id: c.id})},
      {label: 'Jump to start', onClick: () => seek(c.start)},
      {label: 'Jump to end', onClick: () => seek(end(c) - 1)},
      '-',
      {label: many ? `Delete ${targets.length} clips` : 'Delete', hint: '⌫', danger: true, disabled: locked, onClick: () => doOp('deleteClips', {ids}).then(() => setSelection([]))},
      {label: 'Ripple delete', hint: '⇧⌫', danger: true, disabled: locked, onClick: () => doOp('deleteClips', {ids, ripple: true}).then(() => setSelection([]))},
    ];
    setMenu({x: e.clientX, y: e.clientY, items});
  };

  const laneMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const at = frameAt(e.clientX);
    const row = rowAt(e.clientY);
    const items: MenuItem[] = [
      {label: `Paste here (${tc(at, project.fps)})`, hint: '⌘V', disabled: !clipboard.length, onClick: () => paste(at, row?.track.id)},
      {label: 'Add text here', hint: 'T', onClick: () => (seek(at), setTimeout(onAddText))},
      {label: 'Move playhead here', onClick: () => seek(at)},
      '-',
      ...(row ? [{label: `Select all on ${row.track.name}`, onClick: () => setSelection(project.clips.filter((c) => c.track === row.track.id).map((c) => c.id))} as MenuItem] : []),
      {label: 'Select all clips', hint: '⌘A', onClick: () => setSelection(project.clips.map((c) => c.id))},
      {label: 'Select everything after here', onClick: () => setSelection(project.clips.filter((c) => c.start >= at).map((c) => c.id))},
      '-',
      {label: 'Add video track', onClick: () => doOp('addTrack', {kind: 'video'})},
      {label: 'Add audio track', onClick: () => doOp('addTrack', {kind: 'audio'})},
    ];
    setMenu({x: e.clientX, y: e.clientY, items});
  };

  const trackMenu = (e: React.MouseEvent, t: Project['tracks'][number]) => {
    e.preventDefault();
    const empty = !project.clips.some((c) => c.track === t.id);
    const items: MenuItem[] = [
      {label: 'Rename', onClick: () => setRenaming(t.id)},
      t.kind === 'video' ? {label: t.hidden ? 'Show track' : 'Hide track', onClick: () => doOp('updateTrack', {id: t.id, patch: {hidden: !t.hidden}})} : {label: t.muted ? 'Unmute track' : 'Mute track', onClick: () => doOp('updateTrack', {id: t.id, patch: {muted: !t.muted}})},
      {label: t.locked ? 'Unlock track' : 'Lock track', onClick: () => doOp('updateTrack', {id: t.id, patch: {locked: !t.locked}})},
      {label: 'Select all on track', onClick: () => setSelection(project.clips.filter((c) => c.track === t.id).map((c) => c.id))},
      '-',
      {label: `Add ${t.kind} track`, onClick: () => doOp('addTrack', {kind: t.kind})},
      {label: empty ? 'Delete track' : 'Delete track (empty it first)', danger: true, disabled: !empty, onClick: () => doOp('deleteTrack', {id: t.id})},
    ];
    setMenu({x: e.clientX, y: e.clientY, items});
  };

  return (
    <div className="timeline">
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
      <div className="tl-toolbar">
        <button className="ghost" onClick={onSplit} title="Split at playhead (S or ⌘B)"><Icon name="scissors" /> Split</button>
        <button className="ghost" disabled={!selection.length} onClick={() => onDelete(false)} title="Delete (⌫)"><Icon name="trash" /> Delete</button>
        <button className="ghost" disabled={!selection.length} onClick={() => onDelete(true)} title="Ripple delete (⇧⌫)">Ripple delete</button>
        <button className="ghost" onClick={onAddText} title="Add text at playhead (T)"><Icon name="type" /> Text</button>
        <span className="sep" />
        <button className="ghost" onClick={() => doOp('addTrack', {kind: 'video'})}><Icon name="plus" /> Video track</button>
        <button className="ghost" onClick={() => doOp('addTrack', {kind: 'audio'})}><Icon name="plus" /> Audio track</button>
        <span className="spacer" />
        <label className={`toggle ${snapOn ? 'on' : ''}`}><input type="checkbox" checked={snapOn} onChange={(e) => setSnapOn(e.target.checked)} /> Snap</label>
        <span className="muted small">Zoom</span>
        <input type="range" min={0.3} max={14} step={0.1} value={ppf} onChange={(e) => setPpf(Number(e.target.value))} />
      </div>
      <div
        className="tl-body"
        ref={scroller}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) setPpf((p) => Math.min(14, Math.max(0.3, p * (e.deltaY > 0 ? 0.9 : 1.1))));
        }}
        onDragOver={(e) => {
          e.preventDefault();
          if (lanes.current) setDropHint({frame: frameAt(e.clientX), track: rowAt(e.clientY)?.track.id});
        }}
        onDragLeave={() => setDropHint(null)}
        onDrop={onDrop}
      >
        <div className="tl-inner" style={{width: width + HEADER, height: RULER + rowsHeight + 24}}>
          <div className="tl-heads" style={{width: HEADER}}>
            <div className="tl-corner" style={{height: RULER}}>{tc(frame, project.fps)}</div>
            {rows.map(({track: t, height}) => (
              <div key={t.id} className={`tl-head ${t.kind}`} style={{height}} onContextMenu={(e) => trackMenu(e, t)}>
                {renaming === t.id
                  ? <input className="tname" autoFocus defaultValue={t.name} onBlur={(e) => (setRenaming(null), e.target.value.trim() && doOp('updateTrack', {id: t.id, patch: {name: e.target.value.trim().slice(0, 24)}}))} onKeyDown={(e) => (e.key === 'Enter' || e.key === 'Escape') && (e.key === 'Escape' && (e.currentTarget.value = t.name), e.currentTarget.blur())} />
                  : <span className="tname" onDoubleClick={() => setRenaming(t.id)} title="Double-click or right-click to rename">{t.name}</span>}
                {t.kind === 'video'
                  ? <button className={`icon ${t.hidden ? 'off' : ''}`} title={t.hidden ? 'Show track' : 'Hide track'} onClick={() => doOp('updateTrack', {id: t.id, patch: {hidden: !t.hidden}})}><Icon name={t.hidden ? 'eyeOff' : 'eye'} size={14} /></button>
                  : <button className={`icon ${t.muted ? 'off' : ''}`} title={t.muted ? 'Unmute' : 'Mute'} onClick={() => doOp('updateTrack', {id: t.id, patch: {muted: !t.muted}})}><Icon name={t.muted ? 'volumeOff' : 'volume'} size={14} /></button>}
                <button className={`icon ${t.locked ? 'off' : ''}`} title={t.locked ? 'Unlock' : 'Lock'} onClick={() => doOp('updateTrack', {id: t.id, patch: {locked: !t.locked}})}><Icon name={t.locked ? 'lock' : 'unlock'} size={14} /></button>
                {!project.clips.some((c) => c.track === t.id) && <button className="icon" title="Remove empty track" onClick={() => doOp('deleteTrack', {id: t.id})}><Icon name="x" size={14} /></button>}
              </div>
            ))}
          </div>
          <div className="tl-main" style={{left: HEADER, width}}>
            <div className="ruler" style={{height: RULER}} onPointerDown={scrub}>
              {ticks.map((s) => (
                <span key={s} className="tick" style={{left: s * project.fps * ppf}}>{s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s}s`}</span>
              ))}
              <div className="playhead-cap" style={{left: frame * ppf}} />
            </div>
            <div className="lanes" ref={lanes} style={{height: rowsHeight + 24}} onPointerDown={(e) => e.button === 0 && (setSelection([]), scrub(e))} onContextMenu={laneMenu}>
              {rows.map(({track: t, top, height}) => (
                <div key={t.id} className={`lane ${t.kind} ${dropHint?.track === t.id ? 'drop' : ''} ${t.locked ? 'locked' : ''}`} style={{top, height}} />
              ))}
              {clips.map((c) => {
                const row = rows.find((r) => r.track.id === c.track);
                if (!row) return null;
                const workers = focusOf(c.id);
                const sel = selection.includes(c.id);
                const thumb = c.type === 'video' && c.src ? `${previewUrl}.cache/thumbs/${c.src.split('/').pop()}.jpg` : c.type === 'image' && c.src ? `${previewUrl}${c.src}` : null;
                return (
                  <div
                    key={c.id}
                    className={`clip ${c.type} ${sel ? 'selected' : ''} ${workers.length ? 'working' : ''} ${row.track.hidden || row.track.muted ? 'dim' : ''}`}
                    style={{left: c.start * ppf, width: Math.max(4, c.duration * ppf), top: row.top + 3, height: row.height - 6, ['--clip' as any]: TYPE_COLOR[c.type], ['--agent' as any]: workers[0]?.color, backgroundImage: thumb ? `url("${thumb}")` : undefined}}
                    onPointerDown={(e) => drag(e, c, 'move')}
                    onDoubleClick={(e) => (e.stopPropagation(), seek(c.start))}
                    onContextMenu={(e) => clipMenu(e, c)}
                    title={c.brief ?? c.text ?? c.src ?? c.name}
                  >
                    <div className="handle l" onPointerDown={(e) => drag(e, c, 'left')} />
                    <div className="clip-label">
                      {c.type !== 'video' && c.type !== 'image' && <Icon name={c.type === 'scene' ? 'sparkles' : c.type === 'text' ? 'type' : 'music'} size={12} />}<b>{c.name ?? c.scene ?? c.text ?? c.src?.split('/').pop()}</b>
                      <span>{(c.duration / project.fps).toFixed(1)}s</span>
                    </div>
                    {(c.type === 'audio' || (c.type === 'video' && project.media.find((m) => m.src === c.src)?.hasAudio)) && c.src && (
                      <Wave url={`${previewUrl}.cache/waves/${c.src.split('/').pop()}.json`} from={(c.trimBefore ?? 0) / project.fps} seconds={(c.duration * (c.speed ?? 1)) / project.fps} />
                    )}
                    <div className="handle r" onPointerDown={(e) => drag(e, c, 'right')} />
                  </div>
                );
              })}
              {/* agent cursors glide to the clip each agent is working on */}
              {/* agent cursors appear only while an agent actually changes a clip */}
              {gestures.map((g) => {
                const rowOf = (t: string) => rows.find((r) => r.track.id === t);
                const a = rowOf(g.from.track);
                const b = rowOf(g.to.track) ?? a;
                if (!a || !b) return null;
                // where the hand is: middle of the clip for moves and adds, the edge for trims, the cut for splits
                const at = (p: Gesture['from'], row: typeof a) => ({
                  x: (g.kind === 'trim' ? (g.edge === 'left' ? p.start : p.start + p.duration) : g.kind === 'split' && g.at !== undefined ? g.at : p.start + Math.min(p.duration / 2, 40 / ppf)) * ppf,
                  y: row.top + row.height / 2 - 6,
                });
                return <GestureCursor key={g.id} g={g} from={at(g.from, a)} to={at(g.to, b)} ghost={g.kind === 'move' ? {w: g.to.duration * ppf, h: b.height - 6, dx: g.to.start * ppf - at(g.to, b).x, dy: b.top + 3 - at(g.to, b).y} : null} />;
              })}
              {dropHint && <div className="drop-line" style={{left: dropHint.frame * ppf}} />}
              <div className="playhead" style={{left: frame * ppf}} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// Peaks are 50 per second of source (core/project.mjs PEAKS_PER_SEC); fetched once per file.
const PEAKS_PER_SEC = 50;
const peakCache = new Map<string, Promise<number[]>>();
function Wave({url, from, seconds}: {url: string; from: number; seconds: number}) {
  const [peaks, setPeaks] = React.useState<number[] | null>(null);
  React.useEffect(() => {
    if (!peakCache.has(url)) peakCache.set(url, fetch(url).then((r) => (r.ok ? r.json() : [])).catch(() => []));
    let live = true;
    peakCache.get(url)!.then((p) => live && setPeaks(p));
    return () => void (live = false);
  }, [url]);
  if (!peaks?.length) return null;
  const slice = peaks.slice(Math.floor(from * PEAKS_PER_SEC), Math.ceil((from + seconds) * PEAKS_PER_SEC));
  if (!slice.length) return null;
  const d = slice.map((v, i) => `M${i} ${50 - v * 50}V${50 + v * 50}`).join('');
  return (
    <svg className="wave" viewBox={`0 0 ${slice.length} 100`} preserveAspectRatio="none">
      <path d={d} stroke="#8ce99a" strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

const VERB: Record<Gesture['kind'], string> = {move: 'moving', trim: 'trimming', split: 'splitting', add: 'adding', delete: 'removing', update: 'editing'};

// Glides from where the clip was to where it is now, acting out the operation, then fades away.
function GestureCursor({g, from, to, ghost}: {g: Gesture; from: {x: number; y: number}; to: {x: number; y: number}; ghost: {w: number; h: number; dx: number; dy: number} | null}) {
  const [arrived, setArrived] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setArrived(true), 60);
    return () => clearTimeout(t);
  }, []);
  const p = arrived ? to : from;
  return (
    <div className={`gesture ${g.kind} ${arrived ? 'go' : ''}`} style={{transform: `translate(${p.x}px, ${p.y}px)`, ['--c' as any]: g.color}}>
      {ghost && <div className="gesture-ghost" style={{width: ghost.w, height: ghost.h, left: ghost.dx, top: ghost.dy}} />}
      {g.kind === 'split' && <div className="gesture-cut" />}
      <Cursor color={g.color} />
      <span className="tag with-av" style={{background: g.color}}><Avatar agent={{name: g.name, role: g.role, color: g.color, status: 'running'}} size={18} />{g.name} · {VERB[g.kind]}</span>
    </div>
  );
}
