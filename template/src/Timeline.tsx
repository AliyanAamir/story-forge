import React, {createContext, useContext} from 'react';
import {AbsoluteFill, Audio, Easing, Freeze, Img, interpolate, OffthreadVideo, random, Sequence, staticFile, useCurrentFrame, useVideoConfig} from 'remotion';
import {Captions, Grain, noise, Text3D, ThemeContext, Vignette} from './kit';
import {font} from './kit/fonts';

type Clip = Record<string, any> & {id: string; track: string; type: string; start: number; duration: number};
type Track = {id: string; kind: 'video' | 'audio'; hidden?: boolean; muted?: boolean};
export type Project = {fps: number; width: number; height: number; tracks: Track[]; clips: Clip[]; look?: {grade?: string; grain?: number; vignette?: number; contrast?: number; saturation?: number}; theme?: Record<string, string>};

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

// ---------- look ----------
const GRADE: Record<string, string> = {
  none: '',
  clean: 'contrast(1.06) saturate(1.08)',
  warm: 'sepia(0.16) saturate(1.18) contrast(1.06) hue-rotate(-6deg)',
  cool: 'saturate(1.04) contrast(1.07) hue-rotate(8deg) brightness(1.02)',
  'teal-orange': 'contrast(1.12) saturate(1.22) sepia(0.1) hue-rotate(-8deg)',
  moody: 'contrast(1.18) saturate(0.82) brightness(0.93)',
  mono: 'grayscale(1) contrast(1.15)',
  vivid: 'saturate(1.35) contrast(1.1)',
};
const LookContext = createContext<Project['look']>(undefined);
const gradeFilter = (look: Project['look']) => {
  if (!look) return '';
  const parts = [GRADE[look.grade ?? 'none'] ?? ''];
  if (look.contrast !== undefined && look.contrast !== 1) parts.push(`contrast(${look.contrast})`);
  if (look.saturation !== undefined && look.saturation !== 1) parts.push(`saturate(${look.saturation})`);
  return parts.filter(Boolean).join(' ');
};

// ---------- transitions ----------
// A transition is centred on the cut: N frames, half before and half after. Both clips are on screen for all of it:
// the outgoing clip keeps playing past its out point (or holds its last frame), the incoming one starts early (or holds its first).
type Fx = {type: string; frames: number; cut: number};
const inOut = Easing.bezier(0.65, 0, 0.35, 1);
const out = Easing.bezier(0.16, 1, 0.3, 1);
const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
type Style = {opacity?: number; transform?: string; filter?: string; blur?: [number, number]; overlay?: React.ReactNode; hidden?: boolean; radius?: number};

