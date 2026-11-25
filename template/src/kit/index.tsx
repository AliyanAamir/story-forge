// Storyforge motion kit: the building blocks every scene is made from.
// Everything is a pure function of the frame (no CSS animation, no timers, no Math.random).
// Import in a scene with: import {KineticText, GlassCard, useTheme, ...} from '../src/kit';
import React, {createContext, useContext} from 'react';
import {AbsoluteFill, continueRender, delayRender, Easing, interpolate, random, spring, useCurrentFrame, useVideoConfig} from 'remotion';
import {font, FONTS} from './fonts';
import {ICONS} from './icons';

export {FONTS, ICONS};
export {Captions} from './captions';

// ---------- theme ----------
export type Theme = {accent: string; accent2: string; bg: string; surface: string; text: string; muted: string; font: string; body: string};
// neutral default (set_theme replaces it per video): off-black, warm white, signal yellow; condensed display + grotesk body
export const DEFAULT_THEME: Theme = {accent: '#FFD400', accent2: '#FF4D2E', bg: '#111111', surface: '#1C1C1C', text: '#F4F1EA', muted: '#A39F96', font: 'Anton', body: 'Bricolage Grotesque'};
export const ThemeContext = createContext<Partial<Theme>>({});
// theme colours plus loaded font families: display (headlines) and sans (body)
export const useTheme = () => {
  const t = {...DEFAULT_THEME, ...useContext(ThemeContext)};
  return {...t, display: font(t.font), sans: font(t.body), mono: font('JetBrains Mono')};
};

// ---------- motion ----------
const clamp = {extrapolateLeft: 'clamp', extrapolateRight: 'clamp'} as const;
export const ease = {
  out: Easing.bezier(0.16, 1, 0.3, 1), // expo-out: fast arrival, long settle (the default for UI motion)
  inOut: Easing.bezier(0.65, 0, 0.35, 1),
  in: Easing.bezier(0.7, 0, 0.84, 0),
  back: Easing.bezier(0.34, 1.56, 0.64, 1), // slight overshoot
  soft: Easing.bezier(0.25, 0.1, 0.25, 1),
};
// 0 -> 1 between frame `at` and `at + dur`
export const tween = (frame: number, at: number, dur: number, e: (t: number) => number = ease.out) => interpolate(frame, [at, at + Math.max(1, dur)], [0, 1], {...clamp, easing: e});
export const useTween = (at = 0, dur = 18, e: (t: number) => number = ease.out) => tween(useCurrentFrame(), at, dur, e);
// physical spring that settles; bouncy=true overshoots
export const useSpring = (at = 0, {bouncy = false, dur}: {bouncy?: boolean; dur?: number} = {}) => {
  const frame = useCurrentFrame();
  const {fps} = useVideoConfig();
  return spring({frame: frame - at, fps, config: bouncy ? {damping: 12, stiffness: 180, mass: 0.6} : {damping: 200, stiffness: 120}, durationInFrames: dur});
};
// enter progress (0->1) and exit progress (0->1) for an element living from `at` to `out`
export const useLife = (at = 0, out?: number, dur = 18, outDur = 12) => {
  const f = useCurrentFrame();
  return {enter: tween(f, at, dur), exit: out === undefined ? 0 : tween(f, out, outDur, ease.in)};
};
// smooth deterministic noise in [-1, 1] for organic motion
export const noise = (seed: string, t: number) => {
  const i = Math.floor(t);
  const a = random(`${seed}${i}`) * 2 - 1;
  const b = random(`${seed}${i + 1}`) * 2 - 1;
  const u = t - i;
  return a + (b - a) * (u * u * (3 - 2 * u));
};

export type Preset = 'rise' | 'blur' | 'mask' | 'scale' | 'pop' | 'left' | 'right' | 'down' | 'fade';
// style for an element at enter progress t (0 hidden -> 1 settled)
export const presetStyle = (preset: Preset, t: number): React.CSSProperties => {
  const o = Math.min(1, t * 1.4);
  switch (preset) {
    case 'rise': return {opacity: o, transform: `translateY(${(1 - t) * 48}px)`, filter: `blur(${(1 - t) * 10}px)`};
    case 'down': return {opacity: o, transform: `translateY(${-(1 - t) * 48}px)`, filter: `blur(${(1 - t) * 10}px)`};
    case 'blur': return {opacity: o, transform: `scale(${1.08 - 0.08 * t})`, filter: `blur(${(1 - t) * 24}px)`};
    case 'scale': return {opacity: o, transform: `scale(${0.82 + 0.18 * t})`};
    case 'pop': return {opacity: o, transform: `scale(${t})`};
    case 'left': return {opacity: o, transform: `translateX(${-(1 - t) * 80}px)`, filter: `blur(${(1 - t) * 8}px)`};
    case 'right': return {opacity: o, transform: `translateX(${(1 - t) * 80}px)`, filter: `blur(${(1 - t) * 8}px)`};
    case 'mask': return {transform: `translateY(${(1 - t) * 110}%)`};
    default: return {opacity: t};
  }
};

// Animate any children in (and optionally out). preset 'mask' slides up from behind a clip edge.
export const Reveal: React.FC<{at?: number; out?: number; dur?: number; preset?: Preset; bouncy?: boolean; style?: React.CSSProperties; children: React.ReactNode}> = ({at = 0, out, dur = 20, preset = 'rise', bouncy, style, children}) => {
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  const enter = bouncy || preset === 'pop' ? spring({frame: f - at, fps, config: {damping: 11, stiffness: 170, mass: 0.6}}) : tween(f, at, dur);
  const exit = out === undefined ? 0 : tween(f, out, 12, ease.in);
  const s = presetStyle(preset, enter);
  const body = <div style={{...s, opacity: (s.opacity ?? 1) as number * (1 - exit), ...(exit > 0 && {filter: `blur(${exit * 12}px)`}), willChange: 'transform', ...style}}>{children}</div>;
  return preset === 'mask' ? <div style={{overflow: 'hidden', display: 'inline-block', paddingBottom: '0.08em'}}>{body}</div> : body;
};

