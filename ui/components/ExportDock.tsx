import React, {useEffect, useState} from 'react';
import {Icon} from './Icon';
import {call} from '../api';

export type ExportState = {
  progress: number; stage: 'preparing' | 'rendering' | 'muxing' | 'done' | 'failed'; rendered?: number; total?: number;
  startedAt: number; format: string; cancelling?: boolean; out?: string; error?: string; job?: string;
};
const STAGE: Record<ExportState['stage'], string> = {preparing: 'Preparing the project', rendering: 'Rendering frames', muxing: 'Finishing and removing metadata', done: 'Export finished', failed: 'Export stopped'};
const clock = (s: number) => (s < 60 ? `${Math.round(s)}s` : `${Math.floor(s / 60)}m ${String(Math.round(s % 60)).padStart(2, '0')}s`);

// Floating export progress: a card with the bar, stage, frames, elapsed and ETA; collapses to a pill.
export function ExportDock({x, onDismiss, onCancel}: {x: ExportState; onDismiss: () => void; onCancel: () => void}) {
  const [min, setMin] = useState(false);
  const [, tick] = useState(0);
  const live = x.stage !== 'done' && x.stage !== 'failed';
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [live]);
  const pct = Math.round(Math.min(1, Math.max(0, x.progress)) * 100);
  const elapsed = (Date.now() - x.startedAt) / 1000;
  const eta = x.stage === 'rendering' && x.progress > 0.03 ? (elapsed / x.progress) * (1 - x.progress) : null;
  const cancel = onCancel;
  const bar = <div className={`xd-bar ${x.stage === 'preparing' ? 'indet' : ''} ${x.stage}`}><i style={{width: `${x.stage === 'done' ? 100 : pct}%`}} /></div>;

  if (min) return (
    <div className={`xd-pill ${x.stage}`} onClick={() => setMin(false)} title="Show export progress">
      {live ? <i className="spin" /> : <Icon name={x.stage === 'done' ? 'check' : 'x'} size={13} />}
      <b>{live ? (x.stage === 'preparing' ? 'Preparing…' : `${pct}%`) : x.stage === 'done' ? 'Exported' : 'Stopped'}</b>
      {bar}
      {live && <button className="icon" title="Cancel export" disabled={x.cancelling} onClick={(e) => (e.stopPropagation(), cancel())}><Icon name="x" size={12} /></button>}
    </div>
  );
  return (
    <div className={`xd ${x.stage}`} role="status">
      <div className="xd-head">
        <span className="xd-ico">{live ? <Icon name="download" size={14} /> : <Icon name={x.stage === 'done' ? 'check' : 'x'} size={14} />}</span>
        <div className="grow">
          <b>{x.stage === 'done' ? 'Video exported' : x.stage === 'failed' ? (x.cancelling ? 'Export cancelled' : 'Export failed') : `Exporting ${x.format.toUpperCase()}`}</b>
          <span className="muted small">{x.cancelling && live ? 'Cancelling…' : x.stage === 'failed' && x.error && !x.cancelling ? x.error : STAGE[x.stage]}</span>
        </div>
        {live && <span className="xd-pct">{x.stage === 'preparing' ? '' : `${pct}%`}</span>}
        <button className="icon" title="Collapse" onClick={() => setMin(true)}><Icon name="chevronRight" size={14} className="xd-min" /></button>
        {!live && <button className="icon" title="Dismiss" onClick={onDismiss}><Icon name="x" size={14} /></button>}
      </div>
      {bar}
      <div className="xd-foot">
        <span className="muted small">
          {x.total ? `${x.rendered ?? 0} / ${x.total} frames · ` : ''}{clock(elapsed)}{eta !== null ? ` · about ${clock(eta)} left` : ''}
        </span>
        <span className="spacer" />
        {live && <button className="ghost small danger" disabled={x.cancelling} onClick={cancel}><Icon name="stop" size={12} /> {x.cancelling ? 'Cancelling' : 'Cancel'}</button>}
        {x.stage === 'done' && x.out && (
          <>
            <button className="ghost small" onClick={() => call('reveal', x.out)}><Icon name="folder" size={12} /> Show in Finder</button>
            <button className="primary small" onClick={() => call('space:open', x.out)}><Icon name="play" size={12} /> Play</button>
          </>
        )}
      </div>
    </div>
  );
}
