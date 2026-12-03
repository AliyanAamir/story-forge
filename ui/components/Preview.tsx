import React, {forwardRef, useEffect, useImperativeHandle, useRef, useState} from 'react';
import {Agent, call, Clip, Gesture, Project} from '../api';
import {Icon} from './Icon';
import {lineAt, linesOf, replaceLine} from '../captions';

export type PreviewHandle = {seek: (f: number) => void; toggle: () => void; refresh: () => void; send: (msg: object) => void};
export type SceneMode = {scene: string; clip: string; sel: string | null};

type Props = {
  url: string; project: Project; agents: Agent[]; onFrame: (f: number) => void; onPlaying: (p: boolean) => void;
  selection: string[]; onPick: (id: string | null, add: boolean) => void; doOp: (name: string, args: object) => Promise<any>;
  run: <T>(p: Promise<T>) => Promise<T | undefined>; getFrame: () => number; gestures?: Gesture[];
  // a motion graphic opened for editing in the preview (double-click it), and the element selected inside it
  onSceneMode?: (m: SceneMode | null) => void;
};

// The preview is the project's HyperFrames composition in <hyperframes-player>, served by core/preview.mjs inside an
// iframe. Inside it an editor layer selects, moves and resizes what is on screen; changes come back here as clip edits.
export const Preview = forwardRef<PreviewHandle, Props>(({url, project, onFrame, onPlaying, selection, onPick, doOp, run, getFrame, gestures = [], onSceneMode}, ref) => {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [key, setKey] = useState(0);
  const latest = useRef(project);
  latest.current = project;
  const [editing, setEditing] = useState<string | null>(null);
  const post = (msg: object) => frameRef.current?.contentWindow?.postMessage({source: 'vs-app', ...msg}, '*');
  const sel = selection.length === 1 ? project.clips.find((c) => c.id === selection[0] && c.type !== 'audio') ?? null : null;

  useImperativeHandle(ref, () => ({
    seek: (frame) => post({type: 'seek', frame}),
    toggle: () => post({type: 'toggle'}),
    // a new or edited scene file needs the composition rebuilt
    refresh: () => setKey((k) => k + 1),
    send: (msg) => post(msg),
  }));

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const m = e.data;
      if (m?.source !== 'vs-preview' || e.source !== frameRef.current?.contentWindow) return;
      if (m.type === 'ready') post({type: 'project', project: latest.current}), post({type: 'select', id: sel?.id ?? null});
      if (m.type === 'frame') onFrame(m.frame);
      if (m.type === 'playing') onPlaying(m.playing);
      if (m.type === 'pick') (onPick(m.id, !!m.shift), m.id || setEditing(null));
      if (m.type === 'update' && m.id) doOp('updateClip', {id: m.id, patch: m.patch});
      // a hand edit inside a motion graphic: saved into its scene file (one undo step)
      if (m.type === 'sceneEdit' && m.scene && m.id) run(call('scene:edit', m.scene, m.id, m.patch));
      if (m.type === 'sceneAnim' && m.scene && m.edits?.length) run(call('scene:anim', m.scene, m.edits));
      if (m.type === 'sceneMode') onSceneMode?.(m.scene ? {scene: m.scene, clip: m.clip, sel: m.sel ?? null} : null);
      if (m.type === 'edit' && m.id) {
        const c = latest.current.clips.find((x) => x.id === m.id);
        if (c && (c.type === 'text' || c.type === 'captions')) setEditing(m.id);
      }
      // keys pressed over the preview go to the editor's shortcuts
      if (m.type === 'key') document.body.dispatchEvent(new KeyboardEvent('keydown', {key: m.key, code: m.code, shiftKey: m.shift, metaKey: m.meta, ctrlKey: m.ctrl, altKey: m.alt, bubbles: true}));
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [onFrame, onPlaying, onPick, doOp, sel?.id, onSceneMode]);

  useEffect(() => {
    post({type: 'project', project});
  }, [project]);
  // agents' actions: the stage shows a cursor going to what each one changes
  useEffect(() => {
    if (gestures.length) post({type: 'gestures', list: gestures});
  }, [gestures]);
  useEffect(() => {
    post({type: 'select', id: sel?.id ?? null});
    if (editing && editing !== sel?.id) setEditing(null);
  }, [sel?.id]);

  return (
    <div className="stage">
      <div className="canvas" style={{['--ar' as any]: project.width / project.height}}>
        <iframe key={key} ref={frameRef} src={url} title="Preview" />
        {!project.clips.length && (
          <div className="empty-stage">
            <h2>Start with a prompt or drop in footage</h2>
            <p>Describe a video on the right and agents will plan and build it, or import clips from the Media tab and edit them on the timeline.</p>
          </div>
        )}
        {editing && sel?.id === editing && <QuickEdit c={sel} fps={project.fps} frame={getFrame()} doOp={doOp} onClose={() => setEditing(null)} />}
      </div>
    </div>
  );
});