// ---------- type ----------
type KineticProps = {
  text: string; at?: number; out?: number; by?: 'word' | 'char' | 'line'; preset?: Preset; stagger?: number; dur?: number;
  size?: number; weight?: number; color?: string; accent?: string[]; accentColor?: string; align?: 'left' | 'center' | 'right';
  lineHeight?: number; tracking?: number; uppercase?: boolean; maxWidth?: number | string; family?: 'display' | 'sans' | 'mono'; style?: React.CSSProperties;
};
// Headline type that animates per word, character or line. Words in `accent` take the accent colour.
export const KineticText: React.FC<KineticProps> = ({text, at = 0, out, by = 'word', preset = 'mask', stagger, dur = 22, size = 96, weight = 800, color, accent = [], accentColor, align = 'center', lineHeight = 1.02, tracking = -0.035, uppercase, maxWidth, family = 'display', style}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  const marks = new Set(accent.map((w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')));
  const lines = text.split('\n');
  const step = stagger ?? (by === 'char' ? 1.2 : by === 'line' ? 8 : 3.5);
  const exit = out === undefined ? 0 : tween(f, out, 12, ease.in);
  let n = 0;
  const unit = (s: string, key: string, isAccent: boolean) => {
    const i = n++;
    const p = preset === 'pop' ? spring({frame: f - at - i * step, fps, config: {damping: 11, stiffness: 170, mass: 0.6}}) : tween(f, at + i * step, dur);
    const st = presetStyle(preset, p);
    const inner = <span style={{display: 'inline-block', whiteSpace: 'pre', ...st, color: isAccent ? accentColor ?? t.accent : undefined}}>{s}</span>;
    return preset === 'mask' ? <span key={key} style={{display: 'inline-block', overflow: 'hidden', verticalAlign: 'top', paddingBottom: '0.1em', marginBottom: '-0.1em'}}>{inner}</span> : <React.Fragment key={key}>{inner}</React.Fragment>;
  };
  return (
    <div style={{fontFamily: t[family], fontSize: size, fontWeight: weight, color: color ?? t.text, lineHeight, letterSpacing: `${tracking}em`, textAlign: align, textTransform: uppercase ? 'uppercase' : undefined, maxWidth, opacity: 1 - exit, filter: exit ? `blur(${exit * 14}px)` : undefined, fontFeatureSettings: '"ss01", "cv11"', ...style}}>
      {lines.map((line, li) => (
        <div key={li}>
          {by === 'line' ? unit(line, `l${li}`, false) : line.split(/(\s+)/).map((w, wi) => {
            if (/^\s+$/.test(w)) return <span key={`s${li}-${wi}`} style={{whiteSpace: 'pre'}}>{w}</span>;
            const isAccent = marks.has(w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
            return by === 'char' ? <span key={`w${li}-${wi}`} style={{display: 'inline-block', whiteSpace: 'nowrap'}}>{[...w].map((c, ci) => unit(c, `c${li}-${wi}-${ci}`, isAccent))}</span> : unit(w, `w${li}-${wi}`, isAccent);
          })}
        </div>
      ))}
    </div>
  );
};

// A marker stroke that swipes in behind a word or phrase.
export const Highlight: React.FC<{at?: number; dur?: number; color?: string; height?: string; children: React.ReactNode}> = ({at = 0, dur = 14, color, height = '0.42em', children}) => {
  const t = useTheme();
  const p = useTween(at, dur, ease.inOut);
  return (
    <span style={{position: 'relative', display: 'inline-block', whiteSpace: 'pre'}}>
      <span style={{position: 'absolute', left: '-0.08em', right: '-0.08em', bottom: '0.06em', height, background: color ?? t.accent, opacity: 0.85, transform: `scaleX(${p}) skewX(-8deg)`, transformOrigin: 'left center', borderRadius: '0.12em', zIndex: 0}} />
      <span style={{position: 'relative', zIndex: 1}}>{children}</span>
    </span>
  );
};

// Number that rolls from `from` to `to`.
export const Counter: React.FC<{from?: number; to: number; at?: number; dur?: number; decimals?: number; prefix?: string; suffix?: string; size?: number; color?: string; weight?: number}> = ({from = 0, to, at = 0, dur = 36, decimals = 0, prefix = '', suffix = '', size = 140, color, weight = 800}) => {
  const t = useTheme();
  const p = useTween(at, dur, ease.out);
  const v = from + (to - from) * p;
  return <span style={{fontFamily: t.display, fontSize: size, fontWeight: weight, color: color ?? t.text, fontVariantNumeric: 'tabular-nums', letterSpacing: '-0.04em'}}>{prefix}{v.toLocaleString('en-US', {minimumFractionDigits: decimals, maximumFractionDigits: decimals})}{suffix}</span>;
};

// Letters typed on, with a blinking caret (blink is frame-based).
export const TypeOn: React.FC<{text: string; at?: number; cps?: number; size?: number; color?: string; family?: 'display' | 'sans' | 'mono'; caret?: boolean}> = ({text, at = 0, cps = 28, size = 48, color, family = 'mono', caret = true}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  const n = Math.max(0, Math.floor(((f - at) / fps) * cps));
  const done = n >= text.length;
  return <span style={{fontFamily: t[family], fontSize: size, color: color ?? t.text, whiteSpace: 'pre-wrap'}}>{text.slice(0, n)}{caret && (!done || Math.floor(f / 15) % 2 === 0) && <span style={{color: t.accent}}>▍</span>}</span>;
};

// ---------- surfaces ----------
// Frosted glass panel with a lit edge and soft depth. Works over footage (blurs what is behind it).
export const GlassCard: React.FC<{at?: number; out?: number; preset?: Preset; width?: number | string; height?: number | string; padding?: number; radius?: number; tint?: string; light?: boolean; glow?: boolean; sweep?: boolean; style?: React.CSSProperties; children?: React.ReactNode}> = ({at = 0, out, preset = 'rise', width, height, padding = 44, radius = 40, tint, light, glow, sweep = true, style, children}) => {
  const t = useTheme();
  return (
    <Reveal at={at} out={out} preset={preset} dur={22}>
      <div style={{position: 'relative', width, height, padding, borderRadius: radius, overflow: 'hidden',
        // dark glass by default: text stays legible over any footage; light=true for a bright frosted card
        background: light ? `linear-gradient(145deg, ${tint ?? 'rgba(255,255,255,0.16)'}, rgba(255,255,255,0.05) 60%)` : `linear-gradient(145deg, ${tint ?? 'rgba(22,24,32,0.72)'}, rgba(10,11,16,0.58) 70%)`,
        backdropFilter: 'blur(28px) saturate(150%)', WebkitBackdropFilter: 'blur(28px) saturate(150%)',
        border: `1px solid ${light ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.12)'}`,
        boxShadow: `0 40px 100px rgba(0,0,0,0.45), 0 8px 24px rgba(0,0,0,0.25), inset 0 1px 0 rgba(255,255,255,0.28)${glow ? `, 0 0 80px ${t.accent}55` : ''}`, ...style}}>
        {sweep && <LightSweep at={at + 10} />}
        <div style={{position: 'relative'}}>{children}</div>
      </div>
    </Reveal>
  );
};

// A diagonal sheen that passes once across its parent (parent needs position: relative + overflow hidden).
export const LightSweep: React.FC<{at?: number; dur?: number; opacity?: number}> = ({at = 0, dur = 30, opacity = 0.35}) => {
  const p = useTween(at, dur, ease.inOut);
  if (p <= 0 || p >= 1) return null;
  return <div style={{position: 'absolute', inset: 0, pointerEvents: 'none', background: `linear-gradient(105deg, transparent ${p * 160 - 50}%, rgba(255,255,255,${opacity}) ${p * 160 - 35}%, transparent ${p * 160 - 20}%)`, mixBlendMode: 'overlay'}} />;
};

// Full-frame animated backgrounds for cards that are not over footage.
export const Background: React.FC<{preset?: 'mesh' | 'aurora' | 'grid' | 'spotlight' | 'solid'; colors?: string[]; speed?: number}> = ({preset = 'mesh', colors, speed = 1}) => {
  const t = useTheme();
  const f = useCurrentFrame() * speed;
  const [c1, c2, c3] = colors ?? [t.accent, t.accent2, t.surface];
  if (preset === 'solid') return <AbsoluteFill style={{background: t.bg}} />;
  if (preset === 'grid') {
    const off = (f * 1.2) % 80;
    return (
      <AbsoluteFill style={{background: `radial-gradient(120% 60% at 50% 0%, ${c1}33, transparent 60%), ${t.bg}`, overflow: 'hidden'}}>
        <div style={{position: 'absolute', left: '-50%', right: '-50%', top: '40%', height: '120%', transform: 'perspective(900px) rotateX(62deg)', transformOrigin: 'top center',
          backgroundImage: `linear-gradient(${c1}55 1px, transparent 1px), linear-gradient(90deg, ${c1}55 1px, transparent 1px)`, backgroundSize: '80px 80px', backgroundPosition: `0 ${off}px`,
          maskImage: 'linear-gradient(to bottom, transparent, black 30%, black 60%, transparent)', WebkitMaskImage: 'linear-gradient(to bottom, transparent, black 30%, black 60%, transparent)'}} />
        <div style={{position: 'absolute', left: 0, right: 0, top: '38%', height: 2, background: `linear-gradient(90deg, transparent, ${c1}, transparent)`, boxShadow: `0 0 40px 8px ${c1}66`}} />
      </AbsoluteFill>
    );
  }
  if (preset === 'spotlight') return <AbsoluteFill style={{background: `radial-gradient(80% 55% at 50% ${18 + Math.sin(f / 60) * 3}%, ${c1}40, transparent 70%), radial-gradient(60% 40% at 50% 100%, ${c2}22, transparent 70%), ${t.bg}`}} />;
  const blob = (c: string, x: number, y: number, r: number, k: number) => (
    <div style={{position: 'absolute', left: `${x + Math.sin(f / (70 + k * 13)) * 12}%`, top: `${y + Math.cos(f / (90 + k * 11)) * 10}%`, width: `${r}%`, aspectRatio: '1', borderRadius: '50%', background: c, filter: `blur(${preset === 'aurora' ? 120 : 160}px)`, opacity: preset === 'aurora' ? 0.75 : 0.55, transform: 'translate(-50%, -50%)'}} />
  );
  return (
    <AbsoluteFill style={{background: t.bg, overflow: 'hidden'}}>
      {blob(c1, 25, 20, 90, 1)}
      {blob(c2, 80, 70, 80, 2)}
      {blob(c3, 50, 105, 100, 3)}
      <Grain opacity={0.06} />
    </AbsoluteFill>
  );
};

// Film grain that changes every frame.
export const Grain: React.FC<{opacity?: number}> = ({opacity = 0.07}) => {
  const f = useCurrentFrame();
  return (
    <AbsoluteFill style={{pointerEvents: 'none', opacity, mixBlendMode: 'overlay'}}>
      <svg width="100%" height="100%"><filter id={`g${f % 8}`}><feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="2" seed={f % 8} stitchTiles="stitch" /><feColorMatrix type="saturate" values="0" /></filter><rect width="100%" height="100%" filter={`url(#g${f % 8})`} /></svg>
    </AbsoluteFill>
  );
};

export const Vignette: React.FC<{strength?: number}> = ({strength = 0.5}) => <AbsoluteFill style={{pointerEvents: 'none', background: `radial-gradient(ellipse at center, transparent 45%, rgba(0,0,0,${strength}) 100%)`}} />;

// Soft glow around children (text, icons, shapes).
export const Glow: React.FC<{color?: string; size?: number; children: React.ReactNode}> = ({color, size = 28, children}) => {
  const t = useTheme();
  const c = color ?? t.accent;
  return <div style={{filter: `drop-shadow(0 0 ${size / 3}px ${c}) drop-shadow(0 0 ${size}px ${c}88)`}}>{children}</div>;
};

// Floating bokeh / dust, deterministic.
export const Particles: React.FC<{count?: number; color?: string; size?: [number, number]; speed?: number; blur?: number; opacity?: number}> = ({count = 40, color, size = [3, 10], speed = 1, blur = 2, opacity = 0.6}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const {width, height} = useVideoConfig();
  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      {Array.from({length: count}, (_, i) => {
        const r = (k: string) => random(`p${i}${k}`);
        const s = size[0] + r('s') * (size[1] - size[0]);
        const y = ((r('y') * height - f * speed * (0.4 + r('v'))) % height + height) % height;
        const x = r('x') * width + noise(`px${i}`, f / 40) * 30;
        return <div key={i} style={{position: 'absolute', left: x, top: y, width: s, height: s, borderRadius: '50%', background: color ?? t.text, opacity: opacity * (0.3 + r('o') * 0.7) * (0.6 + 0.4 * Math.sin(f / 20 + i)), filter: `blur(${blur * r('b')}px)`}} />;
      })}
    </AbsoluteFill>
  );
};

// ---------- drawing ----------
// An SVG path that draws itself. d in viewBox units.
export const DrawPath: React.FC<{d: string; at?: number; dur?: number; color?: string; width?: number; viewBox?: string; style?: React.CSSProperties; glow?: boolean; fill?: string}> = ({d, at = 0, dur = 24, color, width = 6, viewBox = '0 0 100 100', style, glow, fill = 'none'}) => {
  const t = useTheme();
  const p = useTween(at, dur, ease.inOut);
  return (
    <svg viewBox={viewBox} style={{overflow: 'visible', ...style}}>
      <path d={d} pathLength={1} fill={fill} stroke={color ?? t.accent} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1" strokeDashoffset={1 - p} style={glow ? {filter: `drop-shadow(0 0 8px ${color ?? t.accent})`} : undefined} />
    </svg>
  );
};

// A hand-drawn style arrow from one point to another (pixels in the frame), drawing on.
export const Arrow: React.FC<{from: [number, number]; to: [number, number]; bend?: number; at?: number; dur?: number; color?: string; width?: number}> = ({from, to, bend = 0.25, at = 0, dur = 20, color, width = 8}) => {
  const t = useTheme();
  const c = color ?? t.accent;
  const p = useTween(at, dur, ease.inOut);
  const head = useTween(at + dur - 4, 10, ease.back);
  const [x1, y1] = from;
  const [x2, y2] = to;
  const mx = (x1 + x2) / 2 - (y2 - y1) * bend;
  const my = (y1 + y2) / 2 + (x2 - x1) * bend;
  const ang = Math.atan2(y2 - my, x2 - mx);
  const L = 34;
  const a1 = [x2 - L * Math.cos(ang - 0.5), y2 - L * Math.sin(ang - 0.5)];
  const a2 = [x2 - L * Math.cos(ang + 0.5), y2 - L * Math.sin(ang + 0.5)];
  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      <svg width="100%" height="100%" style={{overflow: 'visible', filter: `drop-shadow(0 6px 18px rgba(0,0,0,.4))`}}>
        <path d={`M${x1},${y1} Q${mx},${my} ${x2},${y2}`} pathLength={1} fill="none" stroke={c} strokeWidth={width} strokeLinecap="round" strokeDasharray="1" strokeDashoffset={1 - p} />
        <path d={`M${a1[0]},${a1[1]} L${x2},${y2} L${a2[0]},${a2[1]}`} fill="none" stroke={c} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" opacity={head} />
      </svg>
    </AbsoluteFill>
  );
};

// Line icon from the kit's set (ICONS keys). draw=true strokes it on from `at`.
export const Icon: React.FC<{name: keyof typeof ICONS | string; size?: number; color?: string; stroke?: number; at?: number; dur?: number; draw?: boolean; style?: React.CSSProperties}> = ({name, size = 64, color, stroke = 1.75, at = 0, dur = 22, draw, style}) => {
  const t = useTheme();
  const p = useTween(at, dur, ease.inOut);
  const paths = (ICONS[name as keyof typeof ICONS] ?? ICONS.sparkles) as readonly string[];
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color ?? t.text} strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" style={style}>
      {paths.map((d, i) => <path key={i} d={d} pathLength={draw ? 1 : undefined} strokeDasharray={draw ? '1' : undefined} strokeDashoffset={draw ? 1 - p : undefined} />)}
    </svg>
  );
};

