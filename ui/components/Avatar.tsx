import {useEffect, useRef} from 'react';
import {Agent} from '../api';

// Clay-style creatures (drop, bubble, cloud, flame, jelly, pebble) in the agent's colour,
// with a role accessory and a mood from its status. The creature is picked from the agent's name.
type Shape = 'drop' | 'bubble' | 'cloud' | 'flame' | 'jelly' | 'pebble';
const SHAPES: Shape[] = ['drop', 'bubble', 'cloud', 'flame', 'jelly', 'pebble'];

const BODY: Record<Shape, string> = {
  drop: 'M32 5 C29 12 12 28 12 41 A20 19 0 0 0 52 41 C52 28 35 12 32 5Z',
  bubble: 'M32 15 A21 21 0 1 1 31.9 15Z',
  cloud: 'M17 52 C8 52 6 40 13 36 C10 26 21 19 28 24 C31 14 46 14 48 25 C57 24 60 37 53 41 C58 49 51 54 46 52 Z',
  flame: 'M33 4 C36 15 50 22 51 38 A19 18 0 0 1 13 40 C12 30 18 25 22 18 C24 24 27 27 29 27 C27 19 29 11 33 4Z',
  jelly: 'M11 42 C11 21 21 13 32 13 C43 13 53 21 53 42 L53 47 Q49 54 45 48 Q41 54 37 48 Q33 54 29 48 Q25 54 21 48 Q17 54 13 48 L11 47Z',
  pebble: 'M13 39 C13 25 25 16 36 18 C48 20 55 30 51 42 C48 52 35 56 24 52 C16 49 13 45 13 39Z',
};
// where a hat sits and how wide the head is there
const TOP: Record<Shape, {y: number; w: number}> = {
  drop: {y: 22, w: 26}, bubble: {y: 17, w: 30}, cloud: {y: 20, w: 30}, flame: {y: 21, w: 26}, jelly: {y: 15, w: 32}, pebble: {y: 19, w: 30},
};

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const shade = (hex: string, amt: number) => {
  const n = parseInt(hex.slice(1, 7), 16);
  const f = (v: number) => Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt);
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
};

// One pointer listener for every avatar on screen: pupils follow the cursor, and wander on their own when it rests.
const watchers = new Set<() => void>();
let pointer: {x: number; y: number; at: number} | null = null;
let queued = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', (e) => {
    pointer = {x: e.clientX, y: e.clientY, at: Date.now()};
    if (!queued) (queued = true, requestAnimationFrame(() => ((queued = false), watchers.forEach((w) => w()))));
  }, {passive: true});
}

function useLook(ref: React.RefObject<HTMLSpanElement | null>) {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let idle: ReturnType<typeof setTimeout>;
    const look = () => {
      if (!pointer) return;
      const r = el.getBoundingClientRect();
      const dx = pointer.x - (r.left + r.width / 2);
      const dy = pointer.y - (r.top + r.height * 0.55);
      const d = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, d / 260);
      el.style.setProperty('--lx', `${((dx / d) * 2.1 * k).toFixed(2)}px`);
      el.style.setProperty('--ly', `${((dy / d) * 1.7 * k).toFixed(2)}px`);
      el.classList.add('looking');
      clearTimeout(idle);
      idle = setTimeout(() => el.classList.remove('looking'), 2600);
    };
    watchers.add(look);
    return () => (watchers.delete(look), clearTimeout(idle));
  }, [ref]);
}

