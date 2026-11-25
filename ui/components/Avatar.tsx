import {useEffect, useRef} from 'react';
import {Agent} from '../api';

// Soft 3D "clay toy" objects with faces, on a coloured tile: a production prop per built-in role
// (clapperboard, movie camera, monitor, building block, magnifier, map pin, lightbulb) and, for your own
// @agents, one of mug, cassette, speaker, popcorn, film can or floppy disk picked from the name.
// Lit from the top left with layered gradients. They blink, glance at the cursor, talk while working, worry on errors.

type Thing = 'clapper' | 'camera' | 'monitor' | 'block' | 'magnifier' | 'pin' | 'bulb' | 'vinyl' | 'boombox' | 'mug' | 'cassette' | 'speaker' | 'popcorn' | 'canister' | 'floppy';
const ROLE_THING: Partial<Record<Agent['role'], Thing>> = {orchestrator: 'clapper', director: 'camera', editor: 'monitor', builder: 'block', reviewer: 'magnifier', scout: 'pin', specialist: 'bulb', music: 'vinyl', soundtrack: 'boombox'};
const CUSTOM_THINGS: Thing[] = ['mug', 'cassette', 'speaker', 'popcorn', 'canister', 'floppy'];
// where the face sits on each object, and how big
const FACE: Record<Thing, {x: number; y: number; s: number}> = {
  clapper: {x: 32, y: 41, s: 1}, camera: {x: 29, y: 39, s: 0.95}, monitor: {x: 32, y: 31, s: 1}, block: {x: 32, y: 39, s: 1},
  magnifier: {x: 28, y: 28, s: 0.95}, pin: {x: 32, y: 26, s: 1}, bulb: {x: 32, y: 26, s: 1}, vinyl: {x: 32, y: 32, s: 0.8}, boombox: {x: 32, y: 27, s: 0.75}, mug: {x: 29, y: 39, s: 0.95},
  cassette: {x: 32, y: 32, s: 0.85}, speaker: {x: 32, y: 21, s: 0.85}, popcorn: {x: 32, y: 42, s: 0.9}, canister: {x: 32, y: 39, s: 0.95}, floppy: {x: 32, y: 43, s: 0.85},
};

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
// lighten (amt > 0) or darken (amt < 0)
const shade = (hex: string, amt: number) => {
  const n = parseInt(hex.slice(1, 7), 16);
  const f = (v: number) => Math.round(amt < 0 ? v * (1 + amt) : v + (255 - v) * amt);
  return `rgb(${f(n >> 16)}, ${f((n >> 8) & 255)}, ${f(n & 255)})`;
};

// One pointer listener for every avatar on screen: eyes follow the cursor, and wander on their own when it rests.
const watchers = new Set<() => void>();
let pointer: {x: number; y: number} | null = null;
let queued = false;
if (typeof window !== 'undefined') {
  window.addEventListener('pointermove', (e) => {
    pointer = {x: e.clientX, y: e.clientY};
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
      const dy = pointer.y - (r.top + r.height * 0.45);
      const d = Math.hypot(dx, dy) || 1;
      const k = Math.min(1, d / 260);
      el.style.setProperty('--lx', `${((dx / d) * 1.1 * k).toFixed(2)}px`);
      el.style.setProperty('--ly', `${((dy / d) * 0.9 * k).toFixed(2)}px`);
      el.classList.add('looking');
      clearTimeout(idle);
      idle = setTimeout(() => el.classList.remove('looking'), 2600);
    };
    watchers.add(look);
    return () => (watchers.delete(look), clearTimeout(idle));
  }, [ref]);
}