// ---------- data ----------
export const ProgressBar: React.FC<{value: number; at?: number; dur?: number; width?: number; height?: number; color?: string; label?: string; showValue?: boolean}> = ({value, at = 0, dur = 40, width = 760, height = 22, color, label, showValue = true}) => {
  const t = useTheme();
  const p = useTween(at, dur, ease.inOut) * value;
  return (
    <div style={{width, fontFamily: t.sans}}>
      {(label || showValue) && <div style={{display: 'flex', justifyContent: 'space-between', color: t.muted, fontSize: 30, marginBottom: 14, fontWeight: 500}}><span>{label}</span>{showValue && <span style={{color: t.text, fontVariantNumeric: 'tabular-nums'}}>{Math.round(p * 100)}%</span>}</div>}
      <div style={{height, borderRadius: height, background: 'rgba(255,255,255,0.1)', overflow: 'hidden', boxShadow: 'inset 0 1px 2px rgba(0,0,0,.4)'}}>
        <div style={{width: `${p * 100}%`, height: '100%', borderRadius: height, background: `linear-gradient(90deg, ${color ?? t.accent}, ${t.accent2})`, boxShadow: `0 0 24px ${color ?? t.accent}88`}} />
      </div>
    </div>
  );
};

export const BarChart: React.FC<{data: {label: string; value: number; color?: string}[]; at?: number; stagger?: number; width?: number; height?: number; max?: number; suffix?: string}> = ({data, at = 0, stagger = 6, width = 820, height = 520, max, suffix = ''}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const top = max ?? Math.max(...data.map((d) => d.value));
  const bw = width / data.length;
  return (
    <div style={{width, height, display: 'flex', alignItems: 'flex-end', gap: bw * 0.22, fontFamily: t.sans}}>
      {data.map((d, i) => {
        const p = tween(f, at + i * stagger, 30, ease.out);
        return (
          <div key={i} style={{flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12}}>
            <span style={{color: t.text, fontSize: 32, fontWeight: 700, opacity: p, fontVariantNumeric: 'tabular-nums'}}>{Math.round(d.value * p)}{suffix}</span>
            <div style={{width: '100%', height: (height - 110) * (d.value / top) * p, borderRadius: 14, background: `linear-gradient(180deg, ${d.color ?? t.accent}, ${d.color ?? t.accent}55)`, boxShadow: `0 0 30px ${d.color ?? t.accent}44`}} />
            <span style={{color: t.muted, fontSize: 26, fontWeight: 500}}>{d.label}</span>
          </div>
        );
      })}
    </div>
  );
};

