import React, {lazy, useEffect, useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Player, PlayerRef} from '@remotion/player';
import {Project, projectDuration, SceneContext, Timeline} from './Timeline';
import {Editor} from './editor';

// Lazy per-scene modules: a syntax error in one scene only breaks that clip.
const modules = import.meta.glob('../scenes/*.tsx');
const cache = new Map<string, React.ComponentType>();
const lookup = (name: string) => {
  const key = `../scenes/${name}.tsx`;
  if (!modules[key]) return undefined;
  if (!cache.has(key)) cache.set(key, lazy(modules[key] as () => Promise<{default: React.ComponentType}>));
  return cache.get(key);
};

const post = (msg: object) => window.parent.postMessage({source: 'vs-preview', ...msg}, '*');

const App = () => {
  const [saved, setProject] = useState<Project | null>(null);
  // a drag in progress shows on screen before the app saves it
  const [local, setLocal] = useState<{id: string; patch: Record<string, number>} | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const project = useMemo(() => (saved && local ? {...saved, clips: saved.clips.map((c) => (c.id === local.id ? {...c, ...local.patch} : c))} : saved), [saved, local]);
  const ref = useRef<PlayerRef>(null);
  const Comp = useMemo(() => (props: {project: Project}) => (
    <SceneContext.Provider value={lookup}>
      <Timeline project={props.project} />
    </SceneContext.Provider>
  ), []);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      const m = e.data;
      if (m?.source !== 'vs-app') return;
      if (m.type === 'project') setProject(m.project);
      if (m.type === 'select') setSelected(m.id ?? null);
      const p = ref.current;
      if (!p) return;
      if (m.type === 'seek') p.seekTo(m.frame);
      if (m.type === 'play') p.play();
      if (m.type === 'pause') p.pause();
      if (m.type === 'toggle') p.toggle();
    };
    window.addEventListener('message', onMsg);
    // keys pressed over the preview still drive the editor (play, delete, nudge, undo)
    const onKey = (e: KeyboardEvent) => {
      if (!/^( |Backspace|Delete|Escape|ArrowLeft|ArrowRight|Home|End|z|Z|s|S|d|D|t|T)$/.test(e.key)) return;
      e.preventDefault();
      post({type: 'key', key: e.key, code: e.code, shift: e.shiftKey, meta: e.metaKey, ctrl: e.ctrlKey, alt: e.altKey});
    };
    window.addEventListener('keydown', onKey);
    post({type: 'ready'});
    return () => (window.removeEventListener('message', onMsg), window.removeEventListener('keydown', onKey));
  }, []);

  useEffect(() => {
    const p = ref.current;
    if (!p) return;
    const frame = (e: {detail: {frame: number}}) => post({type: 'frame', frame: e.detail.frame});
    const play = () => post({type: 'playing', playing: true});
    const pause = () => post({type: 'playing', playing: false});
    p.addEventListener('frameupdate', frame);
    p.addEventListener('play', play);
    p.addEventListener('pause', pause);
    return () => {
      p.removeEventListener('frameupdate', frame);
      p.removeEventListener('play', play);
      p.removeEventListener('pause', pause);
    };
  }, [project !== null]);

  if (!project) return null;
  return (
    <div style={{position: 'relative', width: '100vw', height: '100vh'}}>
    <Player
      ref={ref}
      component={Comp}
      inputProps={{project}}
      durationInFrames={projectDuration(project)}
      fps={project.fps}
      compositionWidth={project.width}
      compositionHeight={project.height}
      style={{width: '100vw', height: '100vh'}}
      clickToPlay={false}
      // reels stack many sounds (voice, music, a dozen effects); the default of 5 shared audio tags crashes the player
      numberOfSharedAudioTags={40}
      acknowledgeRemotionLicense
    />
    <Editor project={project} selected={selected} onSelect={setSelected} onLocal={(id, patch) => setLocal(patch ? {id, patch} : null)} />
    </div>
  );
};

createRoot(document.getElementById('root')!).render(<App />);
