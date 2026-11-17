import React, {lazy, useEffect, useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Player, PlayerRef} from '@remotion/player';
import {Project, projectDuration, SceneContext, Timeline} from './Timeline';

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
  const [project, setProject] = useState<Project | null>(null);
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
      const p = ref.current;
      if (!p) return;
      if (m.type === 'seek') p.seekTo(m.frame);
      if (m.type === 'play') p.play();
      if (m.type === 'pause') p.pause();
      if (m.type === 'toggle') p.toggle();
    };
    window.addEventListener('message', onMsg);
    post({type: 'ready'});
    return () => window.removeEventListener('message', onMsg);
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
    />
  );
};

createRoot(document.getElementById('root')!).render(<App />);