// Rows that rise in one by one; each mark draws on.
export const Checklist: React.FC<{items: string[]; marks?: ('check' | 'x' | 'dot')[]; at?: number; step?: number; size?: number; width?: number}> = ({items, marks, at = 0, step = 12, size = 44, width = 820}) => {
  const t = useTheme();
  return (
    <div style={{display: 'flex', flexDirection: 'column', gap: size * 0.6, width}}>
      {items.map((it, i) => {
        const m = marks?.[i] ?? 'check';
        const c = m === 'x' ? '#FF5C6C' : m === 'dot' ? t.muted : t.accent;
        return (
          <Reveal key={i} at={at + i * step} preset="left">
            <div style={{display: 'flex', alignItems: 'center', gap: size * 0.5}}>
              <div style={{width: size * 1.35, height: size * 1.35, borderRadius: size * 0.4, background: `${c}22`, border: `1.5px solid ${c}66`, display: 'grid', placeItems: 'center', flexShrink: 0}}>
                <Icon name={m === 'x' ? 'x' : m === 'dot' ? 'dot' : 'check'} size={size * 0.85} color={c} stroke={2.6} draw at={at + i * step + 6} dur={14} />
              </div>
              <span style={{fontFamily: t.sans, fontSize: size, fontWeight: 600, color: t.text, letterSpacing: '-0.01em'}}>{it}</span>
            </div>
          </Reveal>
        );
      })}
    </div>
  );
};

// Small pill label.
export const Chip: React.FC<{at?: number; icon?: string; tone?: 'accent' | 'neutral' | 'danger' | 'success'; size?: number; preset?: Preset; children: React.ReactNode}> = ({at = 0, icon, tone = 'accent', size = 42, preset = 'pop', children}) => {
  const t = useTheme();
  const c = tone === 'danger' ? '#FF5C6C' : tone === 'success' ? '#3DDC97' : tone === 'neutral' ? t.text : t.accent;
  return (
    <Reveal at={at} preset={preset}>
      <div style={{display: 'inline-flex', alignItems: 'center', gap: size * 0.4, padding: `${size * 0.42}px ${size * 0.8}px`, borderRadius: 999, background: `linear-gradient(${c}26, ${c}26), rgba(12,13,18,0.7)`, border: `1.5px solid ${c}88`, color: t.text, fontFamily: t.sans, fontWeight: 650, fontSize: size, backdropFilter: 'blur(16px)', boxShadow: `0 10px 30px rgba(0,0,0,.3), 0 0 24px ${c}33`}}>
        {icon && <Icon name={icon} size={size * 1.1} color={c} stroke={2.2} />}
        {children}
      </div>
    </Reveal>
  );
};

// Big number with a label underneath.
export const Stat: React.FC<{value: number; prefix?: string; suffix?: string; decimals?: number; label: string; at?: number; size?: number; color?: string}> = ({value, prefix, suffix, decimals, label, at = 0, size = 160, color}) => {
  const t = useTheme();
  return (
    <Reveal at={at} preset="rise">
      <div style={{display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6}}>
        <Counter to={value} prefix={prefix} suffix={suffix} decimals={decimals} at={at} size={size} color={color} />
        <span style={{fontFamily: t.sans, color: t.muted, fontSize: size * 0.2, fontWeight: 500, letterSpacing: '0.02em', textTransform: 'uppercase'}}>{label}</span>
      </div>
    </Reveal>
  );
};

