import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {Icon} from './Icon';
import {Avatar} from './Avatar';
import {Agent, AgentEvent, call, currentRun, modelLabel} from '../api';
import {Sentinel} from './Virtual';

type Run = <T>(p: Promise<T>) => Promise<T | undefined>;
const toolName = (e: AgentEvent) => (e.tool ?? '').replace(/^mcp__\w+?__/, '').replace(/_/g, ' ');
const toolFile = (e: AgentEvent) => e.file?.split('/').slice(-2).join('/') ?? '';
const time = (t: number) => new Date(t).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit', second: '2-digit'});
const dur = (s: number) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);

// which icon a tool step gets, by what it touches
const toolIcon = (name: string): Parameters<typeof Icon>[0]['name'] =>
  /watch|render|still|look|preview/.test(name) ? 'eye'
    : /music|sfx|sound|duck|voice|audio/.test(name) ? 'music'
      : /caption|text|title|font|theme/.test(name) ? 'type'
        : /transcrib|script|ask/.test(name) ? 'message'
          : /scene|write|edit|read|file|build/.test(name) ? 'layers'
            : /clip|cut|split|trim|move|timeline|canvas|track/.test(name) ? 'scissors'
              : /search|find|inspect|media/.test(name) ? 'search'
                : 'chevronRight';

// Light formatting for agent messages: paragraphs, bullet and numbered lists, **bold**, `code`, # headings.
function inline(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') && part.length > 4 ? <b key={i}>{part.slice(2, -2)}</b>
      : part.startsWith('`') && part.endsWith('`') && part.length > 2 ? <code key={i}>{part.slice(1, -1)}</code>
        : <React.Fragment key={i}>{part}</React.Fragment>,
  );
}
export function Rich({text}: {text: string}) {
  const blocks: React.ReactNode[] = [];
  let list: {ordered: boolean; items: string[]} | null = null;
  const flush = () => {
    if (!list) return;
    const L = list.ordered ? 'ol' : 'ul';
    blocks.push(<L key={blocks.length}>{list.items.map((t, i) => <li key={i}>{inline(t)}</li>)}</L>);
    list = null;
  };
  for (const raw of text.split('\n')) {
    const line = raw.trimEnd();
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    const num = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (bullet || num) {
      const ordered = !!num;
      if (list && list.ordered !== ordered) flush();
      list ??= {ordered, items: []};
      list.items.push((bullet ?? num)![1]);
      continue;
    }
    flush();
    if (!line.trim()) continue;
    const h = line.match(/^#{1,4}\s+(.*)$/);
    blocks.push(h ? <h4 key={blocks.length}>{inline(h[1])}</h4> : <p key={blocks.length}>{inline(line)}</p>);
  }
  flush();
  return <div className="rich">{blocks}</div>;
}

// Answer an agent's open question: suggested answers as buttons, or your own words.
export function QuestionBox({a, run, compact}: {a: Agent; run: Run; compact?: boolean}) {
  const [text, setText] = useState('');
  const q = a.question;
  if (!q) return null;
  const send = (answer: string) => answer.trim() && run(call('agent:answer', {id: q.id, text: answer})).then(() => setText(''));
  return (
    <div className={`ask-box ${compact ? 'compact' : ''}`} onClick={(e) => e.stopPropagation()}>
      <div className="ask-q"><Icon name="message" size={13} /> <span>{q.text}</span></div>
      {q.options.length > 0 && <div className="ask-options">{q.options.map((o) => <button key={o} className="ghost small" onClick={() => send(o)}>{o}</button>)}</div>}
      <div className="ask-reply">
        <textarea rows={compact ? 1 : 2} value={text} placeholder="Your answer…" onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey || compact) && !e.shiftKey && (e.preventDefault(), send(text))} />
        <button className="primary small" disabled={!text.trim()} onClick={() => send(text)}>Answer</button>
      </div>
    </div>
  );
}

type Item = {kind: 'event'; e: AgentEvent; i: number} | {kind: 'steps'; steps: AgentEvent[]; i: number};

