import React, {useEffect, useMemo, useRef, useState} from 'react';
import {call} from '../api';
import {Icon} from './Icon';

// Visual Mode: the making of this video. Every agent is a lane on one clock; its steps (what it thought, said,
// looked at, asked for and made) are nodes along it, and delegation is drawn as a curve from the lane that asked to
// the lane that answered. Replay plays the whole making back in order. Click anything to read it in full; pin the
// parts worth keeping to the Playbook and save it as a direction any future video can use.
type Step = {kind: 'say' | 'think' | 'act' | 'make' | 'look' | 'ask' | 'you' | 'done' | 'error'; at: number; text?: string; tool?: string; label?: string; file?: string; image?: string | null; detail?: string | null; input?: any; cost?: number; ms?: number};
type Lane = {id: string; name: string; role: string; model: string; color: string; status: string; purpose: string; parent: string | null; startedAt: number; endedAt: number; steps: Step[]};
type Beat = {name: string; at: number; line?: string; visual?: string; intent?: string};
type Making = {title: string; span: {from: number; to: number}; agents: Lane[]; story: {premise?: string; archetype?: string; hook?: any; beats?: Beat[]; payoff?: any; exemplars?: any[]} | null; style: string; scenes: {clip: string; name: string; brief: string; frames: string[]; built: boolean}[]; playbook: {title: string; items: Item[]; notes: string} | null};
type Item = {kind: 'story' | 'look' | 'motion' | 'edit' | 'sound' | 'note'; text: string};
type Pick = {lane: Lane; step: Step} | {scene: Making['scenes'][number]} | {beat: Beat} | null;

const KIND_ICON: Record<Step['kind'], string> = {say: 'message', think: 'lightbulb', act: 'zap', make: 'fileCode', look: 'eye', ask: 'help', you: 'user', done: 'check', error: 'x'};
const LANE_H = 64;
const fmt = (ms: number) => (ms < 60000 ? `${Math.round(ms / 1000)}s` : `${Math.floor(ms / 60000)}m ${Math.round((ms % 60000) / 1000)}s`);