// ---------- camera ----------
const CameraCtx = createContext({x: 0, y: 0});
// Moves everything inside like a camera: slow push, drift, handheld shake. Layers inside move with depth (parallax).
export const Camera: React.FC<{push?: number; drift?: [number, number]; shake?: number; rotate?: number; children: React.ReactNode}> = ({push = 0.06, drift = [0, 0], shake = 0, rotate = 0, children}) => {
  const f = useCurrentFrame();
  const {durationInFrames} = useVideoConfig();
  const p = f / Math.max(1, durationInFrames);
  const sx = shake ? noise('cx', f / 9) * shake * 14 : 0;
  const sy = shake ? noise('cy', f / 11) * shake * 10 : 0;
  const x = drift[0] * p + sx;
  const y = drift[1] * p + sy;
  return (
    <CameraCtx.Provider value={{x, y}}>
      <AbsoluteFill style={{transform: `translate(${x}px, ${y}px) scale(${1 + push * p}) rotate(${rotate * p + (shake ? noise('cr', f / 13) * shake * 0.4 : 0)}deg)`}}>{children}</AbsoluteFill>
    </CameraCtx.Provider>
  );
};
// depth 0 = background (moves least), 1 = foreground (moves most)
export const Layer: React.FC<{depth?: number; children: React.ReactNode}> = ({depth = 0.5, children}) => {
  const {x, y} = useContext(CameraCtx);
  return <AbsoluteFill style={{transform: `translate(${x * (depth - 0.5) * 1.5}px, ${y * (depth - 0.5) * 1.5}px)`}}>{children}</AbsoluteFill>;
};

// Safe area for the frame: keeps graphics clear of platform UI on vertical video.
export const useSafeArea = () => {
  const {width, height} = useVideoConfig();
  const vertical = height > width;
  return vertical ? {top: height * 0.12, bottom: height * 0.22, side: width * 0.07, width, height, vertical} : {top: height * 0.08, bottom: height * 0.1, side: width * 0.06, width, height, vertical};
};
// Positions children in the safe area. place: where in the frame.
export const Place: React.FC<{place?: 'top' | 'upper' | 'center' | 'lower' | 'bottom'; align?: 'left' | 'center' | 'right'; children: React.ReactNode; style?: React.CSSProperties}> = ({place = 'center', align = 'center', children, style}) => {
  const s = useSafeArea();
  const v = {top: 'flex-start', upper: 'flex-start', center: 'center', lower: 'flex-end', bottom: 'flex-end'}[place];
  return (
    <AbsoluteFill style={{paddingTop: s.top + (place === 'upper' ? s.height * 0.08 : 0), paddingBottom: s.bottom + (place === 'lower' ? s.height * 0.08 : 0), paddingLeft: s.side, paddingRight: s.side, display: 'flex', flexDirection: 'column', justifyContent: v, alignItems: align === 'left' ? 'flex-start' : align === 'right' ? 'flex-end' : 'center', ...style}}>
      {children}
    </AbsoluteFill>
  );
};

// ---------- ready-made compositions ----------
// Impact word stamped onto the frame: slams in, settles, slight shake.
export const Stamp: React.FC<{text: string; at?: number; out?: number; color?: string; rotate?: number; size?: number}> = ({text, at = 0, out, color, rotate = -6, size = 150}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  const s = spring({frame: f - at, fps, config: {damping: 14, stiffness: 260, mass: 0.7}});
  const hit = f - at;
  const shake = hit > 2 && hit < 12 ? noise('st', f / 1.5) * (12 - hit) * 1.4 : 0;
  const exit = out === undefined ? 0 : tween(f, out, 10, ease.in);
  const c = color ?? t.accent;
  if (f < at) return null;
  return (
    <div style={{transform: `translate(${shake}px, ${shake * 0.6}px) rotate(${rotate}deg) scale(${2.4 - 1.4 * s - exit * 0.2})`, opacity: Math.min(1, s * 2) * (1 - exit), filter: `blur(${(1 - s) * 6 + exit * 10}px)`}}>
      <div style={{fontFamily: t.display, fontWeight: 900, fontSize: size, color: c, letterSpacing: '-0.02em', textTransform: 'uppercase', padding: '0.06em 0.28em', border: `${size * 0.06}px solid ${c}`, borderRadius: size * 0.12, textShadow: `0 0 40px ${c}66`, boxShadow: `0 0 60px ${c}33, inset 0 0 30px ${c}22`, background: 'rgba(0,0,0,0.35)', backdropFilter: 'blur(8px)'}}>{text}</div>
    </div>
  );
};

// Name / topic strap: accent bar wipes in, title and subtitle mask up.
export const LowerThird: React.FC<{title: string; sub?: string; at?: number; out?: number; place?: 'lower' | 'upper'}> = ({title, sub, at = 0, out, place = 'lower'}) => {
  const t = useTheme();
  const bar = useTween(at, 16, ease.inOut);
  const exit = useTween(out ?? 1e9, 12, ease.in);
  return (
    <Place place={place} align="left">
      <div style={{display: 'flex', gap: 24, alignItems: 'stretch', opacity: 1 - exit, transform: `translateX(${-exit * 40}px)`}}>
        <div style={{width: 10, borderRadius: 10, background: `linear-gradient(${t.accent}, ${t.accent2})`, transform: `scaleY(${bar})`, transformOrigin: 'top', boxShadow: `0 0 30px ${t.accent}`}} />
        <div>
          <KineticText text={title} at={at + 6} size={76} align="left" preset="mask" />
          {sub && <KineticText text={sub} at={at + 14} size={38} weight={500} family="sans" color={t.muted} align="left" preset="mask" tracking={0} />}
        </div>
      </div>
    </Place>
  );
};

// Two options side by side with a VS badge.
export const SplitCompare: React.FC<{left: {title: string; sub?: string; icon?: string}; right: {title: string; sub?: string; icon?: string}; at?: number; out?: number; winner?: 'left' | 'right'; place?: 'top' | 'upper' | 'center' | 'lower'}> = ({left, right, at = 0, out, winner, place = 'top'}) => {
  const t = useTheme();
  const s = useSafeArea();
  const w = (s.width - s.side * 2 - 32) / 2;
  const card = (c: typeof left, side: 'left' | 'right', delay: number) => (
    <GlassCard at={at + delay} out={out} preset={side} width={w} padding={36} glow={winner === side} tint={winner === side ? `${t.accent}40` : undefined}>
      <div style={{display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 18, textAlign: 'center'}}>
        {c.icon && <Icon name={c.icon} size={110} color={winner === side ? t.accent : t.text} draw at={at + delay + 8} />}
        <div style={{fontFamily: t.display, fontSize: 78, fontWeight: 800, color: t.text, letterSpacing: '-0.035em', lineHeight: 1}}>{c.title}</div>
        {c.sub && <div style={{fontFamily: t.sans, fontSize: 38, fontWeight: 500, color: t.muted, lineHeight: 1.25}}>{c.sub}</div>}
      </div>
    </GlassCard>
  );
  return (
    <Place place={place}>
      <div style={{position: 'relative', display: 'flex', gap: 40}}>
        {card(left, 'left', 0)}
        {card(right, 'right', 5)}
        <div style={{position: 'absolute', left: '50%', top: '50%', transform: 'translate(-50%, -50%)'}}>
          <Reveal at={at + 14} out={out} preset="pop"><div style={{width: 96, height: 96, borderRadius: '50%', background: t.accent, display: 'grid', placeItems: 'center', fontFamily: t.display, fontWeight: 900, fontSize: 38, color: '#fff', boxShadow: `0 0 0 8px ${t.bg}, 0 0 50px ${t.accent}`}}>VS</div></Reveal>
        </div>
      </div>
    </Place>
  );
};