// A run of tool steps, folded to one line until opened.
function Steps({steps, open: start}: {steps: AgentEvent[]; open: boolean}) {
  const [open, setOpen] = useState(start);
  useEffect(() => setOpen(start), [start]);
  const names = [...new Set(steps.map(toolName))];
  return (
    <div className={`ax-steps ${open ? 'open' : ''}`}>
      <button className="ax-steps-head" onClick={() => setOpen(!open)}>
        <Icon name="chevronRight" size={12} />
        <span className="ax-steps-n">{steps.length} step{steps.length > 1 ? 's' : ''}</span>
        <span className="ax-steps-names ellipsis">{names.slice(0, 5).join(' · ')}{names.length > 5 ? ` +${names.length - 5}` : ''}</span>
        <span className="ax-time">{time(steps[0].at)}</span>
      </button>
      {open && (
        <div className="ax-step-list">
          {steps.map((e, i) => (
            <div key={i} className="ax-step">
              <span className="ax-step-ico"><Icon name={toolIcon(toolName(e))} size={11} /></span>
              <span className="ax-step-name">{toolName(e)}</span>
              {toolFile(e) && <span className="ax-step-file ellipsis">{toolFile(e)}</span>}
              <span className="ax-time">{time(e.at)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// One agent, full screen: everything it did and said, its team, its questions, and a line to it while it runs.
// inline: drawn in place (full-window agents mode) instead of as a modal over the app.
// inline: only the run itself (the profile opens as the modal through onDetails)
export function AgentView({a, agents, run, onClose, onRetry, onOpen, inline, onDetails}: {a: Agent; agents: Agent[]; run: Run; onClose: () => void; onRetry: (mode?: 'again' | 'continue') => void; onOpen: (id: string) => void; inline?: boolean; onDetails?: () => void}) {
  const [log, setLog] = useState<AgentEvent[]>(a.log);
  const [msg, setMsg] = useState('');
  const [filter, setFilter] = useState<'all' | 'talk' | 'steps'>('all');
  const [query, setQuery] = useState('');
  const [atEnd, setAtEnd] = useState(true);
  const feed = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  // the live card carries the last 60 steps; the full history comes from the studio
  useEffect(() => {
    call<AgentEvent[]>('agent:log', a.id).then((l) => setLog(l?.length ? l : a.log), () => setLog(a.log));
  }, [a.id, a.log.length, a.log.at(-1)?.at, a.status]);
  useEffect(() => {
    pinned.current = true;
    setAtEnd(true);
  }, [a.id]);
  // stay on the newest entry while pinned, also when content grows after layout (fonts, opened step groups)
  useLayoutEffect(() => {
    const el = feed.current;
    if (!el) return;
    const stick = () => pinned.current && (el.scrollTop = el.scrollHeight);
    stick();
    const ro = new ResizeObserver(stick);
    for (const c of el.children) ro.observe(c);
    return () => ro.disconnect();
  }, [log.length, filter, query]);
  useEffect(() => {
    if (inline) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose, inline]);
  const [, tick] = useState(0);
  useEffect(() => {
    if (a.status !== 'running') return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [a.status]);

  const runLog = currentRun(log);
  const done = runLog.find((e) => e.type === 'done');
  const last = runLog.at(-1)?.at ?? a.startedAt;
  const secs = Math.max(0, Math.round(((a.status === 'running' ? Date.now() : done?.at ?? last) - a.startedAt) / 1000));
  const nTools = log.filter((e) => e.type === 'tool').length;
  const nTalk = log.filter((e) => e.type !== 'tool' && e.type !== 'done' && e.type !== 'restart').length;
  const nRuns = log.filter((e) => e.type === 'restart').length + 1;
  const cost = log.reduce((s, e) => s + (e.cost ?? 0), 0);
  const parent = agents.find((x) => x.id === a.parent);
  const children = agents.filter((x) => x.parent === a.id);
  const state = a.question ? 'waiting' : a.status;
  const stateLabel = a.question ? 'Waiting for you' : a.status === 'running' ? 'Working' : a.queued ? `Queued: ${a.queued}` : a.status === 'done' ? 'Done' : 'Stopped';

  // group consecutive tool steps; filter and search
  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (e: AgentEvent) => !q || `${e.text ?? ''} ${toolName(e)} ${e.file ?? ''}`.toLowerCase().includes(q);
    const out: Item[] = [];
    log.forEach((e, i) => {
      if (!match(e)) return;
      if (e.type === 'tool') {
        if (filter === 'talk') return;
        const prev = out[out.length - 1];
        if (prev?.kind === 'steps') prev.steps.push(e);
        else out.push({kind: 'steps', steps: [e], i});
      } else if ((e.type as string) === 'think') return;
      else if (filter !== 'steps' || e.type === 'error' || e.type === 'restart') out.push({kind: 'event', e, i});
    });
    return out;
  }, [log, filter, query]);
  const lastSteps = [...items].reverse().find((x) => x.kind === 'steps');
  // long runs: only the newest entries are mounted; scrolling up loads earlier ones and keeps your place
  const PAGE = 120;
  const [limit, setLimit] = useState(PAGE);
  useEffect(() => setLimit(PAGE), [a.id, filter, query]);
  const visible = items.length > limit ? items.slice(-limit) : items;
  const anchor = useRef<number | null>(null);
  const older = () => {
    if (feed.current) anchor.current = feed.current.scrollHeight - feed.current.scrollTop;
    setLimit((n) => n + PAGE);
  };
  useLayoutEffect(() => {
    const el = feed.current;
    if (el && anchor.current !== null) (el.scrollTop = el.scrollHeight - anchor.current), (anchor.current = null);
  }, [limit]);

  const send = async () => {
    if (!msg.trim()) return;
    const r = await run(call('agent:message', {agentId: a.id, text: msg}));
    if (r !== undefined) setMsg('');
  };
  const toEnd = () => {
    pinned.current = true;
    setAtEnd(true);
    feed.current?.scrollTo({top: feed.current.scrollHeight, behavior: 'smooth'});
  };

  const chip = (x: Agent, label?: string) => (
    <button key={x.id} className="ax-mate" style={{['--c' as any]: x.color}} onClick={() => onOpen(x.id)} title={x.purpose ?? x.name}>
      <Avatar agent={x} size={26} />
      <span className="grow ellipsis"><b>{x.name}</b>{label && <em>{label}</em>}</span>
      <span className={`ax-dot ${x.question ? 'waiting' : x.status}`} />
    </button>
  );

  const view = (
      <div className={`ax ${state} ${inline ? 'inline' : ''}`} style={{['--c' as any]: a.color}} onClick={(e) => e.stopPropagation()}>
        {!inline && <aside className="ax-side">
          <div className="ax-hero">
            <div className="ax-glow" />
            <Avatar agent={a} size={84} />
            <h2>{a.name}</h2>
            <div className="ax-tags">
              <span className={`model ${modelLabel(a.model).toLowerCase()}`}>{modelLabel(a.model)}</span>
              <span className={`ax-state ${state}`}><i />{stateLabel}</span>
            </div>
            <div className="ax-role muted small">{a.capabilities?.length ? a.capabilities.join(' · ') : a.role}</div>
          </div>
          <div className="ax-stats">
            <div><b>{dur(secs)}</b><span>{a.status === 'running' ? 'running' : 'took'}</span></div>
            <div><b>{nTools}</b><span>tool steps</span></div>
            <div><b>{nTalk}</b><span>messages</span></div>
            <div><b>{cost ? `$${cost.toFixed(2)}` : '—'}</b><span>equiv. cost{nRuns > 1 ? ` · ${nRuns} runs` : ''}</span></div>
          </div>
          {a.purpose && (
            <div className="ax-sec">
              <h3>Task</h3>
              <div className="ax-purpose">{a.purpose}</div>
            </div>
          )}
          {(parent || children.length > 0) && (
            <div className="ax-sec">
              <h3>Team</h3>
              {parent && chip(parent, 'started this agent')}
              {children.map((c) => chip(c, c.purpose ? undefined : c.role))}
            </div>
          )}
          <div className="ax-sec ax-started muted small">Started {new Date(a.startedAt).toLocaleString([], {month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'})}</div>
        </aside>}

        <section className="ax-main">
          {inline && (
            <button className="ax-head" onClick={onDetails} title="Open the agent's details">
              <Avatar agent={a} size={30} />
              <span className="grow ellipsis"><b>{a.name}</b><em className="ellipsis">{a.purpose ?? (a.capabilities?.length ? a.capabilities.join(' · ') : a.role)}</em></span>
              <span className={`model ${modelLabel(a.model).toLowerCase()}`}>{modelLabel(a.model)}</span>
              <span className={`ax-state ${state}`}><i />{stateLabel}</span>
              <span className="ax-head-meta">{dur(secs)} · {nTools} steps{nRuns > 1 ? ` · ${nRuns} runs` : ''}</span>
              <span className="ax-head-more">Details <Icon name="chevronRight" size={12} /></span>
            </button>
          )}
          <div className="ax-bar">
            <div className="seg">
              {(['all', 'talk', 'steps'] as const).map((f) => (
                <button key={f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>{f === 'all' ? 'Everything' : f === 'talk' ? 'Messages' : 'Tool steps'}</button>
              ))}
            </div>
            <label className="ax-search"><Icon name="search" size={13} /><input value={query} placeholder="Search this run" onChange={(e) => setQuery(e.target.value)} /></label>
            <span className="spacer" />
            {a.status === 'running' && <button className="ghost danger small" onClick={() => call('agent:stop')}><Icon name="stop" size={13} /> Stop all</button>}
            {a.queued && <span className="ax-queued"><Icon name="retry" size={12} /> {a.queued} is queued</span>}
            {a.status !== 'running' && !a.queued && a.retryable && <button className="ghost small" title="The same job from the start" onClick={() => (onRetry('again'), onClose())}><Icon name="retry" size={13} /> Run again</button>}
            {a.status === 'error' && !a.queued && a.continuable && <button className="primary small" title="Keep what it did and finish the rest" onClick={() => (onRetry('continue'), !inline && onClose())}><Icon name="play" size={12} /> Continue</button>}
            {!inline && <button className="icon" title="Close (Esc)" onClick={onClose}><Icon name="x" size={16} /></button>}
          </div>

          <div
            className="ax-feed"
            ref={feed}
            onScroll={(e) => {
              const end = e.currentTarget.scrollHeight - e.currentTarget.scrollTop - e.currentTarget.clientHeight < 60;
              pinned.current = end;
              if (end !== atEnd) setAtEnd(end);
            }}
          >
            {!log.length && <div className="ax-empty muted">Starting…</div>}
            {log.length > 0 && !items.length && <div className="ax-empty muted">Nothing matches.</div>}
            {items.length > limit && <Sentinel active onVisible={older} />}
            {visible.map((x) => {
              if (x.kind === 'steps') return <Steps key={`s${x.i}`} steps={x.steps} open={!!query || filter === 'steps' || (a.status === 'running' && x === lastSteps)} />;
              const e = x.e;
              if (e.type === 'done') return <div key={x.i} className="ax-end"><Icon name="check" size={13} /> Finished{e.ms ? ` in ${dur(Math.round(e.ms / 1000))}` : ''}{e.cost ? ` · $${e.cost.toFixed(3)} equiv.` : ''}</div>;
              if (e.type === 'restart') return <div key={x.i} className="ax-restart"><Icon name="retry" size={12} /> {e.text}<span className="ax-time">{time(e.at)}</span></div>;
              const who = e.type === 'user' ? 'You' : e.type === 'answer' ? 'Your answer' : e.type === 'ask' ? `${a.name} asks` : e.type === 'error' ? 'Error' : a.name;
              const mine = e.type === 'user' || e.type === 'answer';
              return (
                <div key={x.i} className={`ax-msg ${e.type} ${mine ? 'mine' : ''}`}>
                  {!mine && e.type !== 'error' && <Avatar agent={a} size={28} />}
                  <div className="ax-bubble">
                    <div className="ax-who"><b>{who}</b><span className="ax-time">{time(e.at)}</span></div>
                    {mine || e.type === 'error' ? <div className="ax-plain">{e.text}</div> : <Rich text={e.text ?? ''} />}
                  </div>
                </div>
              );
            })}
            {a.status === 'running' && !a.question && <div className="ax-working"><span className="typing"><b /><b /><b /></span> {a.name} is working…</div>}
          </div>
          {!atEnd && <button className="ax-jump" onClick={toEnd}><Icon name="arrowUp" size={13} /> Latest</button>}

          <div className="ax-foot">
            {a.question ? <QuestionBox a={a} run={run} /> : a.status === 'running' ? (
              <div className="ask-reply">
                <textarea rows={2} value={msg} placeholder={`Message ${a.name}: it reads it with its next step (⌘↵ to send)`} onChange={(e) => setMsg(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.metaKey || e.ctrlKey) && (e.preventDefault(), send())} />
                <button className="primary" disabled={!msg.trim()} onClick={send}>Send</button>
              </div>
            ) : <div className="muted small">{a.status === 'done' ? 'Finished. Run again repeats this job; @mention an agent in the chat for new work.' : a.continuable ? 'Stopped. Continue keeps what it did and finishes the rest; Run again starts over.' : 'Stopped. Run again starts this job over.'}</div>}
          </div>
        </section>
      </div>
  );
  return inline ? view : createPortal(<div className="ax-bg" onClick={onClose}>{view}</div>, document.body);
}