export function Avatar({agent: a, size = 34, tile = true}: {agent: Pick<Agent, 'name' | 'role' | 'color' | 'status'>; size?: number; tile?: boolean}) {
  const h = hash(a.name);
  // the built-in Editor is role editor named "Editor"; every other editor-role agent is one of the user's @agents
  const custom = a.role === 'editor' && a.name !== 'Editor';
  // mixed so similar names still land on different objects
  const mix = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  const thing: Thing = custom ? CUSTOM_THINGS[(mix >>> 7) % CUSTOM_THINGS.length] : ROLE_THING[a.role] ?? CUSTOM_THINGS[(mix >>> 7) % CUSTOM_THINGS.length];
  const id = `av${hash(a.name + a.color + a.role)}`;
  const ref = useRef<HTMLSpanElement>(null);
  useLook(ref);
  const small = size < 30;
  const c = a.color;
  const g = (k: string) => `url(#${id}${k})`;
  const clock = {['--c' as any]: c, ['--d1' as any]: `-${h % 4000}ms`, ['--d2' as any]: `-${(h >>> 4) % 7000}ms`, ['--d3' as any]: `-${(h >>> 8) % 5000}ms`};
  const f = FACE[thing];
  return (
    <span ref={ref} className={`av av-toy ${a.status}`} style={{width: size, height: size, ...clock}} title={`${a.name} · ${custom ? 'your agent' : a.role}`}>
      <svg viewBox="0 0 64 64" width={size} height={size}>
        <defs>
          <linearGradient id={`${id}bg`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={shade(c, 0.42)} /><stop offset="1" stopColor={shade(c, 0.12)} /></linearGradient>
          <radialGradient id={`${id}m`} cx="32%" cy="22%" r="95%"><stop offset="0" stopColor={shade(c, 0.35)} /><stop offset=".5" stopColor={c} /><stop offset="1" stopColor={shade(c, -0.32)} /></radialGradient>
          <radialGradient id={`${id}d`} cx="32%" cy="22%" r="95%"><stop offset="0" stopColor="#5a5f70" /><stop offset=".55" stopColor="#33374a" /><stop offset="1" stopColor="#1b1e2a" /></radialGradient>
          <radialGradient id={`${id}w`} cx="35%" cy="25%" r="90%"><stop offset="0" stopColor="#ffffff" /><stop offset=".6" stopColor="#f3efe8" /><stop offset="1" stopColor="#d9d2c6" /></radialGradient>
          <linearGradient id={`${id}s`} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#eef1f5" /><stop offset=".5" stopColor="#b8bfca" /><stop offset="1" stopColor="#868e9b" /></linearGradient>
          <radialGradient id={`${id}glow`} cx="40%" cy="35%" r="80%"><stop offset="0" stopColor="#fffbe6" /><stop offset=".6" stopColor={shade(c, 0.7)} /><stop offset="1" stopColor={shade(c, 0.35)} /></radialGradient>
          <filter id={`${id}soft`} x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="1.2" /></filter>
          <filter id={`${id}drop`} x="-30%" y="-30%" width="160%" height="160%"><feDropShadow dx="0" dy="1.6" stdDeviation="1.4" floodColor="#000" floodOpacity=".3" /></filter>
          <clipPath id={`${id}clip`}>{tile ? <rect width="64" height="64" rx="16" /> : <rect x="-20" y="-20" width="104" height="104" />}</clipPath>
        </defs>
        <g clipPath={`url(#${id}clip)`}>
          {tile && <rect width="64" height="64" fill={g('bg')} />}
          {tile && <ellipse cx="22" cy="10" rx="30" ry="18" fill="#fff" opacity=".14" filter={`url(#${id}soft)`} />}
          <ellipse cx="32" cy="58.4" rx="16" ry="2.6" fill="#000" opacity=".22" filter={`url(#${id}soft)`} />
          <g className="av-body">
            <g filter={`url(#${id}drop)`}><Body thing={thing} g={g} c={c} /></g>
            <Face x={f.x} y={f.y} s={f.s} status={a.status} small={small} />
          </g>
          {a.status === 'error' && <path className="av-sweat" d="M50 13 Q52.6 17.4 50 19.4 Q47.4 17.4 50 13Z" fill="#a9e2ff" stroke="#5bb6e8" strokeWidth=".6" />}
        </g>
        {tile && <rect x=".5" y=".5" width="63" height="63" rx="15.5" fill="none" stroke="#fff" strokeOpacity=".1" />}
      </svg>
    </span>
  );
}

// A small cute face: dot eyes with a glint, thin brows, blush and a mouth that follows the status.
function Face({x, y, s, status, small}: {x: number; y: number; s: number; status: Agent['status']; small: boolean}) {
  const ink = '#1d1512';
  const ex = 5.6 * s;
  const by = y - 5.2 * s;
  return (
    <g>
      {!small && (
        <g stroke={ink} strokeOpacity=".75" strokeWidth={1.1 * s} strokeLinecap="round" fill="none">
          {status === 'error'
            ? <><path d={`M${x - ex - 2.2 * s} ${by + 0.8 * s} L${x - ex + 2.2 * s} ${by - 0.6 * s}`} /><path d={`M${x + ex - 2.2 * s} ${by - 0.6 * s} L${x + ex + 2.2 * s} ${by + 0.8 * s}`} /></>
            : <><path d={`M${x - ex - 2.2 * s} ${by} Q${x - ex} ${by - 1.5 * s} ${x - ex + 2.2 * s} ${by}`} /><path d={`M${x + ex - 2.2 * s} ${by} Q${x + ex} ${by - 1.5 * s} ${x + ex + 2.2 * s} ${by}`} /></>}
        </g>
      )}
      <g className="av-eyes">
        <g className="av-pupils">
          <ellipse cx={x - ex} cy={y} rx={1.8 * s} ry={2.25 * s} fill={ink} />
          <ellipse cx={x + ex} cy={y} rx={1.8 * s} ry={2.25 * s} fill={ink} />
          <circle cx={x - ex + 0.6 * s} cy={y - 0.8 * s} r={0.62 * s} fill="#fff" />
          <circle cx={x + ex + 0.6 * s} cy={y - 0.8 * s} r={0.62 * s} fill="#fff" />
        </g>
      </g>
      {!small && (
        <g fill="#ff8fa3" opacity=".8">
          <circle cx={x - ex - 3.2 * s} cy={y + 4.2 * s} r={2 * s} />
          <circle cx={x + ex + 3.2 * s} cy={y + 4.2 * s} r={2 * s} />
        </g>
      )}
      {status === 'running' ? (
        <g className="av-talk"><ellipse cx={x} cy={y + 5.4 * s} rx={1.9 * s} ry={1.6 * s} fill="#5a1f22" /><ellipse cx={x} cy={y + 6.2 * s} rx={1.1 * s} ry={0.55 * s} fill="#ff7b8a" /></g>
      ) : status === 'error' ? (
        <path d={`M${x - 2.4 * s} ${y + 6.2 * s} Q${x} ${y + 4.8 * s} ${x + 2.4 * s} ${y + 6.2 * s}`} stroke="#6a2a2a" strokeWidth={1.1 * s} fill="none" strokeLinecap="round" />
      ) : (
        <path d={status === 'done' ? `M${x - 2.8 * s} ${y + 4.6 * s} Q${x} ${y + 7.4 * s} ${x + 2.8 * s} ${y + 4.6 * s}` : `M${x - 2.2 * s} ${y + 5 * s} Q${x} ${y + 6.5 * s} ${x + 2.2 * s} ${y + 5 * s}`} stroke="#6a2a2a" strokeWidth={1.1 * s} fill="none" strokeLinecap="round" />
      )}
    </g>
  );
}

// The objects. g(k) gives a gradient: m = agent colour clay, d = dark, w = off-white, s = metal, glow = lit glass.
function Body({thing, g, c}: {thing: Thing; g: (k: string) => string; c: string}) {
  switch (thing) {
    case 'clapper': // board with a striped clapper stick lifted on its hinge
      return (
        <g>
          <rect x="13" y="27" width="38" height="27" rx="6" fill={g('m')} />
          <rect x="13" y="27" width="38" height="6" rx="3" fill={g('d')} />
          <g transform="rotate(-14 15 24)">
            <rect x="13" y="18" width="38" height="7" rx="3" fill={g('d')} />
            {[17, 25, 33, 41].map((x) => <path key={x} d={`M${x} 18 L${x + 4} 18 L${x + 1} 25 L${x - 3} 25Z`} fill="#f3efe8" />)}
          </g>
          <circle cx="15.6" cy="26.4" r="2" fill={g('s')} />
          <ellipse cx="22" cy="37" rx="5" ry="2" fill="#fff" opacity=".25" />
        </g>
      );
    case 'camera': // vintage movie camera: box, two film reels, lens
      return (
        <g>
          <circle cx="21" cy="19" r="8" fill={g('d')} /><circle cx="21" cy="19" r="2.4" fill={g('s')} />
          <circle cx="38.5" cy="18" r="7" fill={g('d')} /><circle cx="38.5" cy="18" r="2.2" fill={g('s')} />
          <rect x="10" y="27" width="38" height="25" rx="7" fill={g('m')} />
          <path d="M47 34 L56 29.5 L56 49.5 L47 45Z" fill={g('d')} />
          <ellipse cx="56" cy="39.5" rx="2.4" ry="10" fill={g('s')} />
          <ellipse cx="18" cy="31.5" rx="5" ry="2" fill="#fff" opacity=".28" />
        </g>
      );
    case 'monitor': // retro screen on a little stand
      return (
        <g>
          <path d="M26 47 L38 47 L41 54 L23 54Z" fill={g('d')} />
          <rect x="10" y="13" width="44" height="35" rx="10" fill={g('m')} />
          <rect x="15" y="18" width="34" height="25" rx="6.5" fill={g('glow')} />
          <ellipse cx="22" cy="21.6" rx="5" ry="1.8" fill="#fff" opacity=".55" />
          <circle cx="49.6" cy="45.4" r="1.2" fill="#ff6b6b" />
        </g>
      );
    case 'block': // a building block with two studs
      return (
        <g>
          <ellipse cx="23" cy="23.5" rx="5.6" ry="2.4" fill={shade(c, -0.3)} /><rect x="17.4" y="19" width="11.2" height="4.6" fill={g('m')} /><ellipse cx="23" cy="19" rx="5.6" ry="2.4" fill={shade(c, 0.35)} />
          <ellipse cx="41" cy="23.5" rx="5.6" ry="2.4" fill={shade(c, -0.3)} /><rect x="35.4" y="19" width="11.2" height="4.6" fill={g('m')} /><ellipse cx="41" cy="19" rx="5.6" ry="2.4" fill={shade(c, 0.35)} />
          <rect x="12" y="23" width="40" height="31" rx="7" fill={g('m')} />
          <ellipse cx="20" cy="28" rx="5" ry="2" fill="#fff" opacity=".3" />
        </g>
      );
    case 'magnifier': // lens with the face inside, handle down to the right
      return (
        <g>
          <rect x="40" y="40" width="7" height="18" rx="3.5" fill={g('d')} transform="rotate(-45 43.5 49)" />
          <circle cx="28" cy="28" r="18" fill={g('m')} />
          <circle cx="28" cy="28" r="13.6" fill={g('w')} />
          <path d="M18.6 22 Q21 16.6 27 15.6" stroke="#fff" strokeWidth="2" fill="none" strokeLinecap="round" opacity=".9" />
        </g>
      );
    case 'pin': // map pin
      return (
        <g>
          <path d="M32 57 C27 49 15 38.4 15 26 A17 17 0 0 1 49 26 C49 38.4 37 49 32 57Z" fill={g('m')} />
          <ellipse cx="24" cy="15.6" rx="5" ry="2.4" fill="#fff" opacity=".3" transform="rotate(-25 24 15.6)" />
        </g>
      );
    case 'bulb': // glowing lightbulb with a screw base
      return (
        <g>
          <circle cx="32" cy="26" r="20" fill={shade(c, 0.6)} opacity=".35" />
          <path d="M32 9 A16 16 0 0 1 43 37 C40.6 39.4 40 41 40 43 L24 43 C24 41 23.4 39.4 21 37 A16 16 0 0 1 32 9Z" fill={g('glow')} />
          <rect x="24" y="43" width="16" height="10" rx="2.4" fill={g('s')} />
          <path d="M24 46.4 L40 46.4 M24 49.6 L40 49.6" stroke="#6b7280" strokeWidth=".9" />
          <path d="M29 53 L35 53 L33.6 56 L30.4 56Z" fill={g('d')} />
          <ellipse cx="25" cy="16" rx="4.6" ry="2.2" fill="#fff" opacity=".7" transform="rotate(-30 25 16)" />
        </g>
      );
    case 'vinyl': // a record: grooves in the agent's colour, the face on the label
      return (
        <g>
          <circle cx="32" cy="32" r="22" fill={g('d')} />
          {[19, 16, 13.5].map((r) => <circle key={r} cx="32" cy="32" r={r} fill="none" stroke="#fff" strokeOpacity=".07" strokeWidth=".8" />)}
          <path d="M14 22 A21 21 0 0 1 26 11.6" stroke="#fff" strokeOpacity=".22" strokeWidth="2.2" fill="none" strokeLinecap="round" />
          <circle cx="32" cy="32" r="11.4" fill={g('m')} />
          <circle cx="32" cy="32" r="1.2" fill="#1b1e2a" />
          <path d="M50 10 L55 15 L46 30" stroke={g('s')} strokeWidth="2" fill="none" strokeLinecap="round" />
          <rect x="43.6" y="28" width="5" height="4" rx="1" fill={g('s')} transform="rotate(30 46 30)" />
        </g>
      );
    case 'boombox': // a boombox: handle, two speakers, face on the tape deck
      return (
        <g>
          <path d="M20 22 L20 15 Q20 12 23 12 L41 12 Q44 12 44 15 L44 22" stroke={g('s')} strokeWidth="2.4" fill="none" />
          <rect x="7" y="20" width="50" height="32" rx="7" fill={g('m')} />
          <circle cx="17.5" cy="40" r="7.4" fill={g('d')} /><circle cx="17.5" cy="40" r="3" fill={shade(c, -0.15)} />
          <circle cx="46.5" cy="40" r="7.4" fill={g('d')} /><circle cx="46.5" cy="40" r="3" fill={shade(c, -0.15)} />
          <rect x="24" y="22.6" width="16" height="11" rx="2.4" fill={g('w')} />
          {[27, 30, 33, 36].map((x) => <rect key={x} x={x} y="45" width="2" height="4" rx="1" fill={shade(c, -0.35)} />)}
          <ellipse cx="14" cy="23.6" rx="4" ry="1.4" fill="#fff" opacity=".3" />
        </g>
      );
    case 'mug': // coffee mug with a handle and steam
      return (
        <g>
          <path d="M43 29 C52 29 53 45 43 45" stroke={g('m')} strokeWidth="5" fill="none" strokeLinecap="round" />
          <rect x="13" y="22" width="32" height="32" rx="8" fill={g('m')} />
          <ellipse cx="29" cy="23.4" rx="15" ry="3.4" fill={shade(c, -0.25)} />
          <ellipse cx="29" cy="24" rx="12.4" ry="2.2" fill="#6b3f22" />
          <path d="M24 17 Q22 13.6 25 11 M32 16 Q30 12.6 33 10" stroke="#fff" strokeOpacity=".6" strokeWidth="1.4" fill="none" strokeLinecap="round" />
          <ellipse cx="20" cy="30" rx="4" ry="2" fill="#fff" opacity=".28" />
        </g>
      );
    case 'cassette': // tape with a label
      return (
        <g>
          <rect x="8" y="17" width="48" height="32" rx="6" fill={g('m')} />
          <rect x="13" y="21" width="38" height="20" rx="4" fill={g('w')} />
          <rect x="21" y="43" width="22" height="6" rx="2" fill={g('d')} />
          <circle cx="12" cy="45" r="1.2" fill={g('d')} /><circle cx="52" cy="45" r="1.2" fill={g('d')} />
          <path d="M16 24.4 L48 24.4" stroke={c} strokeWidth="1.4" opacity=".7" />
          <ellipse cx="16" cy="19.4" rx="5" ry="1.4" fill="#fff" opacity=".3" />
        </g>
      );
    case 'speaker': // speaker box: face on top, woofer below
      return (
        <g>
          <rect x="15" y="9" width="34" height="46" rx="8" fill={g('m')} />
          <circle cx="32" cy="41" r="9.6" fill={g('d')} />
          <circle cx="32" cy="41" r="4.4" fill={shade(c, -0.15)} />
          <circle cx="30.6" cy="39.6" r="1.4" fill="#fff" opacity=".35" />
          <ellipse cx="22" cy="13.6" rx="4.6" ry="1.6" fill="#fff" opacity=".3" />
        </g>
      );
    case 'popcorn': // striped bucket with popcorn on top
      return (
        <g>
          <g fill="#fff6e0" stroke="#eccf8f" strokeWidth=".6">
            {[[19, 26, 5], [25, 22, 5.6], [32, 20, 6], [39, 22, 5.6], [45, 26, 5], [28, 27, 5], [37, 27, 5]].map(([x, y, r], i) => <circle key={i} cx={x} cy={y} r={r} />)}
          </g>
          <path d="M14 29 L50 29 L46 55 L18 55Z" fill={g('w')} />
          {[19.4, 30.2, 41].map((x) => <path key={x} d={`M${x} 29 L${x + 5.4} 29 L${x + 4.4} 55 L${x + 0.6} 55Z`} fill={g('m')} />)}
          <rect x="13" y="28" width="38" height="4" rx="2" fill={shade(c, -0.15)} />
        </g>
      );
    case 'canister': // film can, side view
      return (
        <g>
          <path d="M12 24 L52 24 L52 49 C52 53 43 55.4 32 55.4 C21 55.4 12 53 12 49Z" fill={g('m')} />
          <ellipse cx="32" cy="24" rx="20" ry="6.4" fill={shade(c, 0.3)} />
          <ellipse cx="32" cy="24" rx="7" ry="2.2" fill={g('s')} />
          <path d="M12 30 C14 33.6 50 33.6 52 30" stroke={shade(c, -0.3)} strokeWidth="1" fill="none" opacity=".6" />
          <path d="M45 18 L56 14 L56 20 L48 22Z" fill="#2a2a33" />
        </g>
      );
    default: // floppy disk: shutter on top, label with the face
      return (
        <g>
          <path d="M11 13 Q11 9 15 9 L47 9 L53 15 L53 51 Q53 55 49 55 L15 55 Q11 55 11 51Z" fill={g('m')} />
          <rect x="21" y="9" width="22" height="15" rx="2" fill={g('s')} />
          <rect x="35" y="11.6" width="5" height="10" rx="1" fill="#5b6270" />
          <rect x="15" y="31" width="34" height="24" rx="3.6" fill={g('w')} />
          <ellipse cx="17" cy="13" rx="3" ry="1.4" fill="#fff" opacity=".3" />
        </g>
      );
  }
}