// Kicker + headline + subline, centred. Pair with Background for a full-frame card.
export const TitleCard: React.FC<{kicker?: string; title: string; sub?: string; at?: number; out?: number; accent?: string[]; size?: number; place?: 'upper' | 'center' | 'lower'}> = ({kicker, title, sub, at = 0, out, accent, size = 120, place = 'center'}) => {
  const t = useTheme();
  return (
    <Place place={place}>
      {kicker && <Chip at={at} tone="accent" size={30}>{kicker}</Chip>}
      <div style={{height: 28}} />
      <KineticText text={title} at={at + 6} out={out} size={size} accent={accent} />
      {sub && <><div style={{height: 26}} /><KineticText text={sub} at={at + 18} out={out} size={size * 0.34} weight={500} family="sans" color={t.muted} tracking={0} lineHeight={1.3} preset="rise" /></>}
    </Place>
  );
};

// A pulsing dot at a point with a line to a card: points at something in the footage.
export const Callout: React.FC<{x: number; y: number; text: string; at?: number; out?: number; dx?: number; dy?: number}> = ({x, y, text, at = 0, out, dx = 160, dy = -160}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const pulse = (Math.sin((f - at) / 6) + 1) / 2;
  const line = useTween(at + 4, 14, ease.inOut);
  return (
    <AbsoluteFill style={{pointerEvents: 'none'}}>
      <Reveal at={at} out={out} preset="pop" style={{position: 'absolute', left: x - 14, top: y - 14}}>
        <div style={{width: 28, height: 28, borderRadius: '50%', background: t.accent, boxShadow: `0 0 0 ${8 + pulse * 10}px ${t.accent}33`}} />
      </Reveal>
      <svg width="100%" height="100%" style={{position: 'absolute', inset: 0}}><line x1={x} y1={y} x2={x + dx * line} y2={y + dy * line} stroke={t.accent} strokeWidth={4} strokeLinecap="round" /></svg>
      <div style={{position: 'absolute', left: x + dx, top: y + dy, transform: `translate(${dx < 0 ? '-100%' : '0'}, -50%)`}}>
        <GlassCard at={at + 14} out={out} preset="scale" padding={24} radius={22}><span style={{fontFamily: t.sans, fontSize: 34, fontWeight: 600, color: t.text, whiteSpace: 'nowrap'}}>{text}</span></GlassCard>
      </div>
    </AbsoluteFill>
  );
};

// ---------- hand-made finishes: the opposite of glossy template motion ----------

// A marker stroke drawn by hand around or under something: circle, underline, scribble, strike, check, cross.
// Wraps its children (the stroke sits on top) or stands alone when width/height are given.
// Slightly irregular on purpose: a real pen never closes a perfect circle.
export const Scribble: React.FC<{kind?: 'circle' | 'underline' | 'double' | 'scribble' | 'strike' | 'check' | 'cross' | 'box'; at?: number; dur?: number; color?: string; width?: number; seed?: string; pad?: number; children?: React.ReactNode; style?: React.CSSProperties}> = ({kind = 'circle', at = 0, dur = 14, color, width = 7, seed = 'sc', pad = 18, children, style}) => {
  const t = useTheme();
  const p = useTween(at, dur, ease.inOut);
  const j = (k: string, n = 1) => (random(`${seed}${k}`) * 2 - 1) * n;
  const paths: Record<string, string> = {
    circle: `M ${4 + j('a', 2)} ${46 + j('b', 4)} C ${3 + j('c', 2)} ${6 + j('d', 3)}, ${96 + j('e', 2)} ${4 + j('f', 3)}, ${97 + j('g', 2)} ${50 + j('h', 3)} C ${98 + j('i', 2)} ${94 + j('k', 3)}, ${5 + j('l', 2)} ${97 + j('m', 3)}, ${3 + j('n', 2)} ${54 + j('o', 3)} C ${2 + j('p', 2)} ${34 + j('q', 3)}, ${14 + j('r', 3)} ${18 + j('s', 3)}, ${32 + j('t', 3)} ${12 + j('u', 3)}`,
    underline: `M 2 ${92 + j('a', 2)} Q 50 ${86 + j('b', 4)} 98 ${93 + j('c', 2)}`,
    double: `M 2 ${88 + j('a', 2)} Q 50 ${84 + j('b', 3)} 98 ${89 + j('c', 2)} M 8 ${97 + j('d', 2)} Q 52 ${93 + j('e', 3)} 94 ${98 + j('f', 2)}`,
    scribble: `M 4 ${60 + j('a', 6)} ${Array.from({length: 7}, (_, i) => `L ${10 + i * 13 + j(`x${i}`, 3)} ${i % 2 ? 30 + j(`y${i}`, 8) : 75 + j(`y${i}`, 8)}`).join(' ')}`,
    strike: `M 0 ${52 + j('a', 3)} Q 50 ${46 + j('b', 4)} 100 ${50 + j('c', 3)}`,
    check: `M 18 ${54 + j('a', 3)} L ${42 + j('b', 2)} ${80 + j('c', 3)} L ${88 + j('d', 3)} ${14 + j('e', 3)}`,
    cross: `M 15 15 L 85 85 M 85 ${15 + j('a', 3)} L ${15 + j('b', 3)} 85`,
    box: `M ${4 + j('a', 2)} ${6 + j('b', 2)} L ${96 + j('c', 2)} ${4 + j('d', 2)} L ${97 + j('e', 2)} ${95 + j('f', 2)} L ${3 + j('g', 2)} ${96 + j('h', 2)} Z`,
  };
  // drawn at the element's real size (measured once laid out) so the stroke stays even and draws all the way round
  const box = React.useRef<HTMLSpanElement>(null);
  const [size, setSize] = React.useState<[number, number] | null>(null);
  const measure = () => {
    const el = box.current;
    if (el) setSize((s) => (s && Math.abs(s[0] - el.offsetWidth - pad * 2) <= 1 && Math.abs(s[1] - el.offsetHeight - pad * 2) <= 1 ? s : [el.offsetWidth + pad * 2, el.offsetHeight + pad * 2]));
  };
  React.useLayoutEffect(measure);
  // measure again once web fonts have loaded (the render waits for it), so the mark fits the real word
  React.useEffect(() => {
    const h = delayRender('Scribble waits for its font');
    const el = box.current;
    // the word changes size when its web font arrives: follow it
    const ro = el ? new ResizeObserver(measure) : null;
    if (el) ro!.observe(el);
    // wait for the exact font the marked word uses, then measure after it has laid out
    const font = el ? getComputedStyle(el).font : '';
    Promise.race([Promise.all([font ? document.fonts.load(font) : null, document.fonts.ready]), new Promise((r) => setTimeout(r, 4000))])
      .then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
      .then(() => (measure(), continueRender(h)), () => continueRender(h));
    return () => ro?.disconnect();
  }, []);
  const scaled = size ? paths[kind].replace(/(-?[\d.]+)\s+(-?[\d.]+)/g, (_, x, y) => `${((+x / 100) * size[0]).toFixed(1)} ${((+y / 100) * size[1]).toFixed(1)}`) : '';
  const svg = size && (
    <svg width={size[0]} height={size[1]} viewBox={`0 0 ${size[0]} ${size[1]}`} style={{position: 'absolute', left: -pad, top: -pad, overflow: 'visible', pointerEvents: 'none'}}>
      <path d={scaled} pathLength={1} fill="none" stroke={color ?? t.accent} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" strokeDasharray="1 1" strokeDashoffset={1 - p} />
    </svg>
  );
  return <span ref={box} style={{position: 'relative', display: 'inline-block', ...style}}>{children}{svg}</span>;
};

