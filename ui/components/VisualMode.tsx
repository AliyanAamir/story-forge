import React, {memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {call, on} from '../api';
import {Icon, type IconName} from './Icon';

// Visual Mode: the making of this video. Every agent is a lane on one clock; its steps (what it thought, said,
// looked at, asked for and made) are nodes along it, and delegation is drawn as a curve from the lane that asked to
// the lane that answered. Replay plays the whole making back in order, and while agents work it keeps growing. Click
// anything to read it in full; pin the parts worth keeping to the Playbook and save it as a direction any future
// video can use. core/makingof.mjs lays out the clock (positions in pixels at zoom 1); this draws it.
type Step = {kind: 'say' | 'think' | 'act' | 'make' | 'look' | 'ask' | 'you' | 'done' | 'error' | 'restart'; at: number; text?: string; tool?: string; label?: string; file?: string; image?: string | null; detail?: string | null; input?: any; cost?: number; ms?: number};
type Lane = {id: string; name: string; role: string; model: string; color: string; status: string; purpose: string; parent: string | null; askedBy: string | null; depth: number; startedAt: number; endedAt: number; steps: Step[]; xs: number[]; spans: {x0: number; x1: number}[]};
type Clock = {width: number; gaps: {x0: number; x1: number; ms: number}[]; points: [number, number][]};
type Beat = {name: string; at: number; line?: string; visual?: string; intent?: string};
type Hook = {line?: string; visual?: string; why?: string; at?: number};
type Scene = {clip: string; name: string; brief: string; frames: string[]; rev: number; built: boolean};
type Making = {title: string; span: {from: number; to: number}; clock: Clock; agents: Lane[]; story: {premise?: string; archetype?: string; hooks: Hook[]; beats: Beat[]; exemplars: any[]} | null; style: string; scenes: Scene[]; playbook: {title: string; items: Item[]; notes: string} | null};
type Item = {kind: 'story' | 'look' | 'motion' | 'edit' | 'sound' | 'note'; text: string};
// what is open on the right, by name, so it stays open while the making is refreshed (step -1 = the agent itself)
type Pick = {lane: string; step: number} | {scene: string} | {beat: Beat} | null;

const KIND_ICON: Record<Step['kind'], IconName> = {say: 'message', think: 'lightbulb', act: 'zap', make: 'fileCode', look: 'eye', ask: 'help', you: 'user', done: 'check', error: 'x', restart: 'retry'};
const KIND_TITLE: Partial<Record<Step['kind'], string>> = {say: 'Said', think: 'Thinking', ask: 'Asked you', you: 'You answered', done: 'Finished', error: 'Stopped', restart: 'Started again'};
const PINS: Item['kind'][] = ['story', 'look', 'motion', 'edit', 'sound', 'note'];
const LANE_H = 56, TOP = 34, LEFT = 220;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const fmt = (ms: number) => {
  const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? `${h}h ${m}m` : m ? `${m}m${s % 60 ? ` ${s % 60}s` : ''}` : `${s}s`;
};
const modelName = (m: string) => m.replace(/^claude-/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2');
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const titleOf = (s: Step) => KIND_TITLE[s.kind] ?? s.label ?? s.kind;
// a picture in the project comes from the preview server, one outside it (a Taste Base still) straight from disk
const srcOf = (base: string, file: string, rev?: number) => `${file.startsWith('/') ? 'file://' : base}${file.split('/').map(encodeURIComponent).join('/')}${rev ? `?v=${rev}` : ''}`;
const laneY = (i: number) => TOP + i * LANE_H + LANE_H / 2;

// a picture that is gone shows what stands in for it instead of a broken image
function Img({src, className, gone}: {src: string; className?: string; gone: React.ReactNode}) {
  const [bad, setBad] = useState('');
  return bad === src ? <>{gone}</> : <img className={className} src={src} alt="" draggable={false} onError={() => setBad(src)} />;
}

const LaneRow = memo(function LaneRow({lane: a, i, z, shown, picked, away, previewUrl, onPick}: {lane: Lane; i: number; z: number; shown: number; picked: number | null; away: string; previewUrl: string; onPick: (lane: string, step: number) => void}) {
  return (
    <div className={`vm-lane ${a.status} ${picked !== null ? 'picked' : ''} ${shown === 0 ? 'waiting' : ''}`} style={{top: laneY(i) - LANE_H / 2, height: LANE_H, ['--c' as any]: a.color, ['--i' as any]: Math.min(i, 14)}}>
      <button className="vm-who" style={{paddingLeft: 14 + Math.min(a.depth, 3) * 12}} title={`${a.name}: open and go to where it started`} onClick={() => onPick(a.id, -1)}>
        <span className="vm-dot" />
        <span className="vm-name"><b>{a.name}</b><span>{[a.role, a.model && modelName(a.model)].filter(Boolean).join(' · ')}</span></span>
        {away && <span className="vm-away">{away}</span>}
      </button>
      {a.spans.map((s, k) => <div key={k} className={`vm-span ${a.status === 'running' && k === a.spans.length - 1 ? 'live' : ''}`} style={{left: LEFT + s.x0 * z, width: Math.max(6, (s.x1 - s.x0) * z)}} />)}
      {a.steps.map((s, j) => (
        <button key={j} className={`vm-node ${s.kind} ${s.image ? 'pic' : ''} ${j < shown ? '' : 'hid'} ${picked === j ? 'on' : ''}`} style={{left: LEFT + a.xs[j] * z, ['--j' as any]: Math.min(j, 24)}}
          title={`${titleOf(s)}${s.text ? `: ${s.text.slice(0, 120)}` : s.file ? `: ${s.file.split('/').pop()}` : ''}`} onClick={() => onPick(a.id, j)}>
          {s.image ? <Img src={srcOf(previewUrl, s.image)} gone={<Icon name="eye" size={11} />} /> : <Icon name={KIND_ICON[s.kind]} size={11} />}
        </button>
      ))}
    </div>
  );
});

export function VisualMode({previewUrl, onClose}: {previewUrl: string; onClose: () => void}) {
  const [m, setM] = useState<Making | null>(null);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState<Pick>(null);
  const [zoom, setZoom] = useState(0); // 0 = not laid out yet
  const [fit, setFit] = useState(0.2); // the zoom that shows everything at once
  const [head, setHead] = useState<number | null>(null); // where the replay is on the clock
  const [settled, setSettled] = useState(false); // the opening animation is over
  const [playbook, setPlaybook] = useState<Item[]>([]);
  const [pbOpen, setPbOpen] = useState(false);
  const [pbTitle, setPbTitle] = useState('');
  const [saved, setSaved] = useState('');
  const [view, setView] = useState<[number, number]>([0, 1e9]); // the part of the map on screen
  const scroller = useRef<HTMLElement>(null);
  const follow = useRef(true);
  const keep = useRef<{lane: string; y: number} | null>(null);
  const lastZoom = useRef(0);
  const closeRef = useRef(() => {});
  closeRef.current = () => (pbOpen ? setPbOpen(false) : onClose());

  // load once, then again (at most every 1.2 s) whenever the team does something; what is open and where you
  // scrolled to stay put
  useEffect(() => {
    let live = true, first = true, timer = 0, last = 0;
    const load = () => call<Making>('makingof:get').then((d) => {
      if (!live) return;
      const el = scroller.current;
      if (el && !first) {
        const i = clamp(Math.floor((el.scrollTop - TOP) / LANE_H), 0, Infinity);
        const id = el.querySelectorAll<HTMLElement>('[data-lane]')[i]?.dataset.lane;
        keep.current = id ? {lane: id, y: el.scrollTop - i * LANE_H} : null;
      }
      setErr('');
      setM(d);
      if (first) {
        setPbTitle(d.playbook?.title ?? `Playbook · ${d.title}`);
        setPlaybook(d.playbook?.items ?? []);
        first = false;
      }
    }, (e) => live && first && setErr(String(e?.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')));
    const tick = () => {
      timer = 0;
      load();
      if (Date.now() - last < 900) timer = window.setTimeout(tick, 1200); // the run log is written a moment after the event
    };
    const changed = () => ((last = Date.now()), (timer ||= window.setTimeout(tick, 1200)));
    load();
    const offs = ['agent', 'story', 'scenes', 'agents-cleared'].map((ch) => on(ch, changed));
    const calm = window.setTimeout(() => setSettled(true), 2200);
    // the editor behind must not react to keys meant for this screen (Delete, Space, arrows…)
    const key = (e: KeyboardEvent) => {
      const toggle = (e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'v';
      e.stopImmediatePropagation();
      if (toggle) (e.preventDefault(), onClose());
      else if (e.key === 'Escape') closeRef.current();
    };
    window.addEventListener('keydown', key, true);
    return () => {
      live = false;
      clearTimeout(timer);
      clearTimeout(calm);
      offs.forEach((off) => off());
      window.removeEventListener('keydown', key, true);
    };
  }, []);

  const lanes = m?.agents ?? [];
  const clock = m?.clock ?? {width: 0, gaps: [], points: []};
  const steps = useMemo(() => lanes.reduce((n, a) => n + a.steps.length, 0), [lanes]);
  const working = lanes.filter((a) => a.status === 'running').length;
  const z = zoom || 1;
  const X = (x: number) => LEFT + x * z;
  const width = X(clock.width) + 60;
  const height = TOP + lanes.length * LANE_H + 14;

  // the first look: close enough to read, wide enough to see the shape of the work
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || !lanes.length) return;
    const f = clamp((el.clientWidth - LEFT - 70) / Math.max(1, clock.width), 0.06, 1);
    setFit(f);
    if (!zoom) {
      const z0 = clamp((el.clientWidth - LEFT - 70) / Math.max(1, clock.width), 0.8, 1.6);
      lastZoom.current = z0;
      setZoom(z0);
    }
  }, [m]);
  // after a refresh the lane at the top is still the lane at the top
  useLayoutEffect(() => {
    const el = scroller.current, k = keep.current;
    keep.current = null;
    if (!el || !k) return;
    const i = lanes.findIndex((a) => a.id === k.lane);
    if (i >= 0) el.scrollTop = i * LANE_H + k.y;
  }, [m]);
  // zooming keeps the middle of the view in the middle
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && lastZoom.current && lastZoom.current !== z) {
      const mid = (el.scrollLeft + (el.clientWidth + LEFT) / 2 - LEFT) / lastZoom.current;
      el.scrollLeft = mid * z + LEFT - (el.clientWidth + LEFT) / 2;
    }
    lastZoom.current = zoom && z;
  }, [z]);

  // which lanes have their work off to the side: they say where it is
  const look = useCallback(() => {
    const el = scroller.current;
    if (el) setView((v) => (Math.abs(v[0] - el.scrollLeft) < 8 && v[1] - v[0] === el.clientWidth ? v : [el.scrollLeft, el.scrollLeft + el.clientWidth]));
  }, []);
  useEffect(() => {
    look();
    window.addEventListener('resize', look);
    return () => window.removeEventListener('resize', look);
  }, [m, z]);
  const awayOf = (a: Lane) => (head !== null ? '' : X(a.spans[0].x0) > view[1] - 20 ? `starts at ${fmt(a.startedAt - m!.span.from)} →` : X(a.spans.at(-1)!.x1) < view[0] + LEFT - 10 ? `← ended at ${fmt(a.endedAt - m!.span.from)}` : '');

  // replay: the clock runs from the first step to the last, longer for longer jobs
  const playing = head !== null;
  useEffect(() => {
    if (!playing) return;
    let raf = 0, end = 0;
    const total = clock.width, ms = clamp(steps * 45, 8000, 40000), start = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / ms);
      setHead(p * total);
      if (p < 1) raf = requestAnimationFrame(tick);
      else end = window.setTimeout(() => setHead(null), 900);
    };
    raf = requestAnimationFrame(tick);
    return () => (cancelAnimationFrame(raf), clearTimeout(end));
  }, [playing]);
  const counts = useMemo(() => lanes.map((a) => (head === null ? a.steps.length : a.xs.filter((x) => x <= head).length)), [lanes, head]);
  // the view follows the replay until the user scrolls
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el || head === null || !follow.current) return;
    let at = 0, newest = -1;
    lanes.forEach((a, i) => counts[i] && a.xs[counts[i] - 1] >= newest && ((newest = a.xs[counts[i] - 1]), (at = i)));
    el.scrollLeft = Math.max(0, X(head) - LEFT - (el.clientWidth - LEFT) * 0.7);
    el.scrollTop += (laneY(at) - el.clientHeight / 2 - el.scrollTop) * 0.12;
  }, [head]);
  const replay = () => {
    follow.current = true;
    if (playing) return setHead(null);
    scroller.current?.scrollTo({left: 0, top: 0});
    setHead(0);
  };

  const edges = useMemo(() => lanes.flatMap((a, i) => {
    const p = a.parent ? lanes.findIndex((b) => b.id === a.parent) : -1;
    return p < 0 ? [] : [{id: a.id, from: p, to: i, x: a.spans[0].x0, x0: lanes[p].spans[0].x0, a: lanes[p].color, b: a.color}];
  }), [lanes]);
  // the time of day at any point of the clock, for the ruler
  const ticks = useMemo(() => {
    const out: {x: number; ms: number}[] = [], pts = clock.points;
    let k = 0;
    for (let px = 0; pts.length > 1 && px <= clock.width * z; px += 132) {
      const x = px / z;
      while (k < pts.length - 2 && pts[k + 1][0] < x) k++;
      const [x0, t0] = pts[k], [x1, t1] = pts[k + 1];
      if (clock.gaps.some((g) => x * z > g.x0 * z - 58 && x * z < g.x1 * z + 34)) continue;
      out.push({x, ms: t0 + (t1 - t0) * clamp((x - x0) / Math.max(0.001, x1 - x0), 0, 1) - pts[0][1]});
    }
    return out;
  }, [clock, z]);

  const open = useCallback((lane: string, step: number) => {
    setPick({lane, step});
    if (step !== -1) return;
    const el = scroller.current;
    const at = el?.querySelector<HTMLElement>(`[data-lane="${CSS.escape(lane)}"] .vm-span`);
    if (el && at) el.scrollTo({left: Math.max(0, at.offsetLeft - LEFT - 40), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'});
  }, []);
  const pin = (text: string, kind: Item['kind'] = 'note') => {
    if (!text.trim()) return;
    setPlaybook((l) => [...l, {kind, text: text.trim().slice(0, 1200)}]);
    setPbOpen(true);
  };
  const save = async () => {
    const r = await call<{saved: boolean; title: string}>('makingof:save', {title: pbTitle, items: playbook}).catch((e) => (setSaved(String(e?.message ?? e)), null));
    if (r?.saved) setSaved(`Saved "${r.title}" to your Library: @-mention it in any project`);
  };

  const lane = pick && 'lane' in pick ? lanes.find((a) => a.id === pick.lane) : undefined;
  const step = lane && pick && 'lane' in pick ? lane.steps[pick.step] : undefined;
  const scene = pick && 'scene' in pick ? m?.scenes.find((s) => s.clip === pick.scene) : undefined;
  const beat = pick && 'beat' in pick ? pick.beat : undefined;
  const boss = lane && lanes.find((a) => a.id === lane.parent);
  const hook = (h: Hook): Beat => ({name: 'hook', at: h.at ?? 0, line: h.line, visual: h.visual, intent: h.why});
  const story = m?.story;

  return (
    <div className={`vm ${settled ? 'settled' : ''}`} onPointerDown={(e) => e.stopPropagation()}>
      <div className="vm-bg" />
      <header className="vm-head">
        <div className="vm-title"><Icon name="sparkles" size={16} /><div><b>The making of {m?.title ?? '…'}</b><span>{!m ? 'Gathering the story…' : lanes.length ? `${plural(lanes.length, 'agent')} · ${plural(steps, 'step')} · ${fmt(m.span.to - m.span.from)}` : 'No agent work recorded'}</span></div></div>
        {working > 0 && <span className="vm-live"><i />{plural(working, 'agent')} working</span>}
        <span className="spacer" />
        {lanes.length > 0 && <>
          <button className={`vm-btn ${playing ? 'on' : ''}`} onClick={replay} title="Play the making back in order"><Icon name={playing ? 'stop' : 'play'} size={13} /> {playing ? 'Stop' : 'Replay'}</button>
          <label className="vm-zoom" title="Zoom the clock"><Icon name="search" size={12} /><input type="range" min={0} max={1} step={0.005} value={clamp(Math.log(z / fit) / Math.log(2.5 / fit), 0, 1)} onChange={(e) => setZoom(fit * (2.5 / fit) ** +e.target.value)} /></label>
        </>}
        <button className={`vm-btn ${pbOpen ? 'on' : ''}`} onClick={() => setPbOpen(!pbOpen)}><Icon name="bookmark" size={13} /> Playbook{playbook.length ? ` · ${playbook.length}` : ''}</button>
        <button className="vm-btn ghost" onClick={onClose} title="Close (Esc)"><Icon name="x" size={14} /></button>
      </header>

      {err && <div className="vm-empty"><Icon name="x" size={28} /><b>The making could not be read</b><span>{err}</span></div>}
      {m && !lanes.length && !story && !m.scenes.length && <div className="vm-empty"><Icon name="sparkles" size={28} /><b>No agent work yet</b><span>When agents make or edit this video, every thought, reference and decision shows up here.</span></div>}

      {m && (lanes.length > 0 || story || m.scenes.length > 0) && (
        <div className={`vm-body ${story ? '' : 'no-story'}`}>
          {story && (
            <aside className="vm-story">
              <div className="vm-sec">Story</div>
              {story.archetype && <div className="vm-chip">{story.archetype}</div>}
              {story.premise && <p className="vm-premise">{story.premise}</p>}
              {story.hooks[0] && <button className="vm-hook" onClick={() => setPick({beat: hook(story.hooks[0])})}><span>Hook</span>{story.hooks[0].line ? `“${story.hooks[0].line}”` : story.hooks[0].visual}</button>}
              {story.hooks.length > 1 && <div className="vm-alts"><span>Also considered</span>{story.hooks.slice(1).map((h, i) => <button key={i} onClick={() => setPick({beat: hook(h)})}><i>{h.line || h.visual}</i></button>)}</div>}
              <div className="vm-beats">
                {story.beats.map((b, i) => (
                  <button key={i} className={`vm-beat ${beat && beat.name === b.name && beat.at === b.at && beat.line === b.line ? 'on' : ''}`} style={{['--i' as any]: i}} onClick={() => setPick({beat: b})}>
                    <i>{b.name}</i><em>{typeof b.at === 'number' ? `${b.at.toFixed(1)}s` : ''}</em><span>{b.line || b.visual || ''}</span>
                  </button>
                ))}
              </div>
              {story.exemplars.length > 0 && <><div className="vm-sec">Borrowed from</div>{story.exemplars.map((x: any, i: number) => <div key={i} className="vm-ex">{x?.title ?? x?.id ?? String(x)}</div>)}</>}
            </aside>
          )}

          {lanes.length ? (
            <main className="vm-map" ref={scroller} onScroll={look} onWheel={() => (follow.current = false)}>
              <div className={`vm-canvas ${z < 0.6 ? 'far' : ''}`} style={{width, height, ['--s' as any]: Math.min(1, z), visibility: zoom ? undefined : 'hidden'}}>
                <div className="vm-ruler" style={{width}}>
                  <span className="vm-corner">Time since the start</span>
                  {ticks.map((t) => <span key={t.x} className="vm-tick" style={{left: X(t.x)}}>{fmt(t.ms)}</span>)}
                  {clock.gaps.map((g) => <span key={g.x0} className="vm-skip" style={{left: X((g.x0 + g.x1) / 2)}} title={`Nothing happened for ${fmt(g.ms)}: drawn short`}>{z < 0.6 ? '⋯' : `⋯ ${fmt(g.ms).replace(/ \d+s$/, '')}`}</span>)}
                </div>
                {clock.gaps.map((g) => <div key={g.x0} className="vm-gap" style={{left: X(g.x0), width: Math.max(3, (g.x1 - g.x0) * z)}} />)}
                <svg className="vm-edges" width={width} height={height}>
                  <defs>
                    {edges.map((e, i) => <linearGradient key={e.id} id={`vm-g${i}`} gradientUnits="userSpaceOnUse" x1="0" y1={laneY(e.from)} x2="0" y2={laneY(e.to)}><stop offset="0" stopColor={e.a} /><stop offset="1" stopColor={e.b} /></linearGradient>)}
                  </defs>
                  {edges.map((e, i) => {
                    const x1 = X(e.x), x0 = Math.max(X(e.x0), x1 - 20), y0 = laneY(e.from), y1 = laneY(e.to), r = Math.min(20, (y1 - y0) / 2);
                    return <path key={e.id} pathLength={1} className={`vm-edge ${head === null || e.x <= head ? 'in' : ''} ${lane && (lane.id === e.id || lane.id === lanes[e.from].id) ? 'lit' : ''}`} d={`M ${x0} ${y0} V ${y1 - r} Q ${x0} ${y1} ${Math.max(x1, x0 + 1)} ${y1}`} stroke={`url(#vm-g${i})`} style={{['--i' as any]: Math.min(i, 14)}} />;
                  })}
                </svg>
                {lanes.map((a, i) => <div key={a.id} data-lane={a.id}><LaneRow lane={a} i={i} z={z} shown={counts[i]} picked={lane === a && pick && 'lane' in pick ? pick.step : null} away={awayOf(a)} previewUrl={previewUrl} onPick={open} /></div>)}
                {head !== null && <div className="vm-now" style={{transform: `translateX(${X(head)}px)`}} />}
              </div>
            </main>
          ) : (
            <main className="vm-map vm-none"><div className="vm-empty"><Icon name="sparkles" size={28} /><b>No agent runs recorded</b><span>The {[story && 'story', m.scenes.length > 0 && 'scenes'].filter(Boolean).join(' and ')} of this video {story && !m.scenes.length ? 'is' : 'are'} here. The next time agents work on it, every step shows up on this map.</span></div></main>
          )}

          <aside className="vm-detail">
            {lane && step && (
              <div className="vm-card" key={`${lane.id}-${pick && 'lane' in pick ? pick.step : ''}`}>
                <div className="vm-card-who" style={{['--c' as any]: lane.color}}><span className="vm-dot" /><b>{lane.name}</b><span>{new Date(step.at).toLocaleTimeString()}</span></div>
                <h3>{titleOf(step)}</h3>
                {step.file && <code className="vm-file">{step.file}</code>}
                {step.image && <Img className="vm-img" src={srcOf(previewUrl, step.image)} gone={<p className="vm-gone"><Icon name="image" size={13} /> This picture is no longer on disk.</p>} />}
                {step.kind === 'look' && !step.image && <p className="vm-gone"><Icon name="image" size={13} /> This picture was cleaned up after it was looked at.</p>}
                {(step.text || step.detail) && <p className="vm-text">{step.text || step.detail}</p>}
                {step.kind === 'done' && !!step.ms && <p className="vm-text">Took {fmt(step.ms)}.</p>}
                {step.input && <details className="vm-input" open={!step.text && !step.detail && !step.file}><summary>What it asked for</summary><pre>{JSON.stringify(step.input, null, 1)}</pre></details>}
                <div className="vm-actions">
                  {PINS.map((k) => <button key={k} className="vm-pin" onClick={() => pin(step.text || step.detail || [titleOf(step), step.file].filter(Boolean).join(': '), k)}>+ {k}</button>)}
                </div>
              </div>
            )}
            {lane && !step && (
              <div className="vm-card" key={lane.id}>
                <div className="vm-card-who" style={{['--c' as any]: lane.color}}><span className="vm-dot" /><b>{lane.role}</b><span>{new Date(lane.startedAt).toLocaleTimeString()}</span></div>
                <h3>{lane.name}</h3>
                <dl className="vm-facts">
                  {lane.model && <><dt>Model</dt><dd>{modelName(lane.model)}</dd></>}
                  {(boss || lane.askedBy) && <><dt>Asked by</dt><dd>{boss?.name ?? lane.askedBy}</dd></>}
                  <dt>{lane.status === 'running' ? 'Working for' : 'Took'}</dt><dd>{fmt(lane.endedAt - lane.startedAt)}, {plural(lane.steps.length, 'step')}</dd>
                </dl>
                {lane.purpose && <p className="vm-text">{lane.purpose}</p>}
                {lane.purpose && <div className="vm-actions">{PINS.map((k) => <button key={k} className="vm-pin" onClick={() => pin(lane.purpose, k)}>+ {k}</button>)}</div>}
              </div>
            )}
            {scene && (
              <div className="vm-card" key={scene.clip}>
                <h3>{scene.name}</h3>
                {scene.frames.length > 0 && <div className="vm-frames">{scene.frames.map((f) => <Img key={f} src={srcOf(previewUrl, f, scene.rev)} gone={null} />)}</div>}
                <p className="vm-text">{scene.brief || 'No brief was kept for this scene.'}</p>
                {scene.brief && <div className="vm-actions">{(['look', 'motion', 'note'] as const).map((k) => <button key={k} className="vm-pin" onClick={() => pin(`${scene.name}: ${scene.brief}`, k)}>+ {k}</button>)}</div>}
              </div>
            )}
            {beat && (
              <div className="vm-card" key={`${beat.name}${beat.at}${beat.line}`}>
                <h3 className="vm-cap">{beat.name}</h3>
                {beat.line && <p className="vm-quote">“{beat.line}”</p>}
                {beat.visual && <p className="vm-text">{beat.visual}</p>}
                {beat.intent && <p className="vm-text muted">{beat.intent}</p>}
                <div className="vm-actions"><button className="vm-pin" onClick={() => pin(`${beat.name}: ${[beat.line, beat.visual, beat.intent].filter(Boolean).join(' · ')}`, 'story')}>+ story</button></div>
              </div>
            )}
            {!lane && !scene && !beat && <div className="vm-hint"><Icon name="cursor" size={16} />Click a step, a beat or a scene to read it in full, then pin what is worth keeping.</div>}
          </aside>
        </div>
      )}

      {m && m.scenes.length > 0 && (
        <footer className="vm-scenes">
          {m.scenes.map((s, i) => (
            <button key={s.clip} className={`vm-scene ${scene === s ? 'on' : ''}`} style={{['--i' as any]: Math.min(i, 14)}} title={s.name} onClick={() => setPick({scene: s.clip})}>
              <div className="vm-scene-img">{s.frames.length ? <Img src={srcOf(previewUrl, s.frames[1] ?? s.frames[0], s.rev)} gone={<Icon name="film" size={16} />} /> : <Icon name={s.built ? 'film' : 'sparkles'} size={16} />}</div>
              <b>{s.name}</b>
            </button>
          ))}
        </footer>
      )}

      <section className={`vm-pb ${pbOpen ? 'open' : ''}`}>
        <header><Icon name="bookmark" size={14} /><input value={pbTitle} onChange={(e) => setPbTitle(e.target.value)} /><button className="vm-btn ghost" onClick={() => setPbOpen(false)}><Icon name="x" size={13} /></button></header>
        <p className="muted tiny">What made this video work, in your words. Saved to the Library as a direction you can @-mention in any project.</p>
        <div className="vm-pb-list">
          {playbook.map((it, i) => (
            <div key={i} className="vm-pb-item" style={{['--i' as any]: i}}>
              <select value={it.kind} onChange={(e) => setPlaybook((l) => l.map((x, k) => (k === i ? {...x, kind: e.target.value as Item['kind']} : x)))}>
                {PINS.map((k) => <option key={k}>{k}</option>)}
              </select>
              <textarea value={it.text} rows={3} onChange={(e) => setPlaybook((l) => l.map((x, k) => (k === i ? {...x, text: e.target.value} : x)))} />
              <button className="icon" title="Remove" onClick={() => setPlaybook((l) => l.filter((_, k) => k !== i))}><Icon name="trash" size={12} /></button>
            </div>
          ))}
          {!playbook.length && <p className="muted tiny">Pin steps, beats or scenes with + story, + look, + motion…, or add your own.</p>}
        </div>
        <div className="vm-pb-foot">
          <button className="ghost small" onClick={() => setPlaybook((l) => [...l, {kind: 'note', text: ''}])}>+ Add</button>
          <span className="spacer" />
          {saved && <span className="tiny muted vm-saved">{saved}</span>}
          <button className="primary small" disabled={!playbook.some((i) => i.text.trim())} onClick={save}>Save to Library</button>
        </div>
      </section>
    </div>
  );
}