export function Avatar({agent: a, size = 34}: {agent: Pick<Agent, 'name' | 'role' | 'color' | 'status'>; size?: number}) {
  const h = hash(a.name);
  const shape = SHAPES[h % SHAPES.length];
  const id = `av${hash(a.name + a.color)}`;
  const top = TOP[shape];
  const ref = useRef<HTMLSpanElement>(null);
  useLook(ref);
  const limb = shade(a.color, -0.18);
  // each agent breathes, blinks and glances on its own clock
  const clock = {['--c' as any]: a.color, ['--d1' as any]: `-${h % 4000}ms`, ['--d2' as any]: `-${(h >> 4) % 7000}ms`, ['--d3' as any]: `-${(h >> 8) % 5000}ms`};
  return (
    <span ref={ref} className={`av ${a.status} ${shape}`} style={{width: size, height: size, ...clock}} title={`${a.name} · ${a.role}`}>
      <svg viewBox="0 0 64 64" width={size} height={size}>
        <defs>
          <radialGradient id={`${id}b`} cx="34%" cy="28%" r="80%">
            <stop offset="0" stopColor={shade(a.color, 0.55)} />
            <stop offset=".45" stopColor={a.color} />
            <stop offset="1" stopColor={shade(a.color, -0.3)} />
          </radialGradient>
          <radialGradient id={`${id}rim`} cx="50%" cy="50%" r="50%">
            <stop offset=".75" stopColor="#000" stopOpacity="0" />
            <stop offset="1" stopColor="#000" stopOpacity=".25" />
          </radialGradient>
          <filter id={`${id}soft`} x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="1.4" /></filter>
          <filter id={`${id}drop`} x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="1.6" stdDeviation="1.4" floodColor="#000" floodOpacity=".45" /></filter>
        </defs>
        <ellipse className="av-shadow" cx="32" cy="58.5" rx="15" ry="2.6" fill="#000" opacity=".35" filter={`url(#${id}soft)`} />
        <g className="av-feet" fill={limb}>
          <ellipse className="av-foot l" cx="25" cy="55.5" rx="4.6" ry="2.8" />
          <ellipse className="av-foot r" cx="39" cy="55.5" rx="4.6" ry="2.8" />
        </g>
        <g className="av-arm l"><path d="M14 41 Q6.5 41.5 7.5 47.5" stroke={limb} strokeWidth="4.2" fill="none" strokeLinecap="round" /></g>
        <g className="av-arm r"><path d="M50 41 Q57.5 41.5 56.5 47.5" stroke={limb} strokeWidth="4.2" fill="none" strokeLinecap="round" /></g>
        <g className="av-body" filter={`url(#${id}drop)`}>
          <path d={BODY[shape]} fill={`url(#${id}b)`} />
          <path d={BODY[shape]} fill={`url(#${id}rim)`} />
          {/* glossy clay highlight */}
          <ellipse cx="23" cy={top.y + 8} rx="7" ry="4.5" fill="#fff" opacity=".55" transform={`rotate(-28 23 ${top.y + 8})`} filter={`url(#${id}soft)`} />
          <circle cx="19" cy={top.y + 14} r="1.6" fill="#fff" opacity=".8" />
          {shape === 'bubble' && <><circle cx="53" cy="15" r="4" fill={`url(#${id}b)`} opacity=".85" /><circle cx="58" cy="25" r="2.2" fill={`url(#${id}b)`} opacity=".75" /></>}
          <Face status={a.status} />
          <Accessory role={a.role} top={top} id={id} />
        </g>
        {a.status === 'running' && (
          <g className="av-busy" stroke={a.color} strokeWidth="1.6" strokeLinecap="round" opacity=".9">
            <path d="M56 12 L59 9" /><path d="M58.5 18 L62.5 17" /><path d="M51 8 L52 4" />
          </g>
        )}
        {a.status === 'error' && <path className="av-sweat" d="M49 24 Q51.5 28.5 49 30.5 Q46.5 28.5 49 24Z" fill="#9fdcff" stroke="#5bb6e8" strokeWidth=".6" />}
      </svg>
    </span>
  );
}

function Face({status}: {status: Agent['status']}) {
  return (
    <g>
      <ellipse cx="22.5" cy="42.5" rx="3.6" ry="2.2" fill="#ff7a8a" opacity=".55" />
      <ellipse cx="41.5" cy="42.5" rx="3.6" ry="2.2" fill="#ff7a8a" opacity=".55" />
      <g className="av-eyes">
        <ellipse cx="25" cy="36" rx="3.6" ry="4.2" fill="#fff" />
        <ellipse cx="39" cy="36" rx="3.6" ry="4.2" fill="#fff" />
        <g className="av-pupils">
          <circle cx="25.3" cy="36.6" r={status === 'done' ? 2.6 : 2.3} fill="#1b1430" />
          <circle cx="39.3" cy="36.6" r={status === 'done' ? 2.6 : 2.3} fill="#1b1430" />
          <circle cx="26.3" cy="35.4" r=".95" fill="#fff" />
          <circle cx="40.3" cy="35.4" r=".95" fill="#fff" />
        </g>
      </g>
      {status === 'running' && (
        <g className="av-talk">
          <ellipse cx="32" cy="45.5" rx="3.4" ry="2.8" fill="#5a1626" />
          <ellipse cx="32" cy="46.9" rx="2" ry="1.1" fill="#ff6b81" />
        </g>
      )}
      {status === 'done' && (
        <g>
          <path d="M26 43.5 Q32 51 38 43.5 Z" fill="#5a1626" />
          <path d="M27.3 43.9 L36.7 43.9 L36.2 45 L27.8 45Z" fill="#fff" />
        </g>
      )}
      {status === 'error' && (
        <g stroke="#5a1626" strokeWidth="1.6" fill="none" strokeLinecap="round">
          <path d="M27 47 Q29.5 44.5 32 46.5 Q34.5 48.5 37 46" strokeWidth="1.8" />
          <path d="M20.5 29.5 L28 31" /><path d="M43.5 29.5 L36 31" />
        </g>
      )}
    </g>
  );
}