// Edit the words in place: a text clip's text, or the caption line on screen (with the lines around it).
function QuickEdit({c, fps, frame, doOp, onClose}: {c: Clip; fps: number; frame: number; doOp: Props['doOp']; onClose: () => void}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const lines = c.type === 'captions' ? linesOf(c.words ?? [], fps) : [];
  const [at, setAt] = useState(() => (c.type === 'captions' ? Math.max(0, lines.indexOf(lineAt(lines, frame - c.start)!)) : 0));
  const line = lines[at];
  const [text, setText] = useState(c.type === 'captions' ? line?.text ?? '' : c.text ?? '');
  useEffect(() => setText(c.type === 'captions' ? lines[at]?.text ?? '' : c.text ?? ''), [at]);
  useEffect(() => (box.current?.focus(), box.current?.select()), [at]);
  const save = async (andClose = true) => {
    if (c.type === 'text') text !== c.text && (await doOp('updateClip', {id: c.id, patch: {text}}));
    else if (line && text.trim() !== line.text) await doOp('updateClip', {id: c.id, patch: {words: replaceLine(c.words ?? [], line, text)}});
    if (andClose) onClose();
  };
  const go = async (d: number) => (await save(false), setAt((i) => Math.max(0, Math.min(lines.length - 1, i + d))));
  return (
    <div className="qedit" onPointerDown={(e) => e.stopPropagation()}>
      <div className="qe-head">
        <b>{c.type === 'captions' ? `Caption ${at + 1} of ${lines.length}` : 'Text'}</b>
        {line && <span className="muted tiny">{(c.start + line.start) / fps < 60 ? `${((c.start + line.start) / fps).toFixed(1)}s` : ''}</span>}
        <span className="spacer" />
        {c.type === 'captions' && <><button className="icon" title="Previous line" disabled={at === 0} onClick={() => go(-1)}><Icon name="chevronLeft" size={13} /></button><button className="icon" title="Next line" disabled={at >= lines.length - 1} onClick={() => go(1)}><Icon name="chevronRight" size={13} /></button></>}
        <button className="icon" title="Close (Esc)" onClick={onClose}><Icon name="x" size={13} /></button>
      </div>
      <textarea ref={box} rows={c.type === 'text' ? 3 : 2} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.preventDefault(), onClose());
          if (e.key === 'Enter' && !e.shiftKey) (e.preventDefault(), save());
          if (e.key === 'Tab' && c.type === 'captions') (e.preventDefault(), go(e.shiftKey ? -1 : 1));
        }} />
      <div className="qe-foot muted tiny">{c.type === 'captions' ? 'Enter saves · Tab next line · the words keep their timing' : 'Enter saves · Shift+Enter new line'}</div>
    </div>
  );
}

export const Cursor = ({color}: {color: string}) => (
  <svg width="18" height="22" viewBox="0 0 18 22" className="cursor-svg">
    <path d="M1 1 L1 17 L5.5 13 L8.5 20.5 L11.5 19.2 L8.6 12 L15 12 Z" fill={color} stroke="#fff" strokeWidth="1.4" strokeLinejoin="round" />
  </svg>
);
