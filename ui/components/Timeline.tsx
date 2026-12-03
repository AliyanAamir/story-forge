import {createPortal} from 'react-dom';
import React, {memo, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {Icon} from './Icon';
import {Agent, call, Clip, end, Gesture, op, Project, projectDuration, snap, tc} from '../api';
import {Cursor} from './Preview';
import {Avatar} from './Avatar';
import {ContextMenu, MenuItem, MenuState} from './ContextMenu';

const HEADER = 132;
const RULER = 28;
const ROW = {video: 58, audio: 46};
const TYPE_COLOR: Record<Clip['type'], string> = {scene: '#c9a24a', video: '#4a7bd0', image: '#3a9a92', audio: '#3f9a68', text: '#c8704a', captions: '#d0a03a'};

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
  // Select (V) or Blade (B): with the blade a click cuts the clip under the pointer, shift-click cuts every track there
  const [tool, setTool] = useState<'select' | 'blade'>('select');
  const [bladeAt, setBladeAt] = useState<number | null>(null);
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
  const clips = useMemo(() => project.clips.map((c) => (ghost?.id === c.id ? {...c, ...ghost} : c)), [project.clips, ghost]);
  const withAudio = useMemo(() => new Set(project.media.filter((m) => m.hasAudio).map((m) => m.src)), [project.media]);
  const rowOf = useMemo(() => new Map(rows.map((r) => [r.track.id, r])), [rows]);

  // only clips inside the visible stretch (plus a screen either side) are mounted
  const [view, setView] = useState({left: 0, width: 2000});
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let raf = 0;
    const read = () => setView((v) => {
      const n = {left: el.scrollLeft, width: el.clientWidth};
      return Math.abs(n.left - v.left) < 40 && n.width === v.width ? v : n;
    });
    const onScroll = () => (cancelAnimationFrame(raf), (raf = requestAnimationFrame(read)));
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    el.addEventListener('scroll', onScroll, {passive: true});
    return () => (ro.disconnect(), el.removeEventListener('scroll', onScroll), cancelAnimationFrame(raf));
  }, []);
  const winFrom = (view.left - HEADER - view.width) / ppf;
  const winTo = (view.left + view.width * 2) / ppf;

  // handlers change every render (they read the playhead); clips call them through this ref so they can stay memoized
  const h = useRef({drag: (_e: React.PointerEvent, _c: Clip, _m: 'move' | 'left' | 'right') => {}, menu: (_e: React.MouseEvent, _c: Clip) => {}, seek, cut: (_e: React.MouseEvent, _c: Clip) => {}});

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
  // Quick cut: split the clip at the frame under the pointer (snapping to the playhead when close); shift = all tracks.
  const cutAt = (clientX: number, c: Clip, all: boolean) => {
    let f = frameAt(clientX);
    if (Math.abs((f - frame) * ppf) <= 6) f = frame;
    const targets = all ? project.clips.filter((x) => x.start < f && end(x) > f && !project.tracks.find((t) => t.id === x.track)?.locked) : [c];
    const hits = targets.filter((x) => f > x.start && f < end(x));
    if (!hits.length) return toast('Too close to the clip edge to cut', 'info');
    hits.forEach((x) => doOp('splitClip', {id: x.id, frame: f}));
  };
  const cut = (e: React.MouseEvent, c: Clip) => {
    e.stopPropagation();
    if (project.tracks.find((t) => t.id === c.track)?.locked) return;
    cutAt(e.clientX, c, e.shiftKey);
  };

  const drag = (e: React.PointerEvent, c: Clip, mode: 'move' | 'left' | 'right') => {
    e.stopPropagation();
    if (e.button !== 0) return;
    if (tool === 'blade') return cut(e, c);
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
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]') || document.querySelector('.cv')) return;
      if (!e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'b' || e.key === 'v')) return setTool(e.key === 'b' ? 'blade' : 'select');
      if (e.key === 'Escape' && tool === 'blade') return setTool('select');
      if (!(e.metaKey || e.ctrlKey)) return;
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
      ...(!many && c.type === 'video' && !c.alpha ? [{label: 'Text behind subject…', disabled: locked, onClick: () => window.dispatchEvent(new CustomEvent('vs-behind-text', {detail: c.id}))} as MenuItem] : []),
      ...(targets.some((x) => x.type === 'video' && withAudio.has(x.src!)) ? [{label: many ? 'Split audio from videos' : 'Split audio', hint: '⌥S', disabled: locked || targets.every((x) => x.type !== 'video' || (x.volume ?? 1) === 0), onClick: () => targets.filter((x) => x.type === 'video' && withAudio.has(x.src!) && (x.volume ?? 1) > 0).forEach((x) => doOp('detachAudio', {id: x.id}))} as MenuItem] : []),
      ...(!many ? [{label: 'Cut', disabled: locked, sub: [
        ...[1, 2, 5, 10].map((s) => ({label: `Chunks of ${s} s`, disabled: c.duration <= s * project.fps, onClick: () => doOp('splitEvery', {id: c.id, frames: s * project.fps})} as MenuItem)),
        ...[2, 3, 4].map((n) => ({label: `${n} equal parts`, onClick: () => doOp('splitInto', {id: c.id, parts: n})} as MenuItem)),
        '-' as MenuItem,
        ...(c.type === 'video' || c.type === 'audio' ? [
          {label: 'Split at pauses', onClick: () => doOp('splitAtSilences', {id: c.id})} as MenuItem,
          {label: 'Remove silences', onClick: () => doOp('removeSilences', {id: c.id, threshold: 0.04})} as MenuItem,
        ] : []),
        ...(c.type === 'video' && frame > c.start && frame < end(c) ? [{label: 'Freeze frame here (2 s)', onClick: () => run(window.studio.call('clip:freeze', {id: c.id, frame, seconds: 2}))} as MenuItem] : []),
        {label: 'Trim start to playhead', disabled: !(frame > c.start && frame < end(c)), onClick: () => doOp('trimClip', {id: c.id, edges: {start: frame}})} as MenuItem,
        {label: 'Trim end to playhead', disabled: !(frame > c.start && frame < end(c)), onClick: () => doOp('trimClip', {id: c.id, edges: {end: frame}})} as MenuItem,
        {label: 'Close gaps on this track', onClick: () => doOp('closeGaps', {track: c.track})} as MenuItem,
      ]} as MenuItem] : []),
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

  h.current = {drag, menu: clipMenu, seek, cut};

  // Quick actions: a small bar over the selected clip with the edits people reach for most.
  const one = selection.length === 1 ? clips.find((c) => c.id === selection[0]) : undefined;
  const oneRow = one && rowOf.get(one.track);
  const inside = !!one && frame > one.start && frame < end(one);
  const av = !!one && (one.type === 'video' || one.type === 'audio');
  const hasSound = !!one && (one.type === 'audio' || (one.type === 'video' && withAudio.has(one.src!)));
  const qa = (icon: Parameters<typeof Icon>[0]['name'], title: string, onClick: () => void, disabled = false) => (
    <button title={title} disabled={disabled} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => (e.stopPropagation(), onClick())}><Icon name={icon} size={13} /></button>
  );
  const quick = one && oneRow && !ghost && tool === 'select' && !oneRow.track.locked ? (
    <div className="quick-bar" style={{left: Math.max(0, Math.max(one.start * ppf, (view.left - HEADER) + 4)), top: oneRow.top >= 30 ? oneRow.top - 30 : oneRow.top + oneRow.height + 2}} onPointerDown={(e) => e.stopPropagation()}>
      {qa('scissors', 'Split at playhead (S)', () => doOp('splitClip', {id: one.id, frame}), !inside)}
      {one.type === 'video' && hasSound && qa('music', 'Split audio onto its own clip (⌥S)', () => doOp('detachAudio', {id: one.id}), (one.volume ?? 1) === 0)}
      {hasSound && qa('volumeOff', 'Remove silences', () => doOp('removeSilences', {id: one.id, threshold: 0.04}))}
      {one.type === 'video' && qa('image', 'Freeze frame at playhead (2 s)', () => run(window.studio.call('clip:freeze', {id: one.id, frame, seconds: 2})), !inside)}
      {av && qa('clip', 'Split into 2 equal parts', () => doOp('splitInto', {id: one.id, parts: 2}), one.duration < 2)}
      <span className="qb-sep" />
      {qa('chevronLeft', 'Trim start to playhead (Q)', () => doOp('trimClip', {id: one.id, edges: {start: frame}}), !inside)}
      {qa('chevronRight', 'Trim end to playhead (W)', () => doOp('trimClip', {id: one.id, edges: {end: frame}}), !inside)}
      <span className="qb-sep" />
      {qa('copy', 'Duplicate (⌘D)', () => doOp('duplicateClip', {id: one.id}))}
      {qa('sparkles', 'Ask an agent about this clip', () => onAskAgent([one.id]))}
      {qa('trash', 'Delete (⌫)', () => onDelete(false))}
    </div>
  ) : null;

  return (
    <div className="timeline">
      <ContextMenu menu={menu} onClose={() => setMenu(null)} />
      <div className="tl-toolbar">
        <div className="tl-tools" role="radiogroup" aria-label="Tool">
          <button className={tool === 'select' ? 'on' : ''} title="Select and move (V)" onClick={() => setTool('select')}><Icon name="cursor" size={14} /></button>
          <button className={tool === 'blade' ? 'on' : ''} title="Blade: click a clip to cut it, shift-click to cut every track (B)" onClick={() => setTool('blade')}><Icon name="scissors" size={14} /></button>
        </div>
        <span className="sep" />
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
            <div
              className={`lanes ${tool === 'blade' ? 'blade' : ''}`}
              ref={lanes}
              style={{height: rowsHeight + 24}}
              onPointerDown={(e) => e.button === 0 && (setSelection([]), scrub(e))}
              onPointerMove={(e) => tool === 'blade' && setBladeAt(frameAt(e.clientX))}
              onPointerLeave={() => setBladeAt(null)}
              onContextMenu={laneMenu}
            >
              {rows.map(({track: t, top, height}) => (
                <div key={t.id} className={`lane ${t.kind} ${dropHint?.track === t.id ? 'drop' : ''} ${t.locked ? 'locked' : ''}`} style={{top, height}} />
              ))}
              {clips.map((c) => {
                if (c.start + c.duration < winFrom || c.start > winTo) return null;
                const row = rowOf.get(c.track);
                if (!row) return null;
                const thumb = (c.type === 'video' || c.type === 'image') && c.src ? `${previewUrl}.cache/thumbs/${c.src.split('/').pop()}.jpg` : undefined;
                return (
                  <ClipView
                    key={c.id}
                    c={c}
                    top={row.top}
                    height={row.height}
                    dim={!!(row.track.hidden || row.track.muted)}
                    ppf={ppf}
                    fps={project.fps}
                    sel={selection.includes(c.id)}
                    worker={agents.find((a) => a.focus === c.id)?.color}
                    thumb={thumb}
                    wave={(c.type === 'audio' || (c.type === 'video' && withAudio.has(c.src!))) && c.src ? `${previewUrl}.cache/waves/${c.src.split('/').pop()}.json` : undefined}
                    h={h}
                  />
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
              {tool === 'blade' && bladeAt !== null && <div className="blade-line" style={{left: (Math.abs((bladeAt - frame) * ppf) <= 6 ? frame : bladeAt) * ppf}} />}
              {quick}
              <div className="playhead" style={{left: frame * ppf}} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

type ClipHandlers = React.MutableRefObject<{drag: (e: React.PointerEvent, c: Clip, m: 'move' | 'left' | 'right') => void; menu: (e: React.MouseEvent, c: Clip) => void; seek: (f: number) => void; cut: (e: React.MouseEvent, c: Clip) => void}>;
// One clip on the timeline; re-renders only when its own data, zoom or selection changes (not on every playhead frame).
const ClipView = memo(function ClipView({c, top, height, dim, ppf, fps, sel, worker, thumb, wave, h}: {c: Clip; top: number; height: number; dim: boolean; ppf: number; fps: number; sel: boolean; worker?: string; thumb?: string; wave?: string; h: ClipHandlers}) {
  return (
    <div
      className={`clip ${c.type} ${sel ? 'selected' : ''} ${worker ? 'working' : ''} ${dim ? 'dim' : ''}`}
      style={{left: c.start * ppf, width: Math.max(4, c.duration * ppf), top: top + 3, height: height - 6, ['--clip' as any]: TYPE_COLOR[c.type], ['--agent' as any]: worker, backgroundImage: thumb && c.type !== 'video' ? `url("${thumb}")` : undefined}}
      onPointerDown={(e) => h.current.drag(e, c, 'move')}
      onDoubleClick={(e) => h.current.cut(e, c)}
      onContextMenu={(e) => h.current.menu(e, c)}
      title={c.brief ?? c.text ?? c.src ?? c.name}
    >
      <div className="handle l" onPointerDown={(e) => h.current.drag(e, c, 'left')} />
      <div className="clip-label">
        {c.type !== 'video' && c.type !== 'image' && <Icon name={c.type === 'scene' ? 'sparkles' : c.type === 'text' || c.type === 'captions' ? 'type' : 'music'} size={12} />}<b>{c.name ?? c.scene ?? c.text ?? c.src?.split('/').pop()}</b>
        <span>{(c.duration / fps).toFixed(1)}s</span>
      </div>
      {c.type === 'video' && c.src && thumb && <Filmstrip c={c} base={thumb.slice(0, thumb.indexOf('.cache/'))} fps={fps} ppf={ppf} height={height - 6} />}
      {wave && <Wave url={wave} from={(c.trimBefore ?? 0) / fps} seconds={(c.duration * (c.speed ?? 1)) / fps} />}
      <div className="handle r" onPointerDown={(e) => h.current.drag(e, c, 'right')} />
    </div>
  );
});

// Frames of the clip along its length (sampled once per file by core/strips.mjs), following trim and speed.
// Hovering shows the frame under the pointer, large, with its time in the source.
type Strip = {step: number; count: number; width: number; height: number; duration: number};
const stripCache = new Map<string, Promise<Strip | null>>();
const Filmstrip = memo(function Filmstrip({c, base, fps, ppf, height}: {c: Clip; base: string; fps: number; ppf: number; height: number}) {
  const [strip, setStrip] = React.useState<Strip | null>(null);
  const [hover, setHover] = React.useState<{x: number; y: number; img: string; t: number} | null>(null);
  const name = c.src!.split('/').pop()!;
  React.useEffect(() => {
    if (!stripCache.has(name)) stripCache.set(name, call<Strip>('media:strip', c.src).catch(() => null));
    let live = true;
    stripCache.get(name)!.then((s) => live && setStrip(s));
    return () => void (live = false);
  }, [name]);
  if (!strip || height < 14) return null;
  const tileW = Math.max(8, height * (strip.width / strip.height));
  const width = c.duration * ppf;
  const n = Math.min(240, Math.ceil(width / tileW));
  const speed = c.speed ?? 1;
  const frameAt = (x: number) => {
    const sec = ((c.trimBefore ?? 0) + (x / ppf) * speed) / fps;
    return {i: Math.max(1, Math.min(strip.count, Math.round(sec / strip.step) + 1)), sec};
  };
  const img = (i: number) => `${base}.cache/strips/${encodeURIComponent(name)}/${String(i).padStart(4, '0')}.jpg`;
  const move = (e: React.PointerEvent) => {
    if (e.buttons) return setHover(null);
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const {i, sec} = frameAt(e.clientX - r.left);
    setHover({x: e.clientX, y: r.top, img: img(i), t: sec});
  };
  return (
    <div className="filmstrip" onPointerMove={move} onPointerLeave={() => setHover(null)} onPointerDown={() => setHover(null)}>
      {Array.from({length: n}, (_, k) => <img key={k} src={img(frameAt(k * tileW + tileW / 2).i)} style={{left: k * tileW, width: tileW}} alt="" draggable={false} loading="lazy" />)}
      {hover && createPortal(
        <div className="frame-peek" style={{left: hover.x, top: hover.y}}>
          <img src={hover.img} alt="" />
          <span>{fmtTime(hover.t)}</span>
        </div>,
        document.body,
      )}
    </div>
  );
});
const fmtTime = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;

// Peaks are 50 per second of source (core/project.mjs PEAKS_PER_SEC); fetched once per file.
const PEAKS_PER_SEC = 50;
const peakCache = new Map<string, Promise<number[]>>();
const Wave = memo(function Wave({url, from, seconds}: {url: string; from: number; seconds: number}) {
  const [peaks, setPeaks] = React.useState<number[] | null>(null);
  React.useEffect(() => {
    if (!peakCache.has(url)) peakCache.set(url, fetch(url).then((r) => (r.ok ? r.json() : [])).catch(() => []));
    let live = true;
    peakCache.get(url)!.then((p) => live && setPeaks(p));
    return () => void (live = false);
  }, [url]);
  const slice = useMemo(() => peaks?.slice(Math.floor(from * PEAKS_PER_SEC), Math.ceil((from + seconds) * PEAKS_PER_SEC)) ?? [], [peaks, from, seconds]);
  // long clips: fold peaks into at most ~1500 bars so the path stays cheap
  const d = useMemo(() => {
    const step = Math.max(1, Math.ceil(slice.length / 1500));
    let out = '';
    for (let i = 0; i < slice.length; i += step) {
      let v = 0;
      for (let j = i; j < Math.min(slice.length, i + step); j++) v = Math.max(v, slice[j]);
      out += `M${i} ${50 - v * 50}V${50 + v * 50}`;
    }
    return out;
  }, [slice]);
  if (!slice.length) return null;
  return (
    <svg className="wave" viewBox={`0 0 ${slice.length} 100`} preserveAspectRatio="none">
      <path d={d} stroke="#8ce99a" strokeWidth={0.8} vectorEffect="non-scaling-stroke" />
    </svg>
  );
});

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