export function VisualMode({previewUrl, onClose}: {previewUrl: string; onClose: () => void}) {
  const [m, setM] = useState<Making | null>(null);
  const [err, setErr] = useState('');
  const [pick, setPick] = useState<Pick>(null);
  const [zoom, setZoom] = useState(1);
  const [replay, setReplay] = useState<number | null>(null); // 0..1 while replaying
  const [playbook, setPlaybook] = useState<Item[]>([]);
  const [pbOpen, setPbOpen] = useState(false);
  const [pbTitle, setPbTitle] = useState('');
  const [saved, setSaved] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(1000);

  useEffect(() => {
    call<Making>('makingof:get').then((d) => {
      setM(d);
      setPbTitle(d.playbook?.title ?? `Playbook · ${d.title}`);
      setPlaybook(d.playbook?.items ?? []);
    }, (e) => setErr(String(e?.message ?? e)));
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [m]);
  // replay: the clock runs from the first step to the last in 10 s
  useEffect(() => {
    if (replay === null) return;
    let raf = 0;
    const start = performance.now() - replay * 10000;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 10000);
      setReplay(p);
      if (p < 1) raf = requestAnimationFrame(tick);
      else setTimeout(() => setReplay(null), 600);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [replay === null]);

  const span = m ? Math.max(1000, m.span.to - m.span.from) : 1;
  const inner = Math.max(width - 220, 400) * zoom;
  const x = (t: number) => 200 + ((t - (m?.span.from ?? 0)) / span) * (inner - 40);
  const now = replay === null ? Infinity : (m?.span.from ?? 0) + replay * span;
  const lanes = m?.agents ?? [];
  const laneY = (i: number) => 18 + i * LANE_H + LANE_H / 2;
  const edges = useMemo(() => lanes.map((a, i) => {
    const p = lanes.findIndex((b) => b.id === a.parent);
    return p < 0 ? null : {from: p, to: i, at: a.startedAt, color: a.color};
  }).filter(Boolean) as {from: number; to: number; at: number; color: string}[], [lanes]);

  const pin = (text: string, kind: Item['kind'] = 'note') => {
    setPlaybook((l) => [...l, {kind, text: text.trim().slice(0, 1200)}]);
    setPbOpen(true);
  };
  const save = async () => {
    const r = await call<{saved: boolean; title: string}>('makingof:save', {title: pbTitle, items: playbook}).catch((e) => (setSaved(String(e?.message ?? e)), null));
    if (r?.saved) setSaved(`Saved "${r.title}" to your Library: @-mention it in any project`);
  };

  return (
    <div className="vm" onPointerDown={(e) => e.stopPropagation()}>
      <div className="vm-bg" />
      <header className="vm-head">
        <div className="vm-title"><Icon name="sparkles" size={16} /><div><b>The making of {m?.title ?? '…'}</b><span>{m ? `${lanes.length} agents · ${lanes.reduce((n, a) => n + a.steps.length, 0)} steps · ${fmt(span)}` : 'Gathering the story…'}</span></div></div>
        <span className="spacer" />
        <button className={`vm-btn ${replay !== null ? 'on' : ''}`} onClick={() => setReplay(replay === null ? 0 : null)} title="Play the making back in order"><Icon name={replay !== null ? 'stop' : 'play'} size={13} /> {replay !== null ? 'Stop' : 'Replay'}</button>
        <label className="vm-zoom" title="Zoom the clock"><Icon name="search" size={12} /><input type="range" min={1} max={6} step={0.1} value={zoom} onChange={(e) => setZoom(+e.target.value)} /></label>
        <button className={`vm-btn ${pbOpen ? 'on' : ''}`} onClick={() => setPbOpen(!pbOpen)}><Icon name="bookmark" size={13} /> Playbook{playbook.length ? ` · ${playbook.length}` : ''}</button>
        <button className="vm-btn ghost" onClick={onClose} title="Close (Esc)"><Icon name="x" size={14} /></button>
      </header>

      {err && <div className="vm-empty">{err}</div>}
      {m && !lanes.length && <div className="vm-empty"><Icon name="sparkles" size={28} /><b>No agent work yet</b><span>When agents make or edit this video, every thought, reference and decision shows up here.</span></div>}

      {m && lanes.length > 0 && (
        <div className="vm-body">
          {m.story && (
            <aside className="vm-story">
              <div className="vm-sec">Story</div>
              {m.story.archetype && <div className="vm-chip">{m.story.archetype}</div>}
              {m.story.premise && <p className="vm-premise">{m.story.premise}</p>}
              {m.story.hook?.line && <div className="vm-hook" onClick={() => setPick({beat: {name: 'hook', at: m.story!.hook.at ?? 0, line: m.story!.hook.line, visual: m.story!.hook.visual}})}><span>Hook</span>“{m.story.hook.line}”</div>}
              <div className="vm-beats">
                {(m.story.beats ?? []).map((b, i) => (
                  <button key={i} className="vm-beat" style={{['--i' as any]: i}} onClick={() => setPick({beat: b})}>
                    <i>{b.name}</i><span>{b.line ?? b.visual ?? ''}</span><em>{typeof b.at === 'number' ? `${b.at.toFixed(1)}s` : ''}</em>
                  </button>
                ))}
              </div>
              {(m.story.exemplars ?? []).length > 0 && <><div className="vm-sec">Borrowed from</div>{m.story.exemplars!.map((x: any, i: number) => <div key={i} className="vm-ex">{x.title ?? x.id ?? String(x)}</div>)}</>}
            </aside>
          )}

          <main className="vm-map" ref={scroller}>
            <div className="vm-canvas" style={{width: inner + 200, height: lanes.length * LANE_H + 40}}>
              <svg className="vm-edges" width={inner + 200} height={lanes.length * LANE_H + 40}>
                <defs>
                  {edges.map((e, i) => <linearGradient key={i} id={`vm-g${i}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={lanes[e.from].color} /><stop offset="1" stopColor={e.color} /></linearGradient>)}
                </defs>
                {edges.map((e, i) => {
                  const x0 = x(e.at), y0 = laneY(e.from), y1 = laneY(e.to);
                  const shown = e.at <= now;
                  return <path key={i} className={`vm-edge ${shown ? 'in' : ''}`} d={`M ${x0} ${y0} C ${x0 + 40} ${y0}, ${x0 - 10} ${y1}, ${x0 + 24} ${y1}`} stroke={`url(#vm-g${i})`} style={{animationDelay: `${i * 60}ms`}} />;
                })}
              </svg>
              {lanes.map((a, i) => (
                <div key={a.id} className="vm-lane" style={{top: laneY(i) - LANE_H / 2, height: LANE_H, ['--c' as any]: a.color, ['--i' as any]: i}}>
                  <div className="vm-who" onClick={() => setPick({lane: a, step: {kind: 'say', at: a.startedAt, text: a.purpose || a.name}})}>
                    <span className="vm-dot" />
                    <div><b>{a.name}</b><span>{a.role} · {a.model.replace('claude-', '')}</span></div>
                  </div>
                  <div className="vm-span" style={{left: x(a.startedAt), width: Math.max(6, x(a.endedAt) - x(a.startedAt))}} />
                  {a.steps.map((s, j) => {
                    const shown = s.at <= now;
                    const on = pick && 'step' in pick && pick.step === s;
                    return (
                      <button key={j} className={`vm-node ${s.kind} ${shown ? '' : 'hid'} ${on ? 'on' : ''}`} style={{left: x(s.at), ['--j' as any]: j}}
                        title={s.label ?? s.text?.slice(0, 120)} onClick={() => setPick({lane: a, step: s})}>
                        {s.image ? <img src={`${previewUrl}${s.image}`} alt="" /> : <Icon name={KIND_ICON[s.kind]} size={11} />}
                      </button>
                    );
                  })}
                </div>
              ))}
              {replay !== null && <div className="vm-now" style={{left: x(now)}} />}
            </div>
          </main>

          <aside className={`vm-detail ${pick ? 'open' : ''}`}>
            {pick && 'step' in pick && (
              <div className="vm-card" key={`${pick.lane.id}${pick.step.at}${pick.step.kind}`}>
                <div className="vm-card-who" style={{['--c' as any]: pick.lane.color}}><span className="vm-dot" /><b>{pick.lane.name}</b><span>{new Date(pick.step.at).toLocaleTimeString()}</span></div>
                <h3>{pick.step.kind === 'think' ? 'Thinking' : pick.step.kind === 'say' ? 'Said' : pick.step.label ?? pick.step.kind}</h3>
                {pick.step.file && <code className="vm-file">{pick.step.file}</code>}
                {pick.step.image && <img className="vm-img" src={`${previewUrl}${pick.step.image}`} alt="" />}
                {(pick.step.text || pick.step.detail) && <p className="vm-text">{pick.step.text ?? pick.step.detail}</p>}
                {pick.step.input && <details className="vm-input"><summary>What it asked for</summary><pre>{JSON.stringify(pick.step.input, null, 1)}</pre></details>}
                <div className="vm-actions">
                  {['story', 'look', 'motion', 'edit', 'sound', 'note'].map((k) => <button key={k} className="vm-pin" onClick={() => pin(pick.step.text ?? pick.step.detail ?? `${pick.step.label}: ${pick.step.file ?? ''}`, k as Item['kind'])}>+ {k}</button>)}
                </div>
              </div>
            )}
            {pick && 'scene' in pick && (
              <div className="vm-card" key={pick.scene.clip}>
                <h3>{pick.scene.name}</h3>
                <div className="vm-frames">{pick.scene.frames.map((f) => <img key={f} src={`${previewUrl}${f}`} alt="" />)}</div>
                <p className="vm-text">{pick.scene.brief}</p>
                <div className="vm-actions">{['look', 'motion', 'note'].map((k) => <button key={k} className="vm-pin" onClick={() => pin(`${pick.scene.name}: ${pick.scene.brief}`, k as Item['kind'])}>+ {k}</button>)}</div>
              </div>
            )}
            {pick && 'beat' in pick && (
              <div className="vm-card" key={pick.beat.name + pick.beat.at}>
                <h3>{pick.beat.name}</h3>
                {pick.beat.line && <p className="vm-quote">“{pick.beat.line}”</p>}
                {pick.beat.visual && <p className="vm-text">{pick.beat.visual}</p>}
                {pick.beat.intent && <p className="vm-text muted">{pick.beat.intent}</p>}
                <div className="vm-actions"><button className="vm-pin" onClick={() => pin(`${pick.beat.name}: ${[pick.beat.line, pick.beat.visual, pick.beat.intent].filter(Boolean).join(' · ')}`, 'story')}>+ story</button></div>
              </div>
            )}
            {!pick && <div className="vm-hint"><Icon name="cursor" size={16} />Click a step, a beat or a scene to read it in full, then pin what is worth keeping.</div>}
          </aside>
        </div>
      )}

      {m && m.scenes.length > 0 && (
        <footer className="vm-scenes">
          {m.scenes.map((s, i) => (
            <button key={s.clip} className="vm-scene" style={{['--i' as any]: i}} onClick={() => setPick({scene: s})}>
              <div className="vm-scene-img">{s.frames[1] || s.frames[0] ? <img src={`${previewUrl}${s.frames[1] ?? s.frames[0]}`} alt="" /> : <Icon name="sparkles" size={16} />}</div>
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
                {['story', 'look', 'motion', 'edit', 'sound', 'note'].map((k) => <option key={k}>{k}</option>)}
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