function transitionStyle(type: string, role: 'in' | 'out', p: number, seed: string, f: number): Style {
  const a = clamp01(p * 2); // first half
  const b = clamp01(p * 2 - 1); // second half
  const bell = Math.sin(Math.PI * p);
  switch (type) {
    case 'crossfade':
      return role === 'in' ? {opacity: inOut(p)} : {};
    case 'dip':
      return role === 'out' ? {opacity: 1 - a} : {opacity: b};
    case 'flash': {
      // a white flash peaks on the cut; the picture over-exposes into it and settles out of it
      const white = <AbsoluteFill style={{background: '#fff', opacity: Math.pow(bell, 1.6) * 0.96}} />;
      return role === 'out' ? {hidden: p >= 0.5, filter: `brightness(${1 + 1.5 * a}) saturate(${1 - 0.5 * a})`, transform: `scale(${1 + 0.05 * a})`, overlay: white} : {hidden: p < 0.5, filter: `brightness(${1 + 1.5 * (1 - b)})`, transform: `scale(${1.05 - 0.05 * out(b)})`, overlay: white};
    }
    case 'zoom':
      return role === 'out' ? {hidden: p >= 0.5, transform: `scale(${1 + 0.55 * Easing.in(Easing.cubic)(a)})`, filter: `blur(${22 * a}px) brightness(${1 + 0.4 * a})`} : {hidden: p < 0.5, transform: `scale(${1.55 - 0.55 * out(b)})`, filter: `blur(${22 * (1 - out(b))}px) brightness(${1.4 - 0.4 * b})`};
    case 'blur':
      return role === 'out' ? {hidden: p >= 0.5, filter: `blur(${36 * a}px)`, transform: `scale(${1 + 0.05 * a})`} : {hidden: p < 0.5, filter: `blur(${36 * (1 - out(b))}px)`, transform: `scale(${1.05 - 0.05 * b})`};
    case 'whip':
    case 'whip-up': {
      const e = inOut(p);
      const v = type === 'whip-up';
      const off = role === 'out' ? -e * 100 : (1 - e) * 100;
      return {transform: v ? `translateY(${off}%)` : `translateX(${off}%)`, blur: v ? [0, 110 * bell] : [110 * bell, 0]};
    }
    case 'push': {
      const e = inOut(p);
      return role === 'out' ? {transform: `translateX(${-e * 35}%) scale(${1 - 0.08 * e})`, filter: `brightness(${1 - 0.5 * e})`} : {transform: `translateX(${(1 - e) * 100}%)`};
    }
    case 'glitch': {
      const j = (k: string) => (random(`${seed}${k}${f}`) * 2 - 1) * bell;
      // RGB split: two tinted copies of the light, offset; slices of colour noise; frame jumps
      const base: Style = {transform: `scale(${1 + 0.1 * bell}) translate(${j('x') * 28}px, ${j('y') * 6}px) skewX(${j('s') * 4}deg)`, filter: `hue-rotate(${j('h') * 30}deg) saturate(${1 + bell * 0.6}) contrast(${1 + bell * 0.25})`,
        overlay: (
          <AbsoluteFill style={{mixBlendMode: 'screen', opacity: bell * 0.7}}>
            {[0, 1, 2, 3, 4].map((i) => <div key={i} style={{position: 'absolute', left: 0, right: 0, top: `${random(`${seed}b${i}${f}`) * 100}%`, height: `${0.6 + random(`${seed}t${i}${f}`) * 2.6}%`, background: i % 2 ? 'rgba(0,229,255,0.5)' : 'rgba(255,0,110,0.5)', transform: `translateX(${j(`o${i}`) * 60}px)`}} />)}
          </AbsoluteFill>
        )};
      return role === 'out' ? {...base, hidden: p >= 0.5} : {...base, hidden: p < 0.5};
    }
    case 'slide':
    case 'slide-up': {
      // both pictures travel together, one continuous move, with a touch of motion blur at full speed
      const e = Easing.bezier(0.76, 0, 0.24, 1)(p);
      const v = type === 'slide-up';
      const off = role === 'out' ? -e * 100 : (1 - e) * 100;
      return {transform: v ? `translateY(${off}%)` : `translateX(${off}%)`, blur: v ? [0, 26 * bell] : [26 * bell, 0]};
    }
    case 'panel': {
      // the next shot slides in as an inset card over the current one, then opens to full frame
      if (role === 'out') return {filter: `brightness(${1 - 0.45 * clamp01(p * 1.6)})`, transform: `scale(${1 - 0.05 * inOut(p)})`};
      const x = (1 - out(a)) * 115;
      const sc = 0.62 + 0.38 * inOut(b);
      return {transform: `translateX(${x}%) scale(${sc})`, radius: 56 * (1 - inOut(b))};
    }
    case 'light-leak':
      return role === 'in'
        ? {opacity: inOut(p), overlay: <AbsoluteFill style={{mixBlendMode: 'screen', opacity: bell * 0.9, background: `radial-gradient(70% 60% at ${20 + p * 60}% 40%, rgba(255,170,80,0.95), rgba(255,60,90,0.45) 45%, transparent 75%)`}} />}
        : {filter: `brightness(${1 + bell * 0.5})`};
    default:
      return {};
  }
}

// ---------- frame treatments (clip.fx) ----------
type ClipFx = {type: 'impact' | 'aura' | 'blank'; at: number; frames: number; style?: string; color?: string; lines?: boolean; shake?: number; strength?: number; rays?: boolean; dim?: number; fill?: string; bg?: string; outline?: boolean};
type FxLook = {filter?: string; transform?: string; overlay?: React.ReactNode; underlay?: React.ReactNode; defs?: React.ReactNode};