// A die-cut sticker: thick white border, slight tilt, slaps on with a squash. Wraps text, an <Img> or an icon.
export const Sticker: React.FC<{at?: number; out?: number; rotate?: number; border?: number; bg?: string; color?: string; size?: number; shadow?: boolean; children: React.ReactNode; style?: React.CSSProperties}> = ({at = 0, out, rotate = -4, border = 10, bg, color, size = 64, shadow = true, children, style}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  const {fps} = useVideoConfig();
  const s = spring({frame: f - at, fps, config: {damping: 9, stiffness: 260, mass: 0.5}});
  const gone = out === undefined ? 0 : tween(f, out, 8, ease.in);
  if (f < at) return null;
  return (
    <div style={{display: 'inline-block', transform: `rotate(${rotate + (1 - s) * 14}deg) scale(${(0.4 + 0.6 * s) * (1 - gone)})`, opacity: 1 - gone,
      background: bg ?? t.accent, color: color ?? t.bg, fontFamily: t.display, fontWeight: 900, fontSize: size, lineHeight: 1, padding: '0.22em 0.42em', borderRadius: '0.28em',
      boxShadow: `0 0 0 ${border}px #fff${shadow ? ', 0 18px 30px rgba(0,0,0,.35)' : ''}`, ...style}}>
      {children}
    </div>
  );
};

// A tactile texture over the whole frame or a card: paper fibre, halftone dots, film burn, VHS scanlines, photocopy.
// Use one per video at most, the one the look calls for.
export const Texture: React.FC<{kind: 'paper' | 'halftone' | 'film-burn' | 'vhs' | 'photocopy'; opacity?: number; color?: string; at?: number}> = ({kind, opacity, color, at = 0}) => {
  const f = useCurrentFrame();
  const t = useTheme();
  const id = `tx-${kind}`;
  if (kind === 'paper' || kind === 'photocopy') return (
    <AbsoluteFill style={{pointerEvents: 'none', mixBlendMode: 'multiply', opacity: opacity ?? (kind === 'paper' ? 0.5 : 0.35)}}>
      <svg width="100%" height="100%"><filter id={id}><feTurbulence type="fractalNoise" baseFrequency={kind === 'paper' ? 0.9 : 0.55} numOctaves={kind === 'paper' ? 3 : 2} seed={kind === 'photocopy' ? Math.floor(f / 3) : 3} /><feColorMatrix type="saturate" values="0" /><feComponentTransfer><feFuncA type="table" tableValues={kind === 'paper' ? '0 0.5' : '0 0 0.8'} /></feComponentTransfer></filter><rect width="100%" height="100%" filter={`url(#${id})`} /></svg>
    </AbsoluteFill>
  );
  if (kind === 'halftone') return (
    <AbsoluteFill style={{pointerEvents: 'none', opacity: opacity ?? 0.22, backgroundImage: `radial-gradient(${color ?? t.text} 28%, transparent 30%)`, backgroundSize: '14px 14px', mixBlendMode: 'overlay'}} />
  );
  if (kind === 'vhs') return (
    <AbsoluteFill style={{pointerEvents: 'none', opacity: opacity ?? 0.5}}>
      <AbsoluteFill style={{backgroundImage: 'repeating-linear-gradient(0deg, rgba(0,0,0,.35) 0 2px, transparent 2px 4px)'}} />
      <div style={{position: 'absolute', left: 0, right: 0, height: '9%', top: `${((f * 1.7) % 120) - 10}%`, background: 'linear-gradient(transparent, rgba(255,255,255,.08), transparent)'}} />
    </AbsoluteFill>
  );
  // film burn: a warm flare that blooms from one edge and fades (put it on a cut)
  const p = tween(f, at, 26, ease.out);
  const bell = Math.sin(Math.PI * Math.min(1, Math.max(0, (f - at) / 26)));
  return <AbsoluteFill style={{pointerEvents: 'none', mixBlendMode: 'screen', opacity: (opacity ?? 0.9) * bell, background: `radial-gradient(60% 80% at ${90 - p * 30}% ${30 + p * 20}%, rgba(255,140,40,.95), rgba(255,40,20,.5) 40%, transparent 70%)`}} />;
};

// Words that punch in one at a time on the beat: each hard-cuts in big, then settles. For hooks and lists.
// words land at at + i * every (frames); size is the settled size.
export const PunchText: React.FC<{words: string[]; at?: number; every?: number; size?: number; color?: string; accent?: string[]; family?: 'display' | 'sans' | 'mono'; uppercase?: boolean; stack?: boolean; style?: React.CSSProperties}> = ({words, at = 0, every = 8, size = 140, color, accent = [], family = 'display', uppercase = true, stack = false, style}) => {
  const t = useTheme();
  const f = useCurrentFrame();
  return (
    <div style={{display: 'flex', flexDirection: stack ? 'column' : 'row', flexWrap: 'wrap', gap: stack ? 0 : '0 0.25em', justifyContent: 'center', alignItems: 'center', fontFamily: t[family], fontWeight: 900, fontSize: size, lineHeight: 0.92, letterSpacing: '-0.02em', textTransform: uppercase ? 'uppercase' : undefined, ...style}}>
      {words.map((w, i) => {
        const start = at + i * every;
        if (f < start) return <span key={i} style={{visibility: 'hidden'}}>{w}</span>;
        const k = tween(f, start, 5, ease.out);
        return <span key={i} style={{display: 'inline-block', color: accent.includes(w) ? t.accent : color ?? t.text, transform: `scale(${1.35 - 0.35 * k})`}}>{w}</span>;
      })}
    </div>
  );
};

// Split the frame into panels (2 side by side, 2 stacked, or 3), each wiping in on its own beat.
export const SplitScreen: React.FC<{panels: React.ReactNode[]; at?: number; stagger?: number; vertical?: boolean; gap?: number; color?: string}> = ({panels, at = 0, stagger = 6, vertical, gap = 8, color}) => {
  const f = useCurrentFrame();
  const t = useTheme();
  return (
    <AbsoluteFill style={{display: 'flex', flexDirection: vertical ? 'column' : 'row', gap, background: color ?? t.bg}}>
      {panels.map((p, i) => {
        const k = tween(f, at + i * stagger, 14, ease.out);
        return <div key={i} style={{flex: 1, position: 'relative', overflow: 'hidden', clipPath: vertical ? `inset(0 ${(1 - k) * 100}% 0 0)` : `inset(${(1 - k) * 100}% 0 0 0)`}}>{p}</div>;
      })}
    </AbsoluteFill>
  );
};

