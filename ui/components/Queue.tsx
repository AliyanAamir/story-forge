import {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import {Icon, IconName} from './Icon';
import {call} from '../api';

export type Job = {id: string; lane: string; kind: string; label: string; status: 'queued' | 'running' | 'done' | 'error' | 'cancelled'; progress: number; createdAt: number; startedAt?: number; endedAt?: number; error?: string; cancellable: boolean};

const LANE: Record<string, {label: string; icon: IconName}> = {
  agents: {label: 'Agents', icon: 'sparkles'}, export: {label: 'Export', icon: 'download'}, import: {label: 'Import', icon: 'upload'},
  cutout: {label: 'Cutout', icon: 'scissors'}, scout: {label: 'Scout', icon: 'film'},
};
const dur = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};

// The queue opens as a panel over the right edge: it shows the whole batch at once, stays out of the
// way of the edit, and closes with Esc or a click outside (a sheet, not a menu: jobs have their own actions).
export function QueueDrawer({jobs, onClose}: {jobs: Job[]; onClose: () => void}) {
  const [, tick] = useState(0);
  const running = jobs.filter((j) => j.status === 'running');
  const queued = jobs.filter((j) => j.status === 'queued');
  const finished = jobs.filter((j) => j.status !== 'running' && j.status !== 'queued').reverse();
  useEffect(() => {
    if (!running.length) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [running.length]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const row = (j: Job, i?: number) => {
    const lane = LANE[j.lane] ?? {label: j.lane, icon: 'layers' as IconName};
    const meta = j.status === 'running' ? `${j.progress > 0 && j.progress < 1 ? `${Math.round(j.progress * 100)}% · ` : ''}${dur(Date.now() - (j.startedAt ?? j.createdAt))}`
      : j.status === 'queued' ? (i !== undefined ? `#${i + 1} in line` : 'Waiting')
        : j.status === 'done' ? `Done in ${dur((j.endedAt ?? 0) - (j.startedAt ?? j.createdAt))}` : j.status === 'cancelled' ? 'Cancelled' : 'Failed';
    return (
      <div key={j.id} className={`qd-job ${j.status}`}>
        <span className="qd-ico"><Icon name={lane.icon} size={14} /></span>
        <div className="qd-main">
          <div className="qd-top"><b className="ellipsis" title={j.label}>{j.label}</b></div>
          <div className="qd-meta"><span>{lane.label}</span><span>{meta}</span></div>
          {j.status === 'running' && <div className={`qd-bar ${j.progress > 0 ? '' : 'indet'}`}><i style={{width: `${Math.round(j.progress * 100)}%`}} /></div>}
          {j.status === 'error' && j.error && <div className="qd-err">{j.error}</div>}
        </div>
        {j.cancellable && <button className="ghost small" onClick={() => call('queue:cancel', j.id)}>{j.status === 'queued' ? 'Remove' : 'Stop'}</button>}
        {j.status === 'done' && <Icon name="check" size={14} className="qd-ok" />}
      </div>
    );
  };

  return createPortal(
    <div className="qd-bg" onPointerDown={onClose}>
      <aside className="qd" role="dialog" aria-label="Queue" onPointerDown={(e) => e.stopPropagation()}>
        <header className="qd-head">
          <div>
            <h2>Queue</h2>
            <span className="muted small">{running.length} running · {queued.length} waiting</span>
          </div>
          <span className="spacer" />
          <button className="icon" title="Close (Esc)" onClick={onClose}><Icon name="x" size={15} /></button>
        </header>
        <div className="qd-body">
          {!jobs.length && (
            <div className="qd-empty">
              <Icon name="layers" size={22} />
              <b>Nothing in the queue</b>
              <span className="muted small">Agent runs, exports, imports and cutouts show up here. Fire off as many as you like: they run in order.</span>
            </div>
          )}
          {running.length > 0 && <section><h3>Running</h3>{running.map((j) => row(j))}</section>}
          {queued.length > 0 && (
            <section>
              <h3>Waiting <button className="qd-link" onClick={() => call('queue:cancel-queued')}>Remove all</button></h3>
              {queued.map((j, i) => row(j, i))}
            </section>
          )}
          {finished.length > 0 && (
            <section>
              <h3>Finished <button className="qd-link" onClick={() => call('queue:clear')}>Clear</button></h3>
              {finished.map((j) => row(j))}
            </section>
          )}
        </div>
        <footer className="qd-foot muted small">Agent runs go one at a time so they never edit over each other. Exports, imports, cutouts and Scout each run in their own lane alongside.</footer>
      </aside>
    </div>,
    document.body,
  );
}