// Speed lines for impact frames: thin wedges converging on a point, re-drawn every frame so they crackle.
const SpeedLines: React.FC<{seed: string; color: string; cx?: number; cy?: number}> = ({seed, color, cx = 50, cy = 46}) => {
  const n = 64;
  const poly: string[] = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (random(`${seed}a${i}`) - 0.5) * 0.09;
    const w = 0.004 + random(`${seed}w${i}`) * 0.016;
    const r = 26 + random(`${seed}r${i}`) * 22;
    const R = 160;
    const pt = (ang: number, rad: number) => `${(cx + Math.cos(ang) * rad).toFixed(2)},${(cy + Math.sin(ang) * rad).toFixed(2)}`;
    if (random(`${seed}k${i}`) > 0.18) poly.push(`${pt(a - w, R)} ${pt(a + w, R)} ${pt(a, r)}`);
  }
  return (
    <AbsoluteFill>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" style={{width: '100%', height: '100%'}}>
        {poly.map((pts, i) => <polygon key={i} points={pts} fill={color} />)}
      </svg>
    </AbsoluteFill>
  );
};

function fxLook(c: Clip, f: ClipFx, local: number, accent: string, height: number): FxLook {
  const k = local - f.at;
  const p = k / Math.max(1, f.frames);
  if (f.type === 'impact') {
    const invert = f.style === 'invert' && k % 2 === 0;
    const filter = `grayscale(1) contrast(4) brightness(1.1)${invert ? ' invert(1)' : ''}`;
    const sh = (f.shake ?? 0.5) * 24;
    const jx = (random(`${c.id}sx${local}`) * 2 - 1) * sh, jy = (random(`${c.id}sy${local}`) * 2 - 1) * sh * 0.6;
    const transform = `translate(${jx}px, ${jy}px) scale(${1 + 0.06 * (1 - p)})`;
    // a cut-out on top of its footage only takes the look; the lines and flash come from the footage below it
    if (c.alpha) return {filter, transform};
    return {
      filter, transform,
      overlay: (
        <>
          {f.style === 'tint' && <AbsoluteFill style={{background: f.color ?? accent, mixBlendMode: 'multiply'}} />}
          {f.lines !== false && <SpeedLines seed={`${c.id}${local}`} color={invert ? '#fff' : '#000'} />}
          {k === 0 && <AbsoluteFill style={{background: '#fff', opacity: 0.85}} />}
        </>
      ),
    };
  }
  const ramp = clamp01(Math.min((k + 1) / 6, (f.frames - k) / 6));
  if (f.type === 'aura') {
    const s = (f.strength ?? 0.7) * ramp * (1 + 0.15 * noise(`${c.id}au`, local / 9));
    const color = f.color ?? accent;
    const r = height * 0.01 * s;
    // a hot rim close to the edge, then two wider falloffs
    const filter = `drop-shadow(0 0 ${r * 0.5}px #ffffff) drop-shadow(0 0 ${r * 0.8}px ${color}) drop-shadow(0 0 ${r * 0.8}px ${color}) drop-shadow(0 0 ${r * 3}px ${color}) drop-shadow(0 0 ${r * 8}px ${color})`;
    return {
      filter,
      underlay: (
        <>
          <AbsoluteFill style={{background: '#000', opacity: (f.dim ?? 0.35) * ramp}} />
          {f.rays && (
            <AbsoluteFill style={{mixBlendMode: 'screen', opacity: 0.8 * ramp, background: `repeating-conic-gradient(from ${local * 0.6}deg at 50% 42%, ${color}cc 0deg 4deg, transparent 4deg 15deg)`, maskImage: 'radial-gradient(60% 55% at 50% 42%, #000 20%, transparent 75%)', WebkitMaskImage: 'radial-gradient(60% 55% at 50% 42%, #000 20%, transparent 75%)'}} />
          )}
        </>
      ),
    };
  }
  // blank: the subject as one flat colour on a plain background
  const id = `blank-${c.id}`;
  return {
    filter: `url(#${id})${f.outline ? ` drop-shadow(0 0 3px ${f.fill === '#000000' || !f.fill ? '#fff' : '#000'})` : ''}`,
    defs: (
      <svg style={{position: 'absolute', width: 0, height: 0}}>
        <filter id={id} colorInterpolationFilters="sRGB"><feFlood floodColor={f.fill ?? '#ffffff'} /><feComposite in2="SourceAlpha" operator="in" /></filter>
      </svg>
    ),
    underlay: <AbsoluteFill style={{background: f.bg ?? '#000000'}} />,
  };
}