// ---------- 3D type ----------
// Extruded, bevelled display type with a metal / candy / ice face, a light glint and twinkling sparkles.
// For hook words, titles and payoffs only (never body text). face "accent" builds the face from the theme accent.
type Face = 'chrome' | 'gold' | 'candy' | 'ice' | 'accent';
const FACES: Record<Exclude<Face, 'accent'>, {stops: string[]; side: string}> = {
  chrome: {stops: ['#ffffff', '#cfd4dc', '#f7f9fb', '#7f8894', '#e6eaef'], side: '#3f454e'},
  gold: {stops: ['#fff7c2', '#ffd84a', '#e3a300', '#fff0a0', '#8a5a00'], side: '#5e3a00'},
  candy: {stops: ['#ffe6f7', '#ff7ad9', '#c03bff', '#ffd3f6', '#7a1fd1'], side: '#45107f'},
  ice: {stops: ['#ffffff', '#c4f5ff', '#5fd3ff', '#eafdff', '#2a8fd6'], side: '#16497c'},
};
const STAR = 'M0 -1 C0.12 -0.12 0.12 -0.12 1 0 C0.12 0.12 0.12 0.12 0 1 C-0.12 0.12 -0.12 0.12 -1 0 C-0.12 -0.12 -0.12 -0.12 0 -1Z';

export const Text3D: React.FC<{text: string; at?: number; out?: number; size?: number; face?: Face; depth?: number; sparkle?: number; glint?: boolean; family?: string; weight?: number; style?: React.CSSProperties}> = ({text, at = 0, out, size = 140, face = 'chrome', depth, sparkle = 0.6, glint = true, family = 'display', weight = 900, style}) => {
  const f = useCurrentFrame();
  const t = useTheme();
  const enter = useSpring(at, {bouncy: true});
  const exit = out === undefined ? 0 : tween(f, out, 8, ease.in);
  const shown = Math.max(0, Math.min(1, enter)) * (1 - exit);
  const fam = family === 'display' ? t.display : family === 'sans' ? t.sans : family === 'mono' ? t.mono : `${font(family)}, ${t.display}`;
  const spec = face === 'accent'
    ? {stops: ['#ffffff', `color-mix(in srgb, ${t.accent} 55%, white)`, t.accent, `color-mix(in srgb, ${t.accent} 35%, white)`, `color-mix(in srgb, ${t.accent} 60%, black)`], side: `color-mix(in srgb, ${t.accent} 35%, black)`}
    : FACES[face] ?? FACES.chrome;
  const d = Math.round((depth ?? Math.max(6, size * 0.09)) * Math.max(0, Math.min(1, enter)));
  const extrude = Array.from({length: d}, (_, i) => `${((i + 1) * 0.35).toFixed(2)}px ${i + 1}px 0 ${spec.side}`).concat(`0 ${d + size * 0.06}px ${size * 0.12}px rgba(0,0,0,.45)`).join(', ');
  const base: React.CSSProperties = {fontFamily: fam, fontSize: size, fontWeight: weight, lineHeight: 1, letterSpacing: '-0.01em', whiteSpace: 'pre', margin: 0};
  const layer: React.CSSProperties = {...base, position: 'absolute', inset: 0};
  const clipText = (background: string, extra: React.CSSProperties = {}): React.CSSProperties => ({...layer, background, WebkitBackgroundClip: 'text', backgroundClip: 'text', WebkitTextFillColor: 'transparent', color: 'transparent', ...extra});
  const sweep = glint ? tween(f, at + 10, 26, ease.inOut) : 0;
  const n = Math.round(4 + 10 * sparkle);
  return (
    <div style={{position: 'relative', display: 'inline-block', opacity: shown, transform: `translateY(${(1 - Math.min(1, enter)) * size * 0.3}px) scale(${0.6 + 0.4 * enter})`, ...style}}>
      {/* extruded side, then a bevel highlight, the face, and the glint */}
      <div style={{...base, color: spec.side, textShadow: extrude}}>{text}</div>
      <div style={{...layer, color: 'rgba(255,255,255,.75)', transform: `translateY(${-size * 0.015}px)`}}>{text}</div>
      <div style={clipText(`linear-gradient(180deg, ${spec.stops[0]} 0%, ${spec.stops[1]} 38%, ${spec.stops[2]} 52%, ${spec.stops[3]} 70%, ${spec.stops[4]} 100%)`)}>{text}</div>
      {glint && sweep > 0 && sweep < 1 && <div style={clipText('linear-gradient(105deg, transparent 42%, rgba(255,255,255,.95) 50%, transparent 58%)', {backgroundSize: '250% 100%', backgroundPosition: `${150 - sweep * 200}% 0`})}>{text}</div>}
      {sparkle > 0 && Array.from({length: n}, (_, i) => {
        const x = -8 + random(`sx${text}${i}`) * 116;
        const y = -18 + random(`sy${text}${i}`) * 136;
        const ph = random(`sp${text}${i}`) * Math.PI * 2;
        const tw = Math.pow(Math.max(0, Math.sin(f * 0.16 + ph)), 3) * shown;
        const s = size * (0.14 + random(`ss${text}${i}`) * 0.16) * tw;
        if (s < 0.5) return null;
        return (
          <svg key={i} viewBox="-1 -1 2 2" style={{position: 'absolute', left: `${x}%`, top: `${y}%`, width: s, height: s, transform: `translate(-50%, -50%) rotate(${f * 2 + ph * 40}deg)`, filter: `drop-shadow(0 0 ${s * 0.35}px #fff)`, mixBlendMode: 'screen', pointerEvents: 'none'}}>
            <path d={STAR} fill="#fff" />
          </svg>
        );
      })}
    </div>
  );
};

// ---------- smooth slides ----------
// A set of frames that slide through the frame one after another, every `every` frames (left = horizontal, up = vertical).
export const SlideStack: React.FC<{items: React.ReactNode[]; at?: number; every?: number; dur?: number; direction?: 'left' | 'up'}> = ({items, at = 0, every = 30, dur = 16, direction = 'left'}) => {
  const f = useCurrentFrame();
  const e = Easing.bezier(0.76, 0, 0.24, 1);
  return (
    <AbsoluteFill style={{overflow: 'hidden'}}>
      {items.map((item, i) => {
        const s = at + i * every;
        const pin = i === 0 ? 1 : tween(f, s - dur, dur, e);
        const pout = i < items.length - 1 ? tween(f, s + every - dur, dur, e) : 0;
        if (pin <= 0 || pout >= 1) return null;
        const off = (1 - pin) * 100 - pout * 100;
        const speed = Math.sin(Math.PI * (pin < 1 ? pin : pout));
        return (
          <AbsoluteFill key={i} style={{transform: direction === 'up' ? `translateY(${off}%)` : `translateX(${off}%)`, filter: speed > 0.05 ? `blur(${(speed * 6).toFixed(1)}px)` : undefined}}>
            {item}
          </AbsoluteFill>
        );
      })}
    </AbsoluteFill>
  );
};