function Accessory({role, top, id}: {role: Agent['role']; top: {y: number; w: number}; id: string}) {
  const {y, w} = top;
  if (role === 'director') // beret with a stem, tilted
    return (
      <g transform={`rotate(-12 32 ${y})`}>
        <defs><radialGradient id={`${id}hat`} cx="35%" cy="30%" r="80%"><stop offset="0" stopColor="#5b6478" /><stop offset="1" stopColor="#151925" /></radialGradient></defs>
        <ellipse cx="31" cy={y - 1} rx={w / 2 + 3} ry="6" fill={`url(#${id}hat)`} />
        <rect x="29.8" y={y - 9.5} width="2.6" height="4" rx="1.3" fill="#151925" />
        <ellipse cx="25" cy={y - 3.5} rx="5" ry="1.6" fill="#fff" opacity=".18" />
      </g>
    );
  if (role === 'builder') // hard hat
    return (
      <g>
        <defs><linearGradient id={`${id}hh`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#ffe08a" /><stop offset=".6" stopColor="#ffb703" /><stop offset="1" stopColor="#d98e04" /></linearGradient></defs>
        <path d={`M${32 - w / 2} ${y + 3} Q${32 - w / 2} ${y - 11} 32 ${y - 11} Q${32 + w / 2} ${y - 11} ${32 + w / 2} ${y + 3} Z`} fill={`url(#${id}hh)`} />
        <rect x={32 - w / 2 - 4} y={y + 1.5} width={w + 8} height="4" rx="2" fill="#f2a900" />
        <rect x="30.5" y={y - 11} width="3" height="14" rx="1.5" fill="#ffd25e" opacity=".9" />
        <ellipse cx={30 - w / 4} cy={y - 6} rx="3" ry="1.4" fill="#fff" opacity=".5" />
      </g>
    );
  if (role === 'reviewer') // chunky round glasses
    return (
      <g fill="#ffffff22" stroke="#1b1430" strokeWidth="2.2">
        <circle cx="25" cy="36" r="6.4" />
        <circle cx="39" cy="36" r="6.4" />
        <path d="M31.4 35.5 Q32 34.2 32.6 35.5" fill="none" />
        <path d="M18.6 35 L13 33 M45.4 35 L51 33" fill="none" />
      </g>
    );
  if (role === 'orchestrator') // a small gold crown: runs the whole team
    return (
      <g>
        <defs><linearGradient id={`${id}cr`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#fff1a8" /><stop offset=".55" stopColor="#ffc93c" /><stop offset="1" stopColor="#d99a00" /></linearGradient></defs>
        <path d={`M${32 - w / 2.6} ${y + 1} L${32 - w / 2.4} ${y - 10} L${32 - w / 6} ${y - 4} L32 ${y - 13} L${32 + w / 6} ${y - 4} L${32 + w / 2.4} ${y - 10} L${32 + w / 2.6} ${y + 1} Z`} fill={`url(#${id}cr)`} stroke="#b07d00" strokeWidth=".7" strokeLinejoin="round" />
        <circle cx="32" cy={y - 13} r="1.8" fill="#ff6b6b" />
        <circle cx={32 - w / 2.4} cy={y - 10} r="1.4" fill="#4dabf7" />
        <circle cx={32 + w / 2.4} cy={y - 10} r="1.4" fill="#51cf66" />
      </g>
    );
  if (role === 'scout') // explorer cap with a peak
    return (
      <g>
        <path d={`M${32 - w / 2 + 1} ${y + 2} Q${32 - w / 2 + 1} ${y - 10} 32 ${y - 10} Q${32 + w / 2 - 1} ${y - 10} ${32 + w / 2 - 1} ${y + 2} Z`} fill="#2f6f5e" />
        <path d={`M${32 + w / 2 - 6} ${y + 1} Q${32 + w / 2 + 9} ${y + 1} ${32 + w / 2 + 12} ${y + 5} L${32 + w / 2 - 4} ${y + 5} Z`} fill="#245446" />
        <circle cx="32" cy={y - 10} r="2" fill="#245446" />
        <ellipse cx={28 - w / 6} cy={y - 5} rx="3" ry="1.3" fill="#fff" opacity=".35" />
      </g>
    );
  if (role === 'specialist') // headband with a glowing antenna: made on the fly for one job
    return (
      <g>
        <path d={`M${32 - w / 2} ${y + 4} Q32 ${y - 3} ${32 + w / 2} ${y + 4}`} fill="none" stroke="#2b3245" strokeWidth="3" strokeLinecap="round" />
        <path d={`M34 ${y} Q36 ${y - 7} 39 ${y - 11}`} fill="none" stroke="#2b3245" strokeWidth="1.6" strokeLinecap="round" />
        <circle className="av-bulb" cx="39.5" cy={y - 12} r="2.6" fill="#fff6bf" stroke="#ffd43b" strokeWidth=".8" />
      </g>
    );
  // editor: headphones
  return (
    <g>
      <path d={`M13 37 Q13 ${y - 10} 32 ${y - 10} Q51 ${y - 10} 51 37`} fill="none" stroke="#222838" strokeWidth="3.4" strokeLinecap="round" />
      <rect x="7.5" y="31" width="8" height="12" rx="4" fill="#2b3245" />
      <rect x="48.5" y="31" width="8" height="12" rx="4" fill="#2b3245" />
      <rect x="9.5" y="33" width="2" height="6" rx="1" fill="#fff" opacity=".35" />
    </g>
  );
}