// mark: the clip's own on-screen box for the editor's select-and-drag (not on transition pre/post rolls)
const Visual: React.FC<{c: Clip; from: number; tin?: Fx; tout?: Fx; mark?: boolean; children: React.ReactNode}> = ({c, from, tin, tout, mark, children}) => {
  const f = useCurrentFrame();
  const abs = from + f;
  const look = useContext(LookContext);
  const theme = useContext(ThemeContext);
  const {height} = useVideoConfig();
  const local = abs - c.start; // frames since this clip's own start (negative in a pre-roll, past duration in a post-roll)
  // legacy fades (fadeIn/fadeOut with transition kind) still work on their own
  const tIn = c.fadeIn ? interpolate(local, [0, c.fadeIn], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}) : 1;
  const tOut = c.fadeOut ? interpolate(local, [c.duration - c.fadeOut, c.duration], [0, 1], {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'}) : 0;
  const kind = c.transition ?? 'fade';
  const fade = kind === 'fade' || kind === 'zoom' ? tIn * (1 - tOut) : 1;
  const slide = kind === 'slide' ? (1 - tIn) * 100 - tOut * 100 : 0;
  const zoom = kind === 'zoom' ? 1 + 0.15 * (1 - tIn) - 0.15 * tOut : 1;
  const wipe = kind === 'wipe' ? `inset(0 ${(1 - tIn) * 100}% 0 ${tOut * 100}%)` : undefined;

  // camera move over the clip's life
  const u = local / Math.max(1, c.duration);
  const a = c.motionAmount ?? (c.motion === 'punch' ? 0.12 : c.motion === 'handheld' ? 0.04 : 0.08);
  let move = '';
  if (c.motion === 'push-in') move = `scale(${1 + a * u})`;
  else if (c.motion === 'pull-out') move = `scale(${1 + a * (1 - u)})`;
  else if (c.motion === 'drift-left') move = `scale(${1 + a}) translateX(${(0.5 - u) * a * 100}%)`;
  else if (c.motion === 'drift-right') move = `scale(${1 + a}) translateX(${(u - 0.5) * a * 100}%)`;
  else if (c.motion === 'handheld') move = `scale(${1 + a * 1.5}) translate(${noise(`hx${c.id}`, local / 14) * a * 60}%, ${noise(`hy${c.id}`, local / 17) * a * 40}%) rotate(${noise(`hr${c.id}`, local / 21) * a * 20}deg)`;
  else if (c.motion === 'punch') move = `scale(${1 + a})`;

  // centred transitions with the neighbour clip
  let fx: Style = {};
  const win = (t: Fx) => (abs - (t.cut - Math.floor(t.frames / 2))) / t.frames;
  if (tin) {
    const p = win(tin);
    if (p >= 0 && p < 1) fx = transitionStyle(tin.type, 'in', p, c.id, abs);
  }
  if (tout) {
    const p = win(tout);
    if (p >= 0 && p < 1) fx = transitionStyle(tout.type, 'out', p, c.id, abs);
  }
  if (fx.hidden) return null;
  // frame treatments active on this frame (only inside the clip's own frames, not on transition rolls)
  const active = (c.fx as ClipFx[] | undefined)?.find((f) => local >= f.at && local < f.at + f.frames);
  const tr = active ? fxLook(c, active, local, theme.accent ?? '#FFD400', height) : {};
  const graded = c.type === 'video' || c.type === 'image' ? gradeFilter(look) : '';
  const blurId = fx.blur && (fx.blur[0] > 0.5 || fx.blur[1] > 0.5) ? `db-${c.id}-${abs}` : null;
  const filter = [graded, fx.filter, tr.filter, blurId && `url(#${blurId})`].filter(Boolean).join(' ') || undefined;
  return (
    <AbsoluteFill data-clip-box={mark && c.type !== 'text' && c.type !== 'captions' ? c.id : undefined} style={{opacity: (c.opacity ?? 1) * fade * (fx.opacity ?? 1), clipPath: wipe, overflow: 'hidden', borderRadius: fx.radius || undefined, boxShadow: fx.radius ? '0 30px 80px rgba(0,0,0,.55)' : undefined, transform: `${fx.transform ?? ''} translate(calc(${slide}% + ${c.x ?? 0}px), ${c.y ?? 0}px) scale(${(c.scale ?? 1) * zoom})`}}>
      {blurId && (
        <svg style={{position: 'absolute', width: 0, height: 0}}>
          <filter id={blurId} x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation={`${fx.blur![0]} ${fx.blur![1]}`} edgeMode="duplicate" /></filter>
        </svg>
      )}
      {tr.defs}
      {tr.underlay}
      <AbsoluteFill style={{transform: [move, tr.transform].filter(Boolean).join(' ') || undefined, filter}}>{children}</AbsoluteFill>
      {fx.overlay}
      {tr.overlay}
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

const TextClip: React.FC<{c: Clip; mark?: boolean}> = ({c, mark}) => (
  <AbsoluteFill style={{alignItems: 'center', justifyContent: c.align === 'top' ? 'flex-start' : c.align === 'center' ? 'center' : 'flex-end', padding: '6% 8%'}}>
    {c.textFx ? (
      <div data-clip-box={mark ? c.id : undefined} style={{textAlign: 'center'}}>
        <Text3D text={c.text ?? ''} size={c.fontSize ?? 140} face={String(c.textFx).replace(/^3d-/, '') as any} family={c.font || 'display'} out={c.duration - 8} />
      </div>
    ) : (
    <div data-clip-box={mark ? c.id : undefined} style={{fontFamily: `${font(c.font || 'Inter')}, system-ui, sans-serif`, fontSize: c.fontSize ?? 64, fontWeight: c.fontWeight ?? 700, color: c.color ?? '#fff', background: c.background ?? 'transparent', padding: c.background ? '0.2em 0.5em' : 0, borderRadius: 12, textAlign: 'center', lineHeight: 1.2, textShadow: c.background ? 'none' : '0 2px 12px rgba(0,0,0,.6)', whiteSpace: 'pre-wrap'}}>
      {c.text}
    </div>
    )}
  </AbsoluteFill>
);

// gain over the clip from volume keyframes [[frame, gain], ...] (frames from the clip start)
const gainAt = (c: Clip, f: number) => {
  const k = c.volumeKeys as [number, number][] | undefined;
  if (!k?.length) return 1;
  if (k.length === 1) return k[0][1];
  return interpolate(f, k.map((x) => x[0]), k.map((x) => x[1]), {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'});
};

// roll: 'pre' = the incoming clip shown early during a transition, 'post' = the outgoing one kept on after its cut (both silent)
const ClipView: React.FC<{c: Clip; muted: boolean; from: number; tin?: Fx; tout?: Fx; roll?: 'pre' | 'post'; rollFrames?: number}> = ({c, muted, from, tin, tout, roll, rollFrames = 0}) => {
  const ramp = (f: number) => Math.min(c.fadeIn ? f / c.fadeIn : 1, c.fadeOut ? (c.duration - f) / c.fadeOut : 1, 1);
  const volume = muted || roll ? 0 : (f: number) => (c.volume ?? 1) * Math.max(0, ramp(f)) * gainAt(c, f);
  const speed = c.speed ?? 1;
  if (c.type === 'audio') return <Audio src={staticFile(c.src)} trimBefore={c.trimBefore || undefined} volume={volume} playbackRate={speed} />;
  const media = (trimBefore: number) => c.type === 'video'
    ? <OffthreadVideo src={staticFile(c.src)} trimBefore={trimBefore || undefined} volume={volume} muted={!!roll || !!c.alpha} playbackRate={speed} transparent={!!c.alpha} style={{width: '100%', height: '100%', objectFit: c.fit ?? 'contain'}} />
    : <Img src={staticFile(c.src)} style={{width: '100%', height: '100%', objectFit: c.fit ?? 'contain'}} />;
  let inner: React.ReactNode = null;
  if (c.type === 'video') {
    const t0 = c.trimBefore ?? 0;
    if (roll === 'pre') {
      const t = t0 - rollFrames * speed;
      inner = t >= 0 ? media(t) : <Freeze frame={0}>{media(t0)}</Freeze>;
    } else if (roll === 'post') {
      const t = t0 + c.duration * speed;
      inner = !c.sourceDuration || t + rollFrames * speed <= c.sourceDuration ? media(t) : <Freeze frame={Math.max(0, c.duration - 1)}>{media(t0)}</Freeze>;
    } else inner = media(t0);
  } else if (c.type === 'image') inner = media(0);
  else if (c.type === 'scene') inner = roll ? <Freeze frame={roll === 'pre' ? 0 : Math.max(0, c.duration - 1)}><SceneClip c={c} /></Freeze> : <SceneClip c={c} />;
  else if (c.type === 'text') inner = <TextClip c={c} mark={!roll} />;
  else if (c.type === 'captions') inner = <Captions words={c.words ?? []} captionStyle={c.captionStyle} highlight={c.highlight} y={c.captionY} scale={c.captionScale} color={c.captionColor} accent={c.captionAccent} bg={c.captionBg} stroke={c.captionStroke} family={c.captionFont} boxId={roll ? undefined : c.id} />;
  return <Visual c={c} from={from} tin={tin} tout={tout} mark={!roll}>{inner}</Visual>;
};

const TrackView: React.FC<{t: Track; clips: Clip[]}> = ({t, clips}) => {
  const sorted = [...clips].sort((a, b) => a.start - b.start);
  const prevOf = (c: Clip) => sorted.find((x) => x.id !== c.id && x.start + x.duration === c.start);
  const fxIn = (c: Clip): Fx | undefined => (t.kind === 'video' && c.transitionIn && c.type !== 'captions' && prevOf(c) ? {type: c.transitionIn.type, frames: c.transitionIn.frames, cut: c.start} : undefined);
  return (
    <AbsoluteFill>
      {sorted.map((c) => {
        const tin = fxIn(c);
        const next = sorted.find((x) => x.start === c.start + c.duration && x.id !== c.id);
        const tout = next ? fxIn(next) : undefined;
        const pre = tin ? Math.floor(tin.frames / 2) : 0;
        const post = tout ? tout.frames - Math.floor(tout.frames / 2) : 0;
        const layout = t.kind === 'audio' ? 'none' : 'absolute-fill';
        return (
          <React.Fragment key={c.id}>
            {tout && post > 0 && (
              <Sequence from={c.start + c.duration} durationInFrames={post} layout="absolute-fill" premountFor={30}>
                <ClipView c={c} muted={!!t.muted} from={c.start + c.duration} tout={tout} roll="post" rollFrames={post} />
              </Sequence>
            )}
            {tin && pre > 0 && (
              <Sequence from={c.start - pre} durationInFrames={pre} layout="absolute-fill" premountFor={30}>
                <ClipView c={c} muted={!!t.muted} from={c.start - pre} tin={tin} roll="pre" rollFrames={pre} />
              </Sequence>
            )}
            <Sequence from={c.start} durationInFrames={c.duration} layout={layout} premountFor={t.kind === 'video' ? 30 : undefined}>
              <ClipView c={c} muted={!!t.muted} from={c.start} tin={tin} tout={tout} />
            </Sequence>
          </React.Fragment>
        );
      })}
    </AbsoluteFill>
  );
};

export const Timeline: React.FC<{project: Project}> = ({project}) => {
  // tracks are listed top layer first, so paint them in reverse
  const order = [...project.tracks].reverse();
  const look = project.look;
  return (
    <ThemeContext.Provider value={project.theme ?? {}}>
      <LookContext.Provider value={look}>
        <AbsoluteFill style={{background: '#000'}}>
          {order.filter((t) => !t.hidden).map((t) => <TrackView key={t.id} t={t} clips={project.clips.filter((c) => c.track === t.id)} />)}
          {!!look?.vignette && <Vignette strength={look.vignette * 0.75} />}
          {!!look?.grain && <Grain opacity={look.grain * 0.14} />}
        </AbsoluteFill>
      </LookContext.Provider>
    </ThemeContext.Provider>
  );
};
