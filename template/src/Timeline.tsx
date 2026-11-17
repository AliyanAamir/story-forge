import React, {createContext, useContext} from 'react';
import {AbsoluteFill, Audio, Img, interpolate, OffthreadVideo, Sequence, staticFile, useCurrentFrame} from 'remotion';

type Clip = Record<string, any> & {id: string; track: string; type: string; start: number; duration: number};
type Track = {id: string; kind: 'video' | 'audio'; hidden?: boolean; muted?: boolean};
export type Project = {fps: number; width: number; height: number; tracks: Track[]; clips: Clip[]};

// Render uses static imports, the preview uses lazy per-scene imports so one broken scene can't break the rest.
export const SceneContext = createContext<(name: string) => React.ComponentType | undefined>(() => undefined);

export const projectDuration = (p: Project) => Math.max(1, ...p.clips.map((c) => c.start + c.duration));

class Guard extends React.Component<{name: string; children: React.ReactNode}, {error?: string}> {
  state: {error?: string} = {};
  static getDerivedStateFromError(e: Error) {
    return {error: e.message};
  }
  render() {
    return this.state.error ? <Placeholder label={`${this.props.name}: ${this.state.error}`} error /> : this.props.children;
  }
}

const Placeholder: React.FC<{label: string; error?: boolean}> = ({label, error}) => (
  <AbsoluteFill style={{background: error ? '#3a0d12' : '#15161c', color: error ? '#ff8a8a' : '#8b8fa3', alignItems: 'center', justifyContent: 'center', fontFamily: 'system-ui', fontSize: 36, padding: 80, textAlign: 'center'}}>
    {label}
  </AbsoluteFill>
);

const Visual: React.FC<{c: Clip; children: React.ReactNode}> = ({c, children}) => {
  const f = useCurrentFrame();
  // tIn runs 0 -> 1 as the clip arrives, tOut 0 -> 1 as it leaves
  const tIn = c.fadeIn ? interpolate(f, [0, c.fadeIn], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}) : 1;
  const tOut = c.fadeOut ? interpolate(f, [c.duration - c.fadeOut, c.duration], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}) : 0;
  const kind = c.transition ?? 'fade';
  const fade = kind === 'fade' || kind === 'zoom' ? tIn * (1 - tOut) : 1;
  const slide = kind === 'slide' ? (1 - tIn) * 100 - tOut * 100 : 0;
  const zoom = kind === 'zoom' ? 1 + 0.15 * (1 - tIn) - 0.15 * tOut : 1;
  const wipe = kind === 'wipe' ? `inset(0 ${(1 - tIn) * 100}% 0 ${tOut * 100}%)` : undefined;
  return (
    <AbsoluteFill style={{opacity: (c.opacity ?? 1) * fade, clipPath: wipe, transform: `translate(calc(${slide}% + ${c.x ?? 0}px), ${c.y ?? 0}px) scale(${(c.scale ?? 1) * zoom})`}}>
      {children}
    </AbsoluteFill>
  );
};

const SceneClip: React.FC<{c: Clip}> = ({c}) => {
  const Scene = useContext(SceneContext)(c.scene);
  return Scene ? (
    <Guard name={c.scene}>
      <React.Suspense fallback={<Placeholder label={`Loading ${c.scene}…`} />}>
        <Scene />
      </React.Suspense>
    </Guard>
  ) : (
    <Placeholder label={`Building ${c.scene}…`} />
  );
};

const TextClip: React.FC<{c: Clip}> = ({c}) => (
  <AbsoluteFill style={{alignItems: 'center', justifyContent: c.align === 'top' ? 'flex-start' : c.align === 'center' ? 'center' : 'flex-end', padding: '6% 8%'}}>
    <div style={{fontFamily: 'Inter, system-ui, sans-serif', fontSize: c.fontSize ?? 64, fontWeight: c.fontWeight ?? 700, color: c.color ?? '#fff', background: c.background ?? 'transparent', padding: c.background ? '0.2em 0.5em' : 0, borderRadius: 12, textAlign: 'center', lineHeight: 1.2, textShadow: c.background ? 'none' : '0 2px 12px rgba(0,0,0,.6)', whiteSpace: 'pre-wrap'}}>
      {c.text}
    </div>
  </AbsoluteFill>
);

const ClipView: React.FC<{c: Clip; muted: boolean}> = ({c, muted}) => {
  // fadeIn/fadeOut also ramp the sound (frame is relative to the clip's Sequence)
  const ramp = (f: number) => Math.min(c.fadeIn ? f / c.fadeIn : 1, c.fadeOut ? (c.duration - f) / c.fadeOut : 1, 1);
  const volume = muted ? 0 : (f: number) => (c.volume ?? 1) * Math.max(0, ramp(f));
  if (c.type === 'audio') return <Audio src={staticFile(c.src)} trimBefore={c.trimBefore || undefined} volume={volume} playbackRate={c.speed ?? 1} />;
  const inner =
    c.type === 'scene' ? <SceneClip c={c} /> :
    c.type === 'video' ? <OffthreadVideo src={staticFile(c.src)} trimBefore={c.trimBefore || undefined} volume={volume} playbackRate={c.speed ?? 1} style={{width: '100%', height: '100%', objectFit: c.fit ?? 'contain'}} /> :
    c.type === 'image' ? <Img src={staticFile(c.src)} style={{width: '100%', height: '100%', objectFit: c.fit ?? 'contain'}} /> :
    c.type === 'text' ? <TextClip c={c} /> : null;
  return <Visual c={c}>{inner}</Visual>;
};

export const Timeline: React.FC<{project: Project}> = ({project}) => {
  // tracks are listed top layer first, so paint them in reverse
  const order = [...project.tracks].reverse();
  return (
    <AbsoluteFill style={{background: '#000'}}>
      {order.filter((t) => !t.hidden).map((t) => (
        <AbsoluteFill key={t.id}>
          {project.clips.filter((c) => c.track === t.id).map((c) => (
            <Sequence key={c.id} from={c.start} durationInFrames={c.duration} layout={t.kind === 'audio' ? 'none' : 'absolute-fill'}>
              <ClipView c={c} muted={!!t.muted} />
            </Sequence>
          ))}
        </AbsoluteFill>
      ))}
    </AbsoluteFill>
  );
};
